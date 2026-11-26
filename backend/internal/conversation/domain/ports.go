package domain

import "context"

type LLMGatewayPort interface {
	StreamReply(
		ctx context.Context,
		prompt Prompt,
		history []HistoryMessage,
		awareness VisualAwareness,
		gameState LiveGameState,
		includeGamePrompt bool,
		includeMusicPrompt bool,
		tools ToolExecutorPort,
		onToken func(delta string) error,
		onAction func(action ClientAction) error,
	) error
}

type SpeechSynthesizerPort interface {
	Synthesize(ctx context.Context, text string, opts SpeechOptions) (SynthesizeResult, error)
	SynthesizeStream(
		ctx context.Context,
		text string,
		opts SpeechOptions,
		onChunk func(chunk AudioChunk) error,
	) error
	HealthCheck(ctx context.Context) error
}

// VisualContextProviderPort supplies optional live visual awareness to conversation turns
// without coupling the conversation domain to the perception infrastructure.
type VisualContextProviderPort interface {
	CurrentAwareness(ctx context.Context) VisualAwareness
}

// LeaderboardSummaryProviderPort supplies compact top standings for live mid-game replies
// without requiring an extra tool-call round-trip.
type LeaderboardSummaryProviderPort interface {
	TopStandings(ctx context.Context, gameID string, limit int) []LeaderboardEntrySummary
}
