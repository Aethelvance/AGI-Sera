package application

import (
	"context"
	"fmt"
	"sync/atomic"
	"time"

	"agi-sera/backend/internal/leaderboard/domain"
)

type RecordScoreInput struct {
	GameID         string
	PlayerName     string
	Score          int
	Wave           int
	ShipsDestroyed int
}

type ManageLeaderboardUseCase struct {
	repo domain.LeaderboardRepositoryPort
	seq  atomic.Uint64
}

func NewManageLeaderboardUseCase(repo domain.LeaderboardRepositoryPort) *ManageLeaderboardUseCase {
	return &ManageLeaderboardUseCase{repo: repo}
}

func (uc *ManageLeaderboardUseCase) RecordScore(
	ctx context.Context,
	input RecordScoreInput,
) (domain.RecordScoreResult, error) {
	now := time.Now().UTC()
	id := fmt.Sprintf("run-%d-%d", now.UnixMilli(), uc.seq.Add(1))
	entry, err := domain.NewScoreEntry(
		id,
		input.GameID,
		input.PlayerName,
		input.Score,
		input.Wave,
		input.ShipsDestroyed,
		now,
	)
	if err != nil {
		return domain.RecordScoreResult{}, err
	}
	return uc.repo.Record(ctx, entry)
}

func (uc *ManageLeaderboardUseCase) GetTop(ctx context.Context, limit int) ([]domain.ScoreEntry, error) {
	return uc.GetTopByGame(ctx, domain.GameSpaceShooter, limit)
}

func (uc *ManageLeaderboardUseCase) GetTopByGame(ctx context.Context, gameID string, limit int) ([]domain.ScoreEntry, error) {
	if limit <= 0 {
		limit = 10
	}
	return uc.repo.TopByGame(ctx, domain.NormalizeGameID(gameID), limit)
}

func (uc *ManageLeaderboardUseCase) GetAllByGame(ctx context.Context, limit int) (map[string][]domain.ScoreEntry, error) {
	if limit <= 0 {
		limit = 10
	}
	space, err := uc.repo.TopByGame(ctx, domain.GameSpaceShooter, limit)
	if err != nil {
		return nil, err
	}
	pong, err := uc.repo.TopByGame(ctx, domain.GameNeonPong, limit)
	if err != nil {
		return nil, err
	}
	tank, err := uc.repo.TopByGame(ctx, domain.GameTank1990, limit)
	if err != nil {
		return nil, err
	}
	return map[string][]domain.ScoreEntry{
		domain.GameSpaceShooter: space,
		domain.GameNeonPong:     pong,
		domain.GameTank1990:     tank,
	}, nil
}
