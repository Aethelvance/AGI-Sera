package domain

import "context"

// GameRouteInput supplies structured conversational state for JEV System One
// to decide whether game context/tools belong in this turn.
type GameRouteInput struct {
	UserMessage             string
	LastAssistantMessage    string
	RecentTurns             []HistoryMessage
	KnownPlayerName         string
	GameCurrentlyActive     bool
	ActiveGameID            string
	ActiveImitatedVoiceName string
}

// GameRouteVerdict carries calibrated probabilities from JEV (or deterministic fallback)
// so code—not the LLM—gates game, music, camera, voice-imitation, and tech self-knowledge contexts.
type GameRouteVerdict struct {
	IsGameRelated           float64
	WantsToStartGame        float64
	HasChosenGame           float64
	HasProvidedPlayerName   float64
	WantsToCheckLeaderboard float64
	WantsToStopGame         float64
	WantsMusicControl       float64
	WantsCameraControl      float64
	WantsVoiceImitation     float64
	HasImitationName        float64
	WantsVoiceReset         float64
	AsksTechKnowledge       float64
	Source                  string // "jev" | "fallback:<reason>"
	Model                   string
	LatencyMs               int64
	InputTokens             int
}

// GameRouterPort decouples conversation orchestration from JEV System One HTTP transport.
type GameRouterPort interface {
	RouteGameIntent(ctx context.Context, input GameRouteInput) (GameRouteVerdict, error)
}
