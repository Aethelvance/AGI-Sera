package application_test

import (
	"context"
	"path/filepath"
	"testing"

	"agi-sera/backend/internal/leaderboard/application"
	"agi-sera/backend/internal/leaderboard/domain"
	"agi-sera/backend/internal/leaderboard/infrastructure/storage"
)

func TestLeaderboardPersistsSeparateTablesPerGame(t *testing.T) {
	filePath := filepath.Join(t.TempDir(), "leaderboard.json")
	repo, err := storage.NewJSONLeaderboardRepository(filePath)
	if err != nil {
		t.Fatalf("new repo: %v", err)
	}
	uc := application.NewManageLeaderboardUseCase(repo)

	space1, err := uc.RecordScore(context.Background(), application.RecordScoreInput{
		GameID:         domain.GameSpaceShooter,
		PlayerName:     "  Luis   Verastegui ",
		Score:          1200,
		Wave:           3,
		ShipsDestroyed: 14,
	})
	if err != nil {
		t.Fatalf("record space1: %v", err)
	}
	if space1.Entry.PlayerName != "Luis Verastegui" || space1.Rank != 1 || !space1.IsNewHighScore {
		t.Fatalf("unexpected space1: %+v", space1)
	}

	pong1, err := uc.RecordScore(context.Background(), application.RecordScoreInput{
		GameID:         domain.GameNeonPong,
		PlayerName:     "Ana",
		Score:          850,
		Wave:           2,
		ShipsDestroyed: 11,
	})
	if err != nil {
		t.Fatalf("record pong1: %v", err)
	}
	if pong1.GameID != domain.GameNeonPong || pong1.Rank != 1 || !pong1.IsNewHighScore {
		t.Fatalf("pong should have its own #1 rank, got %+v", pong1)
	}

	space2, err := uc.RecordScore(context.Background(), application.RecordScoreInput{
		GameID:         domain.GameSpaceShooter,
		PlayerName:     "Carlos",
		Score:          2600,
		Wave:           5,
		ShipsDestroyed: 31,
	})
	if err != nil {
		t.Fatalf("record space2: %v", err)
	}
	if space2.Rank != 1 || space2.TotalPlayers != 2 {
		t.Fatalf("unexpected space2: %+v", space2)
	}

	reloaded, err := storage.NewJSONLeaderboardRepository(filePath)
	if err != nil {
		t.Fatalf("reload repo: %v", err)
	}
	spaceTop, _ := reloaded.TopByGame(context.Background(), domain.GameSpaceShooter, 5)
	pongTop, _ := reloaded.TopByGame(context.Background(), domain.GameNeonPong, 5)
	if len(spaceTop) != 2 || spaceTop[0].PlayerName != "Carlos" {
		t.Fatalf("unexpected persisted space leaderboard: %+v", spaceTop)
	}
	if len(pongTop) != 1 || pongTop[0].PlayerName != "Ana" {
		t.Fatalf("unexpected persisted pong leaderboard: %+v", pongTop)
	}
}
