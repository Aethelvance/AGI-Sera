package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"agi-sera/backend/internal/music/domain"
)

type libraryFile struct {
	Tracks []domain.Track `json:"tracks"`
}

// JSONLibraryRepository stores track metadata in library.json alongside normalized .m4a files.
type JSONLibraryRepository struct {
	mu       sync.RWMutex
	dir      string
	metaPath string
	tracks   []domain.Track
}

func NewJSONLibraryRepository(dir string) (*JSONLibraryRepository, error) {
	cleanDir := filepath.Clean(dir)
	if err := os.MkdirAll(cleanDir, 0o755); err != nil {
		return nil, fmt.Errorf("create music dir: %w", err)
	}

	repo := &JSONLibraryRepository{
		dir:      cleanDir,
		metaPath: filepath.Join(cleanDir, "library.json"),
	}
	if err := repo.load(); err != nil {
		return nil, err
	}
	return repo, nil
}

func (r *JSONLibraryRepository) DataDir() string {
	return r.dir
}

func (r *JSONLibraryRepository) load() error {
	// Sweep orphaned temp directories/files left behind by abrupt restarts or killed downloads
	if entries, dirErr := os.ReadDir(r.dir); dirErr == nil {
		for _, e := range entries {
			name := e.Name()
			if (e.IsDir() && strings.HasPrefix(name, ".sera-dl-")) ||
				(!e.IsDir() && (strings.HasSuffix(name, ".tmp.m4a") || strings.HasSuffix(name, ".tmp"))) {
				_ = os.RemoveAll(filepath.Join(r.dir, name))
			}
		}
	}

	raw, err := os.ReadFile(r.metaPath)
	if errors.Is(err, os.ErrNotExist) {
		r.tracks = []domain.Track{}
		return nil
	}
	if err != nil {
		return fmt.Errorf("read music library: %w", err)
	}

	var parsed libraryFile
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return fmt.Errorf("parse music library: %w", err)
	}

	// Keep only entries whose backing audio file still exists on disk.
	valid := make([]domain.Track, 0, len(parsed.Tracks))
	for _, tr := range parsed.Tracks {
		if p, err := r.AudioPath(tr.FileName); err == nil {
			if _, statErr := os.Stat(p); statErr == nil {
				if _, lrcErr := os.Stat(r.lyricsPath(tr.ID)); lrcErr == nil {
					tr.HasLyrics = true
				}
				valid = append(valid, tr)
			}
		}
	}
	r.tracks = valid
	return nil
}

func (r *JSONLibraryRepository) lyricsPath(trackID string) string {
	clean := filepath.Base(strings.TrimSpace(trackID))
	return filepath.Join(r.dir, "lyrics", clean+".json")
}

func (r *JSONLibraryRepository) SaveLyrics(_ context.Context, trackID string, lyrics *domain.SyncedLyrics) error {
	if lyrics == nil {
		return nil
	}
	lrcDir := filepath.Join(r.dir, "lyrics")
	if err := os.MkdirAll(lrcDir, 0o755); err != nil {
		return err
	}
	payload, err := json.Marshal(lyrics)
	if err != nil {
		return err
	}
	dst := r.lyricsPath(trackID)
	tmp := dst + ".tmp"
	if err := os.WriteFile(tmp, payload, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, dst)
}

func (r *JSONLibraryRepository) LoadLyrics(_ context.Context, trackID string) (*domain.SyncedLyrics, bool, error) {
	raw, err := os.ReadFile(r.lyricsPath(trackID))
	if errors.Is(err, os.ErrNotExist) {
		return nil, false, nil
	}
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

func (r *JSONLibraryRepository) persistLocked() error {
	payload, err := json.MarshalIndent(libraryFile{Tracks: r.tracks}, "", "  ")
	if err != nil {
		return err
	}
	tmpPath := r.metaPath + ".tmp"
	if err := os.WriteFile(tmpPath, payload, 0o644); err != nil {
		return err
	}
	return os.Rename(tmpPath, r.metaPath)
}

func (r *JSONLibraryRepository) List(_ context.Context) ([]domain.Track, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]domain.Track, len(r.tracks))
	copy(out, r.tracks)
	return out, nil
}

func (r *JSONLibraryRepository) GetByID(_ context.Context, id string) (domain.Track, bool, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	for _, tr := range r.tracks {
		if tr.ID == id {
			return tr, true, nil
		}
	}
	return domain.Track{}, false, nil
}

func (r *JSONLibraryRepository) Save(_ context.Context, track domain.Track) error {
	r.mu.Lock()
	defer r.mu.Unlock()

	replaced := false
	for i := range r.tracks {
		if r.tracks[i].ID == track.ID {
			r.tracks[i] = track
			replaced = true
			break
		}
	}
	if !replaced {
		r.tracks = append(r.tracks, track)
	}
	return r.persistLocked()
}

func (r *JSONLibraryRepository) Delete(_ context.Context, id string) error {
	r.mu.Lock()
	defer r.mu.Unlock()

	var removed *domain.Track
	next := make([]domain.Track, 0, len(r.tracks))
	for i := range r.tracks {
		if r.tracks[i].ID == id {
			tr := r.tracks[i]
			removed = &tr
			continue
		}
		next = append(next, r.tracks[i])
	}
	if removed == nil {
		return nil
	}
	r.tracks = next
	if err := r.persistLocked(); err != nil {
		return err
	}
	if p, err := r.AudioPath(removed.FileName); err == nil {
		_ = os.Remove(p)
	}
	_ = os.Remove(r.lyricsPath(removed.ID))
	return nil
}

func (r *JSONLibraryRepository) AudioPath(fileName string) (string, error) {
	base := filepath.Base(strings.TrimSpace(fileName))
	if base == "" || base == "." || base == "/" || strings.Contains(base, "..") {
		return "", fmt.Errorf("invalid audio file name: %q", fileName)
	}
	return filepath.Join(r.dir, base), nil
}
