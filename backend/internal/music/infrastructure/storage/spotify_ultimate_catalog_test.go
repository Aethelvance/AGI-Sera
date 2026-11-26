package storage

import (
	"os"
	"path/filepath"
	"testing"
)

func TestResolveAudioFileSupportsPortableCopiedCatalog(t *testing.T) {
	tmp := t.TempDir()
	tracksDir := filepath.Join(tmp, "library", "tracks")
	if err := os.MkdirAll(tracksDir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	localTrack := filepath.Join(tracksDir, "KAROL G - QLONA_3054571a.m4a")
	if err := os.WriteFile(localTrack, []byte("m4a"), 0o644); err != nil {
		t.Fatalf("write: %v", err)
	}

	// Simulate library.db still storing the old external machine path after copying into AGI-Sera
	staleDBPath := "/nonexistent/old/SpotifyUltimate/storage/library/tracks/KAROL G - QLONA_3054571a.m4a"
	got := resolveAudioFile(tmp, staleDBPath)
	if got != localTrack {
		t.Fatalf("expected portable local track %q, got %q", localTrack, got)
	}
}
