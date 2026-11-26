package storage

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"agi-sera/backend/internal/music/domain"
)

type rawSpotifyRow struct {
	ID          string `json:"id"`
	ContentHash string `json:"content_hash"`
	FilePath    string `json:"file_path"`
	DurationMs  int    `json:"duration_ms"`
	Title       string `json:"title"`
	ArtistsJSON string `json:"artists_json"`
	SpotifyID   string `json:"spotify_id"`
}

// SpotifyUltimateCatalog mounts an existing SpotifyUltimate storage directory in strict read-only
// mode so AGI-Sera can instantly stream all local tracks and syllable-synced karaoke lyrics
// without starting any external daemon or heavy Python AI worker.
type SpotifyUltimateCatalog struct {
	mu           sync.RWMutex
	storageDir   string
	tracks       []domain.Track
	byID         map[string]domain.Track
	audioPaths   map[string]string
	lyricsPaths  map[string]string
}

func NewSpotifyUltimateCatalog(storageDir string) *SpotifyUltimateCatalog {
	cat := &SpotifyUltimateCatalog{
		storageDir:  filepath.Clean(storageDir),
		byID:        make(map[string]domain.Track),
		audioPaths:  make(map[string]string),
		lyricsPaths: make(map[string]string),
	}
	if storageDir == "" {
		return cat
	}
	if err := cat.loadReadOnly(); err != nil {
		log.Printf("[music] SpotifyUltimate read-only catalog skipped (%s): %v", storageDir, err)
	}
	return cat
}

func (c *SpotifyUltimateCatalog) loadReadOnly() error {
	dbPath := filepath.Join(c.storageDir, "library.db")
	if _, err := os.Stat(dbPath); err != nil {
		return err
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// Query SQLite in strict read-only URI mode using stdlib python3 (zero CGO, zero WAL lock risk).
	pyScript := `import json, sqlite3, sys
uri = f"file:{sys.argv[1]}?mode=ro"
con = sqlite3.connect(uri, uri=True, timeout=2.0)
con.row_factory = sqlite3.Row
rows = con.execute("SELECT id, content_hash, file_path, duration_ms, title, artists_json, spotify_id FROM tracks ORDER BY created_at DESC").fetchall()
print(json.dumps([dict(r) for r in rows], ensure_ascii=False))`

	cmd := exec.CommandContext(ctx, "python3", "-c", pyScript, dbPath)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("read library.db: %w (%s)", err, strings.TrimSpace(stderr.String()))
	}

	var rows []rawSpotifyRow
	if err := json.Unmarshal(stdout.Bytes(), &rows); err != nil {
		return fmt.Errorf("decode library.db rows: %w", err)
	}

	lyricsDir := filepath.Join(c.storageDir, "lyrics")
	tracks := make([]domain.Track, 0, len(rows))
	byID := make(map[string]domain.Track, len(rows))
	audioPaths := make(map[string]string, len(rows))
	lyricsPaths := make(map[string]string, len(rows))

	lyricsMatched := 0
	for _, r := range rows {
		fp := resolveAudioFile(c.storageDir, r.FilePath)
		if fp == "" {
			continue
		}

		var artists []string
		_ = json.Unmarshal([]byte(r.ArtistsJSON), &artists)
		artistLabel := strings.Join(artists, ", ")
		if artistLabel == "" {
			artistLabel = "Spotify Local"
		}

		lyricPath := resolveLyricFile(lyricsDir, r.SpotifyID, r.ContentHash, r.ID)
		hasLyrics := lyricPath != ""
		if hasLyrics {
			lyricsMatched++
		}

		id := "sp_" + r.ID
		durSec := 0
		if r.DurationMs > 0 {
			durSec = (r.DurationMs + 500) / 1000
		}

		tr := domain.Track{
			ID:          id,
			Title:       strings.TrimSpace(r.Title),
			Artist:      artistLabel,
			DurationSec: durSec,
			FileName:    filepath.Base(fp),
			Source:      "spotify_local",
			HasLyrics:   hasLyrics,
			IsBase:      false,
			CreatedAt:   time.Now().UTC(),
		}
		if tr.Title == "" {
			tr.Title = strings.TrimSuffix(tr.FileName, filepath.Ext(tr.FileName))
		}

		tracks = append(tracks, tr)
		byID[id] = tr
		audioPaths[id] = fp
		if hasLyrics {
			lyricsPaths[id] = lyricPath
		}
	}

	c.mu.Lock()
	c.tracks = tracks
	c.byID = byID
	c.audioPaths = audioPaths
	c.lyricsPaths = lyricsPaths
	c.mu.Unlock()

	log.Printf("[music] mounted SpotifyUltimate read-only catalog: %d tracks (%d with syllable-synced lyrics)", len(tracks), lyricsMatched)
	return nil
}

func resolveAudioFile(storageDir, rawPath string) string {
	raw := strings.TrimSpace(rawPath)
	if raw == "" {
		return ""
	}
	base := filepath.Base(raw)
	if base != "" && base != "." && base != string(filepath.Separator) && storageDir != "" {
		localCandidates := []string{
			filepath.Join(storageDir, "library", "tracks", base),
			filepath.Join(storageDir, "tracks", base),
			filepath.Join(storageDir, "audio", base),
			filepath.Join(storageDir, base),
		}
		for _, cand := range localCandidates {
			if _, err := os.Stat(cand); err == nil {
				return cand
			}
		}
	}
	if _, err := os.Stat(raw); err == nil {
		return raw
	}
	return ""
}

func resolveLyricFile(lyricsDir, spotifyID, contentHash, trackID string) string {
	candidates := make([]string, 0, 3)
	if spotifyID = strings.TrimSpace(spotifyID); spotifyID != "" {
		candidates = append(candidates, filepath.Join(lyricsDir, "sp_"+spotifyID+".json"))
	}
	if contentHash = strings.TrimSpace(contentHash); contentHash != "" {
		candidates = append(candidates, filepath.Join(lyricsDir, contentHash+".json"))
	}
	if trackID = strings.TrimSpace(trackID); trackID != "" {
		candidates = append(candidates, filepath.Join(lyricsDir, trackID+".json"))
	}
	for _, p := range candidates {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	return ""
}

func (c *SpotifyUltimateCatalog) List(_ context.Context) ([]domain.Track, error) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	out := make([]domain.Track, len(c.tracks))
	copy(out, c.tracks)
	return out, nil
}

func (c *SpotifyUltimateCatalog) GetByID(_ context.Context, id string) (domain.Track, string, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	tr, ok := c.byID[id]
	if !ok {
		return domain.Track{}, "", false
	}
	return tr, c.audioPaths[id], true
}

func (c *SpotifyUltimateCatalog) GetLyrics(_ context.Context, id string) (*domain.SyncedLyrics, bool, error) {
	c.mu.RLock()
	lp := c.lyricsPaths[id]
	c.mu.RUnlock()
	if lp == "" {
		return nil, false, nil
	}

	raw, err := os.ReadFile(lp)
	if err != nil {
		return nil, false, err
	}
	var parsed domain.SyncedLyrics
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, false, err
	}
	if len(parsed.Lines) == 0 {
		return nil, false, nil
	}
	return &parsed, true, nil
}
