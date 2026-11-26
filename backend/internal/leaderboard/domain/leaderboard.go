package domain

import (
	"context"
	"errors"
	"strings"
	"time"
)

const (
	MaxPlayerNameRunes = 32
	GameSpaceShooter   = "space_shooter"
	GameNeonPong       = "neon_pong"
	GameTank1990       = "tank_1990"
)

type ScoreEntry struct {
	ID             string    `json:"id"`
	GameID         string    `json:"gameId"`
	PlayerName     string    `json:"playerName"`
	Score          int       `json:"score"`
	Wave           int       `json:"wave"`
	ShipsDestroyed int       `json:"shipsDestroyed"`
	PlayedAt       time.Time `json:"playedAt"`
}

type RecordScoreResult struct {
	GameID         string       `json:"gameId"`
	Entry          ScoreEntry   `json:"entry"`
	Rank           int          `json:"rank"`
	TotalPlayers   int          `json:"totalPlayers"`
	IsNewHighScore bool         `json:"isNewHighScore"`
	TopEntries     []ScoreEntry `json:"topEntries"`
}

func NormalizeGameID(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case GameNeonPong, "pong", "ping_pong", "pingpong":
		return GameNeonPong
	case GameTank1990, "tank", "tanque", "tanques", "battle_city":
		return GameTank1990
	default:
		return GameSpaceShooter
	}
}

func IsKnownGameID(raw string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case GameSpaceShooter, "naves", "navecitas", "spaceships":
		return GameSpaceShooter, true
	case GameNeonPong, "pong", "ping_pong", "pingpong":
		return GameNeonPong, true
	case GameTank1990, "tank", "tanque", "tanques", "battle_city":
		return GameTank1990, true
	default:
		return "", false
	}
}

func SanitizePlayerName(raw string) (string, error) {
	cleaned := strings.Join(strings.Fields(strings.TrimSpace(raw)), " ")
	if cleaned == "" {
		return "", errors.New("player name cannot be empty")
	}
	runes := []rune(cleaned)
	if len(runes) > MaxPlayerNameRunes {
		cleaned = string(runes[:MaxPlayerNameRunes])
	}
	return cleaned, nil
}

func NewScoreEntry(id, gameID, rawPlayerName string, score, wave, shipsDestroyed int, playedAt time.Time) (ScoreEntry, error) {
	name, err := SanitizePlayerName(rawPlayerName)
	if err != nil {
		return ScoreEntry{}, err
	}
	if score < 0 {
		return ScoreEntry{}, errors.New("score cannot be negative")
	}
	if wave < 1 {
		wave = 1
	}
	if shipsDestroyed < 0 {
		shipsDestroyed = 0
	}
	if playedAt.IsZero() {
		playedAt = time.Now().UTC()
	}
	return ScoreEntry{
		ID:             id,
		GameID:         NormalizeGameID(gameID),
		PlayerName:     name,
		Score:          score,
		Wave:           wave,
		ShipsDestroyed: shipsDestroyed,
		PlayedAt:       playedAt.UTC(),
	}, nil
}

type LeaderboardRepositoryPort interface {
	Record(ctx context.Context, entry ScoreEntry) (RecordScoreResult, error)
	TopByGame(ctx context.Context, gameID string, limit int) ([]ScoreEntry, error)
}
