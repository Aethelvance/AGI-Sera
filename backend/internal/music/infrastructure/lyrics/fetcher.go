package lyrics

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"agi-sera/backend/internal/music/domain"
)

var (
	lrcTimestampRe = regexp.MustCompile(`\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]`)
	lrcMetaRe      = regexp.MustCompile(`(?i)^\[(ar|ti|al|au|by|re|ve|length|offset):.*\]$`)
	sectionRe      = regexp.MustCompile(`^\s*\[[^\[\]]{1,60}\]\s*$`)
	creditLineRe   = regexp.MustCompile(`(?i)^(?:作词|作曲|编曲|制作人|混音|词|曲|lyrics by|composed by)\s*[:：]`)
)

// MultiSourceLyricsProvider queries LRCLIB, NetEase, and Kugou concurrently for synced LRC,
// and falls back to the local Faster-Whisper GPU STT worker for word-level alignment when needed.
type MultiSourceLyricsProvider struct {
	httpClient *http.Client
	sttURL     string
}

func NewMultiSourceLyricsProvider(sttURL string) *MultiSourceLyricsProvider {
	return &MultiSourceLyricsProvider{
		httpClient: &http.Client{Timeout: 7 * time.Second},
		sttURL:     strings.TrimRight(strings.TrimSpace(sttURL), "/"),
	}
}

type providerResult struct {
	source      string
	synced      *domain.SyncedLyrics
	plainLyrics string
	score       float64
}

func (p *MultiSourceLyricsProvider) FetchAndSync(
	ctx context.Context,
	track domain.Track,
	audioPath string,
	onPartial domain.PartialLyricsFunc,
) (*domain.SyncedLyrics, string, error) {
	absAudioPath := strings.TrimSpace(audioPath)
	if absAudioPath != "" {
		if resolved, err := filepath.Abs(absAudioPath); err == nil {
			absAudioPath = resolved
		}
	}

	// 1. Fan out across LRCLIB, NetEase, and Kugou in parallel (~400-900ms, 0% GPU!)
	searchCtx, cancel := context.WithTimeout(ctx, 7*time.Second)
	defer cancel()

	cleanTitle, cleanArtist := splitCleanMetadata(track.Title, track.Artist)
	resultsCh := make(chan providerResult, 3)

	var wg sync.WaitGroup
	wg.Add(3)
	go func() {
		defer wg.Done()
		if res, ok := p.fetchLRCLIB(searchCtx, cleanTitle, cleanArtist, track.DurationSec); ok {
			resultsCh <- res
		}
	}()
	go func() {
		defer wg.Done()
		if res, ok := p.fetchNetEase(searchCtx, cleanTitle, cleanArtist, track.DurationSec); ok {
			resultsCh <- res
		}
	}()
	go func() {
		defer wg.Done()
		if res, ok := p.fetchKugou(searchCtx, cleanTitle, cleanArtist, track.DurationSec); ok {
			resultsCh <- res
		}
	}()
	wg.Wait()
	close(resultsCh)

	var bestSynced *providerResult
	bestPlain := ""
	for r := range resultsCh {
		if r.synced != nil && len(r.synced.Lines) >= 3 {
			if bestSynced == nil || r.score > bestSynced.score {
				copyR := r
				bestSynced = &copyR
			}
		}
		if r.plainLyrics != "" && len(r.plainLyrics) > len(bestPlain) {
			bestPlain = r.plainLyrics
		}
	}

	// 2. Auto-calibrate external LRC against the real downloaded YouTube audio (~1.5-2.5s GPU check).
	//    - If constant intro offset detected (e.g. +19.8s YouTube music video intro), shift timestamps cleanly.
	//    - If remix/version drift detected, extract official text and fall through to Layer 3 monotone DP alignment.
	if bestSynced != nil {
		if p.sttURL != "" && absAudioPath != "" {
			cal, calErr := p.calibrateLRCViaWhisper(ctx, absAudioPath, bestSynced.synced)
			if calErr == nil {
				if cal.Status == "calibrated" {
					shiftLyricsByOffset(bestSynced.synced, cal.OffsetMs)
					if cal.DurationMs > 0 {
						bestSynced.synced.DurationMs = cal.DurationMs
					}
					if cal.Language != "" {
						bestSynced.synced.Language = cal.Language
					}
					log.Printf(
						"[music-lyrics] calibrated %s (offset=%+dms, matched=%d/%d, spread=%dms) for %q",
						bestSynced.source, cal.OffsetMs, cal.Matched, cal.TotalHits, cal.SpreadMs, track.Title,
					)
					return bestSynced.synced, bestSynced.source + "+calibrated", nil
				}
				log.Printf(
					"[music-lyrics] %s LRC needs full alignment (%s) for %q -> running Whisper DP aligner",
					bestSynced.source, cal.Reason, track.Title,
				)
				if bestPlain == "" {
					bestPlain = joinSyncedLinesAsPlain(bestSynced.synced)
				}
			} else {
				log.Printf("[music-lyrics] LRC calibration skipped (%v), returning raw %s for %q", calErr, bestSynced.source, track.Title)
				return bestSynced.synced, bestSynced.source, nil
			}
		} else {
			log.Printf("[music-lyrics] synced from %s (%d lines) for %q", bestSynced.source, len(bestSynced.synced.Lines), track.Title)
			return bestSynced.synced, bestSynced.source, nil
		}
	}

	// 3. Fallback / Drift-Rescue: stream-align via local Faster-Whisper GPU (30s windows, 0 extra VRAM!)
	if p.sttURL != "" && absAudioPath != "" {
		src := "whisper_gpu"
		if bestPlain != "" {
			src = "whisper_gpu+plain"
		}
		aligned, err := p.alignViaWhisperStream(ctx, absAudioPath, bestPlain, func(partial *domain.SyncedLyrics) {
			if onPartial != nil && partial != nil && len(partial.Lines) > 0 {
				onPartial(partial, src)
			}
		})
		if err == nil && aligned != nil && len(aligned.Lines) >= 2 {
			log.Printf("[music-lyrics] aligned via %s (%d lines) for %q", src, len(aligned.Lines), track.Title)
			return aligned, src, nil
		}
		if err != nil {
			log.Printf("[music-lyrics] whisper alignment failed for %q: %v", track.Title, err)
		}
	}

	return nil, "", fmt.Errorf("no synced lyrics found for %q", track.Title)
}

