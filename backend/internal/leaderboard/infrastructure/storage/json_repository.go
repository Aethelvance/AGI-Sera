package storage

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"sync"

	"agi-sera/backend/internal/leaderboard/domain"
)

const maxStoredEntriesPerGame = 200

type JSONLeaderboardRepository struct {
	path    string
	mu      sync.RWMutex
	entries []domain.ScoreEntry
}

func NewJSONLeaderboardRepository(path string) (*JSONLeaderboardRepository, error) {
	repo := &JSONLeaderboardRepository{
		path:    path,
		entries: []domain.ScoreEntry{},
	}
	if err := repo.load(); err != nil {
		return nil, err
	}
	return repo, nil
}

func (r *JSONLeaderboardRepository) load() error {
	raw, err := os.ReadFile(r.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	if len(raw) == 0 {
		return nil
	}
	var loaded []domain.ScoreEntry
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return err
	}
	for i := range loaded {
		loaded[i].GameID = domain.NormalizeGameID(loaded[i].GameID)
	}
	sortEntries(loaded)
	r.entries = loaded
	return nil
}

func (r *JSONLeaderboardRepository) persistLocked() error {
	dir := filepath.Dir(r.path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(r.entries, "", "  ")
	if err != nil {
		return err
	}
	tmpPath := r.path + ".tmp"
	if err := os.WriteFile(tmpPath, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmpPath, r.path)
}

func sortEntries(entries []domain.ScoreEntry) {
	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].Score != entries[j].Score {
			return entries[i].Score > entries[j].Score
		}
		if entries[i].Wave != entries[j].Wave {
			return entries[i].Wave > entries[j].Wave
		}
		return entries[i].PlayedAt.Before(entries[j].PlayedAt)
	})
}

func (r *JSONLeaderboardRepository) entriesForGameLocked(gameID string) []domain.ScoreEntry {
	norm := domain.NormalizeGameID(gameID)
	filtered := make([]domain.ScoreEntry, 0)
	for _, e := range r.entries {
		if domain.NormalizeGameID(e.GameID) == norm {
			filtered = append(filtered, e)
		}
	}
	sortEntries(filtered)
	return filtered
}

func (r *JSONLeaderboardRepository) Record(
	_ context.Context,
	entry domain.ScoreEntry,
) (domain.RecordScoreResult, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	entry.GameID = domain.NormalizeGameID(entry.GameID)
	prevForGame := r.entriesForGameLocked(entry.GameID)
	previousTopScore := -1
	if len(prevForGame) > 0 {
		previousTopScore = prevForGame[0].Score
	}

	r.entries = append(r.entries, entry)
	sortEntries(r.entries)

	// Cap entries per game cleanly
	counts := make(map[string]int)
	trimmed := make([]domain.ScoreEntry, 0, len(r.entries))
	for _, e := range r.entries {
		gid := domain.NormalizeGameID(e.GameID)
		if counts[gid] >= maxStoredEntriesPerGame {
			continue
		}
		counts[gid]++
		trimmed = append(trimmed, e)
	}
	r.entries = trimmed

	if err := r.persistLocked(); err != nil {
		return domain.RecordScoreResult{}, err
	}

	gameBoard := r.entriesForGameLocked(entry.GameID)
	rank := len(gameBoard)
	for idx, item := range gameBoard {
		if item.ID == entry.ID {
			rank = idx + 1
			break
		}
	}

	topLimit := 10
	if len(gameBoard) < topLimit {
		topLimit = len(gameBoard)
	}
	topCopy := make([]domain.ScoreEntry, topLimit)
	copy(topCopy, gameBoard[:topLimit])

	isNewHigh := rank == 1 && entry.Score > previousTopScore

	return domain.RecordScoreResult{
		GameID:         entry.GameID,
		Entry:          entry,
		Rank:           rank,
		TotalPlayers:   len(gameBoard),
		IsNewHighScore: isNewHigh,
		TopEntries:     topCopy,
	}, nil
}

func (r *JSONLeaderboardRepository) TopByGame(_ context.Context, gameID string, limit int) ([]domain.ScoreEntry, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()

	gameBoard := r.entriesForGameLocked(gameID)
	if limit <= 0 || limit > len(gameBoard) {
		limit = len(gameBoard)
	}
	out := make([]domain.ScoreEntry, limit)
	copy(out, gameBoard[:limit])
	return out, nil
}
