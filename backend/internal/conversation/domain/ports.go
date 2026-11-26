package domain

import "context"

type LLMGatewayPort interface {
	StreamReply(
		ctx context.Context,
		prompt Prompt,
		history []HistoryMessage,
		awareness VisualAwareness,
		onToken func(delta string) error,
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