func splitCleanMetadata(rawTitle, rawArtist string) (string, string) {
	title := strings.TrimSpace(rawTitle)
	artist := strings.TrimSpace(strings.TrimSuffix(rawArtist, " - Topic"))
	// YouTube titles often follow "Artist - Song Title"
	if idx := strings.Index(title, " - "); idx > 1 && idx < len(title)-3 {
		left := strings.TrimSpace(title[:idx])
		right := strings.TrimSpace(title[idx+3:])
		if left != "" && right != "" {
			if artist == "" || strings.EqualFold(artist, "youtube") || !strings.Contains(strings.ToLower(artist), strings.ToLower(left)) {
				artist = left
			}
			title = right
		}
	}
	return title, artist
}

func (p *MultiSourceLyricsProvider) fetchLRCLIB(
	ctx context.Context,
	title, artist string,
	durationSec int,
) (providerResult, bool) {
	params := url.Values{}
	if artist != "" {
		params.Set("q", artist+" "+title)
	} else {
		params.Set("q", title)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://lrclib.net/api/search?"+params.Encode(), nil)
	if err != nil {
		return providerResult{}, false
	}
	req.Header.Set("User-Agent", "AGI-Sera/1.0 (local karaoke sync)")

	resp, err := p.httpClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		if resp != nil {
			_ = resp.Body.Close()
		}
		return providerResult{}, false
	}
	defer resp.Body.Close()

	var items []struct {
		TrackName    string  `json:"trackName"`
		ArtistName   string  `json:"artistName"`
		Duration     float64 `json:"duration"`
		Instrumental bool    `json:"instrumental"`
		SyncedLyrics string  `json:"syncedLyrics"`
		PlainLyrics  string  `json:"plainLyrics"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 512<<10)).Decode(&items); err != nil || len(items) == 0 {
		return providerResult{}, false
	}

	bestScore := -1e9
	bestIdx := -1
	for i, it := range items {
		if it.Instrumental {
			continue
		}
		if strings.TrimSpace(it.SyncedLyrics) == "" && strings.TrimSpace(it.PlainLyrics) == "" {
			continue
		}
		s := scoreLyricCandidate(title, artist, durationSec, it.TrackName, it.ArtistName, int(it.Duration+0.5), strings.TrimSpace(it.SyncedLyrics) != "")
		if s > bestScore {
			bestScore = s
			bestIdx = i
		}
	}
	if bestIdx < 0 || bestScore < 20 {
		return providerResult{}, false
	}

	chosen := items[bestIdx]
	res := providerResult{
		source:      "lrclib",
		plainLyrics: strings.TrimSpace(chosen.PlainLyrics),
		score:       bestScore + 12, // LRCLIB tends to have very clean timestamps
	}
	if strings.TrimSpace(chosen.SyncedLyrics) != "" {
		if doc := ParseLRC(chosen.SyncedLyrics, durationSec*1000); doc != nil {
			res.synced = doc
		}
	}
	return res, true
}

func (p *MultiSourceLyricsProvider) fetchNetEase(
	ctx context.Context,
	title, artist string,
	durationSec int,
) (providerResult, bool) {
	q := strings.TrimSpace(artist + " " + title)
	params := url.Values{}
	params.Set("s", q)
	params.Set("type", "1")
	params.Set("limit", "5")
	params.Set("offset", "0")

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://music.163.com/api/search/get?"+params.Encode(), nil)
	if err != nil {
		return providerResult{}, false
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0 Safari/537.36")
	req.Header.Set("Referer", "https://music.163.com/")

	resp, err := p.httpClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		if resp != nil {
			_ = resp.Body.Close()
		}
		return providerResult{}, false
	}
	defer resp.Body.Close()

	var searchResp struct {
		Result struct {
			Songs []struct {
				ID       int64  `json:"id"`
				Name     string `json:"name"`
				Duration int    `json:"duration"`
				Artists  []struct {
					Name string `json:"name"`
				} `json:"artists"`
			} `json:"songs"`
		} `json:"result"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 256<<10)).Decode(&searchResp); err != nil || len(searchResp.Result.Songs) == 0 {
		return providerResult{}, false
	}

	bestScore := -1e9
	var bestID int64
	for _, s := range searchResp.Result.Songs {
		candArtist := ""
		if len(s.Artists) > 0 {
			candArtist = s.Artists[0].Name
		}
		sc := scoreLyricCandidate(title, artist, durationSec, s.Name, candArtist, s.Duration/1000, true)
		if sc > bestScore {
			bestScore = sc
			bestID = s.ID
		}
	}
	if bestID == 0 || bestScore < 45 {
		return providerResult{}, false
	}

	lrcURL := fmt.Sprintf("https://music.163.com/api/song/lyric?id=%d&lv=1&tv=-1", bestID)
	lrcReq, err := http.NewRequestWithContext(ctx, http.MethodGet, lrcURL, nil)
	if err != nil {
		return providerResult{}, false
	}
	lrcReq.Header.Set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0 Safari/537.36")
	lrcReq.Header.Set("Referer", "https://music.163.com/")

	lrcResp, err := p.httpClient.Do(lrcReq)
	if err != nil || lrcResp.StatusCode != http.StatusOK {
		if lrcResp != nil {
			_ = lrcResp.Body.Close()
		}
		return providerResult{}, false
	}
	defer lrcResp.Body.Close()

	var lrcData struct {
		Lrc struct {
			Lyric string `json:"lyric"`
		} `json:"lrc"`
	}
	if err := json.NewDecoder(io.LimitReader(lrcResp.Body, 256<<10)).Decode(&lrcData); err != nil {
		return providerResult{}, false
	}
	doc := ParseLRC(lrcData.Lrc.Lyric, durationSec*1000)
	if doc == nil {
		return providerResult{}, false
	}
	return providerResult{source: "netease", synced: doc, score: bestScore}, true
}

