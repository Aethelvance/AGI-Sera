package tools_test

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"

	convdomain "agi-sera/backend/internal/conversation/domain"
	lbapp "agi-sera/backend/internal/leaderboard/application"
	lbdomain "agi-sera/backend/internal/leaderboard/domain"
	"agi-sera/backend/internal/leaderboard/infrastructure/storage"
	"agi-sera/backend/internal/tools"
)

func TestRegistryStartGameRequiresGameAndNameAndEmitsAction(t *testing.T) {
	repo, err := storage.NewJSONLeaderboardRepository(filepath.Join(t.TempDir(), "lb.json"))
	if err != nil {
		t.Fatalf("repo: %v", err)
	}
	lbUC := lbapp.NewManageLeaderboardUseCase(repo)
	_, _ = lbUC.RecordScore(context.Background(), lbapp.RecordScoreInput{
		GameID: lbdomain.GameNeonPong, PlayerName: "Aethel", Score: 1850, Wave: 4, ShipsDestroyed: 19,
	})

	reg := tools.NewRegistry(lbUC, nil)

	missingGame, _ := reg.Execute(context.Background(), convdomain.ToolCall{
		ID:            "call_0",
		Name:          tools.ToolStartSwarmGame,
		ArgumentsJSON: `{"player_name":"Mateo"}`,
	})
	if missingGame.ClientAction != nil {
		t.Fatalf("expected no client action when game_id is missing")
	}

	missingName, _ := reg.Execute(context.Background(), convdomain.ToolCall{
		ID:            "call_1",
		Name:          tools.ToolStartSwarmGame,
		ArgumentsJSON: `{"game_id":"neon_pong","player_name":"   "}`,
	})
	if missingName.ClientAction != nil {
		t.Fatalf("expected no client action when player name is missing")
	}

	okRes, err := reg.Execute(context.Background(), convdomain.ToolCall{
		ID:            "call_2",
		Name:          tools.ToolStartSwarmGame,
		ArgumentsJSON: `{"game_id":"neon_pong","player_name":"Mateo"}`,
	})
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if okRes.ClientAction == nil || okRes.ClientAction.Type != "start_swarm_game" {
		t.Fatalf("expected start_swarm_game action, got %+v", okRes.ClientAction)
	}
	if okRes.ClientAction.Payload["gameId"] != lbdomain.GameNeonPong || okRes.ClientAction.Payload["playerName"] != "Mateo" {
		t.Fatalf("unexpected payload: %+v", okRes.ClientAction.Payload)
	}

	var parsed map[string]any
	if err := json.Unmarshal([]byte(okRes.OutputJSON), &parsed); err != nil {
		t.Fatalf("invalid output json: %v", err)
	}
	if parsed["topScore"] != float64(1850) {
		t.Fatalf("expected pong topScore 1850, got %v", parsed["topScore"])
	}
}
