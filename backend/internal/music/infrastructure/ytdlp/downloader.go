package ytdlp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"

	"agi-sera/backend/internal/music/domain"
)

func configureProcessGroupKill(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
	cmd.WaitDelay = 3 * time.Second
}

var progressPercentRe = regexp.MustCompile(`(\d{1,3}(?:\.\d+)?)%`)

// Downloader implements domain.AudioDownloaderPort via host yt-dlp + ffmpeg binaries.
type Downloader struct {
	ytdlpBin           string
	ffmpegBin          string
	cookiesFromBrowser string
	cookiesFile        string
}

func NewDownloader() *Downloader {
	ytdlpBin := strings.TrimSpace(os.Getenv("YTDLP_BIN"))
	if ytdlpBin == "" {
		if st, err := os.Stat("bin/yt-dlp"); err == nil && !st.IsDir() {
			ytdlpBin = "bin/yt-dlp"
		} else {
			ytdlpBin = "yt-dlp"
		}
	}
	return &Downloader{
		ytdlpBin:           ytdlpBin,
		ffmpegBin:          "ffmpeg",
		cookiesFromBrowser: strings.TrimSpace(os.Getenv("YTDLP_COOKIES_FROM_BROWSER")),
		cookiesFile:        strings.TrimSpace(os.Getenv("YTDLP_COOKIES_FILE")),
	}
}

func (d *Downloader) authArgs() []string {
	if d.cookiesFile != "" {
		return []string{"--cookies", d.cookiesFile}
	}
	if d.cookiesFromBrowser != "" {
		return []string{"--cookies-from-browser", d.cookiesFromBrowser}
	}
	return nil
}

type rawSearchEntry struct {
	ID                string  `json:"id"`
	URL               string  `json:"url"`
	WebpageURL        string  `json:"webpage_url"`
	Title             string  `json:"title"`
	Channel           string  `json:"channel"`
	Uploader          string  `json:"uploader"`
	Duration          float64 `json:"duration"`
	ChannelIsVerified bool    `json:"channel_is_verified"`
}

func (d *Downloader) Search(ctx context.Context, query string, maxResults int) ([]domain.SearchCandidate, error) {
	if maxResults <= 0 {
		maxResults = 5
	}
	searchCtx, cancel := context.WithTimeout(ctx, 35*time.Second)
	defer cancel()

	searchArgs := make([]string, 0, 8)
	searchArgs = append(searchArgs, d.authArgs()...)
	searchArgs = append(
		searchArgs,
		"--dump-json",
		"--flat-playlist",
		"--no-warnings",
		"--no-playlist",
		fmt.Sprintf("ytsearch%d:%s", maxResults, strings.TrimSpace(query)),
	)
	cmd := exec.CommandContext(searchCtx, d.ytdlpBin, searchArgs...)
	configureProcessGroupKill(cmd)

	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("yt-dlp search failed: %w (%s)", err, strings.TrimSpace(stderr.String()))
	}

	candidates := make([]domain.SearchCandidate, 0, maxResults)
	scanner := bufio.NewScanner(&stdout)
	scanner.Buffer(make([]byte, 0, 64*1024), 512*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var entry rawSearchEntry
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			continue
		}
		u := strings.TrimSpace(entry.WebpageURL)
		if u == "" {
			u = strings.TrimSpace(entry.URL)
		}
		if u != "" && !strings.HasPrefix(u, "http") && entry.ID != "" {
			u = "https://www.youtube.com/watch?v=" + entry.ID
		}
		title := strings.TrimSpace(entry.Title)
		if u == "" || title == "" {
			continue
		}
		channel := strings.TrimSpace(entry.Channel)
		if channel == "" {
			channel = strings.TrimSpace(entry.Uploader)
		}
		dur := 0
		if entry.Duration > 0 {
			dur = int(entry.Duration + 0.5)
		}
		candidates = append(candidates, domain.SearchCandidate{
			ID:          strings.TrimSpace(entry.ID),
			URL:         u,
			Title:       title,
			Channel:     channel,
			DurationSec: dur,
			Verified:    entry.ChannelIsVerified,
		})
	}
	return candidates, nil
}

