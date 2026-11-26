package domain

import "context"

type TurnAction string

const (
	ActionRespond             TurnAction = "respond"
	ActionInterruptAndRespond TurnAction = "interrupt_and_respond"
	ActionWaitMore            TurnAction = "wait_more"
	ActionIgnore              TurnAction = "ignore"
)

type TurnContext struct {
	Transcript                string
	AssistantIsSpeaking       bool
	AssistantRecentlySpoke    bool
	AssistantCurrentUtterance string
	LastAssistantMessage      string
	UserLookingAtCamera       *bool
	IsPartial                 bool
	ForcedCommit              bool
	SilenceMs                 int
	SpeechDurationMs          int
}

type TurnJudgment struct {
	IsCoherentSpeech      float64 `json:"isCoherentSpeech"`
	IsDirectedToAssistant float64 `json:"isDirectedToAssistant"`
	IsCompleteTurn        float64 `json:"isCompleteTurn"`
	Source                string  `json:"source"` // "jev" | "code_veto" | "code_fallback" | "error:<Type>"
	Model                 string  `json:"model,omitempty"`
	LatencyMs             int64   `json:"latencyMs"`
	InputTokens           int     `json:"inputTokens"`
}

type TurnDecision struct {
	Action     TurnAction   `json:"action"`
	Transcript string       `json:"transcript"`
	Reason     string       `json:"reason"`
	Confidence float64      `json:"confidence"`
	Judgment   TurnJudgment `json:"judgment"`
}

// TurnJudgePort is the outbound port to a calibrated semantic judge (Jev System One).
type TurnJudgePort interface {
	JudgeTurn(ctx context.Context, input TurnContext) (TurnJudgment, error)
}