func (p *MultiSourceLyricsProvider) fetchKugou(
	ctx context.Context,
	title, artist string,
	durationSec int,
) (providerResult, bool) {
	q := strings.TrimSpace(artist + " - " + title)
	if artist == "" {
		q = title
	}
	params := url.Values{}
	params.Set("ver", "1")
	params.Set("man", "yes")
	params.Set("client", "mobi")
	params.Set("keyword", q)
	if durationSec > 0 {
		params.Set("duration", strconv.Itoa(durationSec*1000))
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://krcs.kugou.com/search?"+params.Encode(), nil)
	if err != nil {
		return providerResult{}, false
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0 Safari/537.36")

	resp, err := p.httpClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		if resp != nil {
			_ = resp.Body.Close()
		}
		return providerResult{}, false
	}
	defer resp.Body.Close()

	var searchResp struct {
		Candidates []struct {
			ID        string `json:"id"`
			AccessKey string `json:"accesskey"`
			Song      string `json:"song"`
			Singer    string `json:"singer"`
			Duration  int    `json:"duration"`
		} `json:"candidates"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 256<<10)).Decode(&searchResp); err != nil || len(searchResp.Candidates) == 0 {
		return providerResult{}, false
	}

	bestScore := -1e9
	bestIdx := -1
	for i, c := range searchResp.Candidates {
		sc := scoreLyricCandidate(title, artist, durationSec, c.Song, c.Singer, c.Duration/1000, true)
		if sc > bestScore {
			bestScore = sc
			bestIdx = i
		}
	}
	if bestIdx < 0 || bestScore < 45 {
		return providerResult{}, false
	}

	cand := searchResp.Candidates[bestIdx]
	dlParams := url.Values{}
	dlParams.Set("ver", "1")
	dlParams.Set("client", "pc")
	dlParams.Set("id", cand.ID)
	dlParams.Set("accesskey", cand.AccessKey)
	dlParams.Set("fmt", "lrc")
	dlParams.Set("charset", "utf8")

	dlReq, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://lyrics.kugou.com/download?"+dlParams.Encode(), nil)
	if err != nil {
		return providerResult{}, false
	}
	dlResp, err := p.httpClient.Do(dlReq)
	if err != nil || dlResp.StatusCode != http.StatusOK {
		if dlResp != nil {
			_ = dlResp.Body.Close()
		}
		return providerResult{}, false
	}
	defer dlResp.Body.Close()

	var dlData struct {
		Content string `json:"content"`
	}
	if err := json.NewDecoder(io.LimitReader(dlResp.Body, 256<<10)).Decode(&dlData); err != nil || dlData.Content == "" {
		return providerResult{}, false
	}
	decoded, err := base64.StdEncoding.DecodeString(dlData.Content)
	if err != nil {
		return providerResult{}, false
	}
	doc := ParseLRC(string(decoded), durationSec*1000)
	if doc == nil {
		return providerResult{}, false
	}
	return providerResult{source: "kugou", synced: doc, score: bestScore}, true
}

type calibrateLRCResponse struct {
	Status     string `json:"status"`
	OffsetMs   int    `json:"offset_ms"`
	Matched    int    `json:"matched"`
	TotalHits  int    `json:"total_hits"`
	SpreadMs   int    `json:"spread_ms"`
	DurationMs int    `json:"duration_ms"`
	Language   string `json:"language"`
	Reason     string `json:"reason"`
}

func (p *MultiSourceLyricsProvider) calibrateLRCViaWhisper(
	ctx context.Context,
	absAudioPath string,
	doc *domain.SyncedLyrics,
) (*calibrateLRCResponse, error) {
	calCtx, cancel := context.WithTimeout(ctx, 35*time.Second)
	defer cancel()

	payload, _ := json.Marshal(map[string]any{
		"audioPath": absAudioPath,
		"lines":     doc.Lines,
	})
	req, err := http.NewRequestWithContext(calCtx, http.MethodPost, p.sttURL+"/api/v1/stt/calibrate-lrc", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")

	client := &http.Client{Timeout: 35 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, fmt.Errorf("stt calibrate-lrc HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}

	var parsed calibrateLRCResponse
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return nil, err
	}
	return &parsed, nil
}

func shiftLyricsByOffset(doc *domain.SyncedLyrics, offsetMs int) {
	if doc == nil || offsetMs == 0 {
		return
	}
	for i := range doc.Lines {
		doc.Lines[i].StartMs = maxInt(0, doc.Lines[i].StartMs+offsetMs)
		doc.Lines[i].EndMs = maxInt(doc.Lines[i].StartMs+250, doc.Lines[i].EndMs+offsetMs)
		for j := range doc.Lines[i].Syllables {
			s := maxInt(0, doc.Lines[i].Syllables[j].StartMs+offsetMs)
			e := maxInt(s+60, doc.Lines[i].Syllables[j].EndMs+offsetMs)
			doc.Lines[i].Syllables[j].StartMs = s
			doc.Lines[i].Syllables[j].EndMs = e
		}
	}
}

func joinSyncedLinesAsPlain(doc *domain.SyncedLyrics) string {
	if doc == nil || len(doc.Lines) == 0 {
		return ""
	}
	parts := make([]string, 0, len(doc.Lines))
	for _, ln := range doc.Lines {
		t := strings.TrimSpace(ln.Text)
		if t != "" {
			parts = append(parts, t)
		}
	}
	return strings.Join(parts, "\n")
}

func (p *MultiSourceLyricsProvider) alignViaWhisperStream(
	ctx context.Context,
	absAudioPath string,
	plainLyrics string,
	onPartial func(partial *domain.SyncedLyrics),
) (*domain.SyncedLyrics, error) {
	alignCtx, cancel := context.WithTimeout(ctx, 180*time.Second)
	defer cancel()

	payload, _ := json.Marshal(map[string]any{
		"audioPath":   absAudioPath,
		"plainLyrics": plainLyrics,
	})
	req, err := http.NewRequestWithContext(alignCtx, http.MethodPost, p.sttURL+"/api/v1/stt/align-song-stream", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")

	client := &http.Client{Timeout: 180 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, fmt.Errorf("stt align-song-stream HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)

	var lastDoc *domain.SyncedLyrics
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var ev struct {
			Partial  bool                `json:"partial"`
			Progress int                 `json:"progress"`
			Error    string              `json:"error"`
			Lyrics   domain.SyncedLyrics `json:"lyrics"`
		}
		if err := json.Unmarshal(line, &ev); err != nil {
			continue
		}
		if ev.Error != "" {
			return nil, fmt.Errorf("stt stream error: %s", ev.Error)
		}
		docCopy := ev.Lyrics
		lastDoc = &docCopy
		if ev.Partial && onPartial != nil && len(docCopy.Lines) > 0 {
			onPartial(&docCopy)
		}
	}
	if err := scanner.Err(); err != nil && lastDoc == nil {
		return nil, err
	}
	return lastDoc, nil
}

func scoreLyricCandidate(
	targetTitle, targetArtist string,
	targetDurSec int,
	candTitle, candArtist string,
	candDurSec int,
	hasSynced bool,
) float64 {
	nt := domain.NormalizeText(targetTitle)
	ct := domain.NormalizeText(candTitle)
	if nt == "" || ct == "" {
		return -100
	}

	score := 0.0
	if hasSynced {
		score += 40
	} else {
		score += 10
	}

	if nt == ct {
		score += 45
	} else if strings.Contains(ct, nt) || strings.Contains(nt, ct) {
		score += 30
	} else {
		// Simple token recall
		tWords := strings.Fields(nt)
		hits := 0
		for _, w := range tWords {
			if len(w) >= 2 && strings.Contains(" "+ct+" ", " "+w+" ") {
				hits++
			}
		}
		if len(tWords) == 0 || float64(hits)/float64(len(tWords)) < 0.5 {
			return -50
		}
		score += 22 * (float64(hits) / float64(len(tWords)))
	}

	na := domain.NormalizeText(targetArtist)
	ca := domain.NormalizeText(candArtist)
	if na != "" && ca != "" {
		if na == ca || strings.Contains(ca, na) || strings.Contains(na, ca) {
			score += 28
		}
	}

	if targetDurSec > 0 && candDurSec > 0 {
		diff := math.Abs(float64(targetDurSec - candDurSec))
		if diff <= 3 {
			score += 24
		} else if diff <= 8 {
			score += 12
		} else if diff > 18 {
			score -= math.Min(65, diff*1.8)
		}
	}
	return score
}

// ParseLRC converts synced `[mm:ss.xx] lyric` text into SyncedLyrics with proportional word syllables
// so the 3D particle karaoke illuminates smoothly word-by-word.
func ParseLRC(raw string, durationMs int) *domain.SyncedLyrics {
	type timedEntry struct {
		startMs int
		text    string
	}
	var entries []timedEntry
	for _, rawLine := range strings.Split(raw, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || lrcMetaRe.MatchString(line) {
			continue
		}
		matches := lrcTimestampRe.FindAllStringSubmatch(line, -1)
		if len(matches) == 0 {
			continue
		}
		text := strings.TrimSpace(lrcTimestampRe.ReplaceAllString(line, ""))
		if text == "" || text == "♪" || sectionRe.MatchString(text) || creditLineRe.MatchString(text) {
			continue
		}
		for _, m := range matches {
			mins, _ := strconv.Atoi(m[1])
			secs, _ := strconv.Atoi(m[2])
			frac := m[3]
			ms := 0
			switch len(frac) {
			case 1:
				v, _ := strconv.Atoi(frac)
				ms = v * 100
			case 2:
				v, _ := strconv.Atoi(frac)
				ms = v * 10
			case 3:
				ms, _ = strconv.Atoi(frac)
			}
			entries = append(entries, timedEntry{
				startMs: (mins*60+secs)*1000 + ms,
				text:    text,
			})
		}
	}
	if len(entries) < 2 {
		return nil
	}
	sort.SliceStable(entries, func(i, j int) bool {
		return entries[i].startMs < entries[j].startMs
	})

	lines := make([]domain.LyricLine, 0, len(entries))
	for i, e := range entries {
		endMs := e.startMs + 3400
		if i+1 < len(entries) {
			nextStart := entries[i+1].startMs
			if nextStart > e.startMs+250 {
				endMs = minInt(e.startMs+5200, nextStart-60)
			}
		} else if durationMs > e.startMs+400 {
			endMs = minInt(e.startMs+4500, durationMs)
		}
		if endMs <= e.startMs+200 {
			endMs = e.startMs + 800
		}

		words := strings.Fields(e.text)
		totalChars := 0
		for _, w := range words {
			totalChars += maxInt(1, len([]rune(w)))
		}
		syls := make([]domain.LyricSyllable, 0, len(words))
		cur := float64(e.startMs)
		span := float64(endMs - e.startMs)
		for _, w := range words {
			share := (float64(maxInt(1, len([]rune(w)))) / float64(maxInt(1, totalChars))) * span
			sMs := int(math.Round(cur))
			eMs := maxInt(sMs+60, int(math.Round(cur+share)))
			syls = append(syls, domain.LyricSyllable{
				Text:         w,
				StartMs:      sMs,
				EndMs:        eMs,
				IsPartOfWord: false,
			})
			cur += share
		}
		lines = append(lines, domain.LyricLine{
			Text:      e.text,
			StartMs:   e.startMs,
			EndMs:     endMs,
			Syllables: syls,
		})
	}

	return &domain.SyncedLyrics{
		SyncType:   "Word",
		OffsetMs:   0,
		DurationMs: durationMs,
		Lines:      lines,
	}
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