func (d *Downloader) DownloadAndNormalize(
	ctx context.Context,
	candidate domain.SearchCandidate,
	destPath string,
	onProgress domain.ProgressFunc,
) error {
	dlCtx, cancel := context.WithTimeout(ctx, 180*time.Second)
	defer cancel()

	tmpDir, err := os.MkdirTemp(filepath.Dir(destPath), ".sera-dl-*")
	if err != nil {
		return fmt.Errorf("create temp download dir: %w", err)
	}
	defer os.RemoveAll(tmpDir)

	rawTemplate := filepath.Join(tmpDir, "raw_audio.%(ext)s")
	if onProgress != nil {
		onProgress(domain.StatusDownloading, 12, fmt.Sprintf("Descargando «%s»…", candidate.Title))
	}

	dlArgs := make([]string, 0, 14)
	dlArgs = append(dlArgs, d.authArgs()...)
	dlArgs = append(
		dlArgs,
		"--no-playlist",
		"--no-warnings",
		"--newline",
		"--progress",
		"--no-part",
		"--match-filter", fmt.Sprintf("duration <= %d & !is_live", domain.MaxTrackDurationSec),
		"-f", "bestaudio/best",
		"-o", rawTemplate,
		candidate.URL,
	)
	dlCmd := exec.CommandContext(dlCtx, d.ytdlpBin, dlArgs...)
	configureProcessGroupKill(dlCmd)

	stdoutPipe, err := dlCmd.StdoutPipe()
	if err != nil {
		return err
	}
	var stderrBuf bytes.Buffer
	dlCmd.Stderr = &stderrBuf

	if err := dlCmd.Start(); err != nil {
		return fmt.Errorf("start yt-dlp: %w", err)
	}

	lastPct := 12
	scanner := bufio.NewScanner(stdoutPipe)
	scanner.Buffer(make([]byte, 0, 16*1024), 128*1024)
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.Contains(line, "[download]") {
			continue
		}
		if m := progressPercentRe.FindStringSubmatch(line); len(m) == 2 {
			if rawPct, parseErr := strconv.ParseFloat(m[1], 64); parseErr == nil {
				// Map download 0..100% into overall 12..82%
				scaled := 12 + int(rawPct*0.70)
				if scaled > 82 {
					scaled = 82
				}
				if scaled > lastPct {
					lastPct = scaled
					if onProgress != nil {
						onProgress(
							domain.StatusDownloading,
							scaled,
							fmt.Sprintf("Descargando «%s» (%d%%)…", candidate.Title, int(rawPct)),
						)
					}
				}
			}
		}
	}

	if err := dlCmd.Wait(); err != nil {
		return fmt.Errorf("yt-dlp download failed: %w (%s)", err, strings.TrimSpace(stderrBuf.String()))
	}

	entries, err := os.ReadDir(tmpDir)
	if err != nil {
		return err
	}
	rawPath := ""
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if strings.HasPrefix(name, "raw_audio.") && !strings.HasSuffix(name, ".part") && !strings.HasSuffix(name, ".ytdl") {
			rawPath = filepath.Join(tmpDir, name)
			break
		}
	}
	if rawPath == "" {
		return fmt.Errorf("yt-dlp produced no audio output for %s", candidate.URL)
	}

	if onProgress != nil {
		onProgress(domain.StatusNormalizing, 88, "Normalizando volumen y preparando audio…")
	}

	tmpOut := destPath + ".tmp.m4a"
	defer os.Remove(tmpOut)

	// Normalize loudness to -16 LUFS so all library tracks play at uniform level for voice ducking,
	// and write faststart moov atom so mobile Safari/Chrome stream smoothly via Range requests.
	ffCmd := exec.CommandContext(
		dlCtx,
		d.ffmpegBin,
		"-y",
		"-hide_banner",
		"-loglevel", "error",
		"-i", rawPath,
		"-vn",
		"-af", "loudnorm=I=-16:TP=-1.5:LRA=11",
		"-c:a", "aac",
		"-b:a", "192k",
		"-movflags", "+faststart",
		tmpOut,
	)
	configureProcessGroupKill(ffCmd)
	var ffErr bytes.Buffer
	ffCmd.Stderr = &ffErr
	if err := ffCmd.Run(); err != nil {
		return fmt.Errorf("ffmpeg normalize failed: %w (%s)", err, strings.TrimSpace(ffErr.String()))
	}

	if err := os.Rename(tmpOut, destPath); err != nil {
		return fmt.Errorf("finalize audio file: %w", err)
	}
	return nil
}
