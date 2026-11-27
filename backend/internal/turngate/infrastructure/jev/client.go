package jev

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"time"

	"agi-sera/backend/internal/turngate/domain"
)

func drainAndClose(body io.ReadCloser) {
	if body == nil {
		return
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(body, 8192))
	_ = body.Close()
}

const (
	defaultEndpoint = "https://api.typesafe.ai/v1/systemone"
	defaultModel    = "jev-latest"
)

type Client struct {
	apiKey   string
	endpoint string
	model    string
	client   *http.Client
}

func NewClient(apiKey string) *Client {
	return &Client{
		apiKey:   strings.TrimSpace(apiKey),
		endpoint: defaultEndpoint,
		model:    defaultModel,
		client:   &http.Client{Timeout: 3500 * time.Millisecond},
	}
}

func (c *Client) Configured() bool {
	return c != nil && c.apiKey != ""
}

// Strict TypeSafe System One request envelope: exactly {model, state, questions}.
type systemOneRequest struct {
	Model     string                 `json:"model"`
	State     map[string]any         `json:"state"`
	Questions map[string]questionDef `json:"questions"`
}

type questionDef struct {
	Type         string            `json:"type"`
	Instructions string            `json:"instructions"`
	Criteria     map[string]string `json:"criteria"`
}

type systemOneResponse struct {
	Answers map[string]answerPayload `json:"answers"`
	Usage   struct {
		InputTokens  int `json:"input_tokens"`
		OutputTokens int `json:"output_tokens"`
	} `json:"usage"`
}

type answerPayload struct {
	Noul *float64 `json:"noul,omitempty"`
}

func (c *Client) JudgeTurn(
	ctx context.Context,
	input domain.TurnContext,
) (domain.TurnJudgment, error) {
	started := time.Now()
	if !c.Configured() {
		return domain.TurnJudgment{Source: "error:Unconfigured"}, errors.New("TYPESAFE_API_KEY not configured")
	}

	state := map[string]any{
		"transcript":                  input.Transcript,
		"assistant_is_speaking":       input.AssistantIsSpeaking,
		"assistant_current_utterance": truncate(input.AssistantCurrentUtterance, 260),
		"last_assistant_message":      truncate(input.LastAssistantMessage, 260),
		"is_partial_transcript":       input.IsPartial,
		"silence_ms":                  input.SilenceMs,
		"speech_duration_ms":          input.SpeechDurationMs,
	}
	if input.UserLookingAtCamera != nil {
		state["user_looking_at_camera"] = *input.UserLookingAtCamera
	}

	reqBody := systemOneRequest{
		Model: c.model,
		State: state,
		Questions: map[string]questionDef{
			"is_coherent_speech": {
				Type:         "noul",
				Instructions: "Judge whether `transcript` is coherent, intentional human speech in Spanish or English rather than microphone noise, coughs, isolated filler sounds, Whisper subtitle artifacts, or garbled fragments.",
				Criteria: map[string]string{
					"true":  "Clear human words carrying real conversational intent, a question, statement, or command.",
					"false": "Noise artifact, hallucinated subtitle phrase, isolated filler sound (mmm/eh/aja), cough, or incoherent fragments.",
				},
			},
			"is_directed_to_assistant": {
				Type:         "noul",
				Instructions: "Considering `transcript`, `assistant_is_speaking`, `assistant_current_utterance`, `last_assistant_message`, and `user_looking_at_camera` if present, judge whether the speaker is intentionally addressing the AI assistant Sera. Note: the user intentionally opened their microphone for a 1-on-1 voice session with Sera; when `assistant_is_speaking` is false, natural commands (playing games/music, camera control, questions), slight stutters or self-corrections (e.g. 'ponte, el, ponte tanques'), short replies, and remarks reacting to Sera ('ya me escucha') ARE directed to Sera unless unmistakably background TV/radio or addressing another named human. When `assistant_is_speaking` is true, be stricter and reject speaker echo or passive backchannel ('aja', 'si', 'mmm').",
				Criteria: map[string]string{
					"true":  "Query, reply, follow-up, informal command (even with slight stutters), remark about Sera while idle, or intentional interruption/command.",
					"false": "Echo/bleed of `assistant_current_utterance`, passive backchannel while Sera talks ('aja', 'claro', 'mmm'), unrelated background TV/radio, or clearly talking to a different named human.",
				},
			},
			"is_complete_turn": {
				Type:         "noul",
				Instructions: "Judge whether `transcript` expresses a complete thought, question, or command ready for Sera to act on now, rather than trailing off mid-clause or mid-sentence waiting for more words.",
				Criteria: map[string]string{
					"true":  "Complete question, statement, or clear command/interruption ready for Sera to respond immediately.",
					"false": "Clearly cut off mid-clause or trailing off (e.g. ending in 'que...', 'porque...', 'para que...', 'estaba pensando en...') and needing more time to finish.",
				},
			},
		},
	}

	encoded, err := json.Marshal(reqBody)
	if err != nil {
		return domain.TurnJudgment{
			Source:    "error:Marshal",
			LatencyMs: time.Since(started).Milliseconds(),
		}, err
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.endpoint, bytes.NewReader(encoded))
	if err != nil {
		return domain.TurnJudgment{
			Source:    "error:Request",
			LatencyMs: time.Since(started).Milliseconds(),
		}, err
	}
	httpReq.Header.Set("Authorization", "Bearer "+c.apiKey)
	httpReq.Header.Set("Content-Type", "application/json")

	resp, err := c.client.Do(httpReq)
	latencyMs := time.Since(started).Milliseconds()
	if err != nil {
		return domain.TurnJudgment{
			Source:    "error:Transport",
			Model:     c.model,
			LatencyMs: latencyMs,
		}, err
	}
	defer drainAndClose(resp.Body)

	if resp.StatusCode >= 300 {
		return domain.TurnJudgment{
			Source:    fmt.Sprintf("error:HTTP%d", resp.StatusCode),
			Model:     c.model,
			LatencyMs: latencyMs,
		}, fmt.Errorf("jev returned HTTP %d", resp.StatusCode)
	}

	var parsed systemOneResponse
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return domain.TurnJudgment{
			Source:    "error:Decode",
			Model:     c.model,
			LatencyMs: latencyMs,
		}, err
	}

	coherent, ok1 := readNoul(parsed.Answers["is_coherent_speech"])
	directed, ok2 := readNoul(parsed.Answers["is_directed_to_assistant"])
	complete, ok3 := readNoul(parsed.Answers["is_complete_turn"])
	if !ok1 || !ok2 || !ok3 {
		return domain.TurnJudgment{
			Source:    "error:MalformedVerdict",
			Model:     c.model,
			LatencyMs: latencyMs,
		}, errors.New("jev response missing required typed noul fields")
	}

	return domain.TurnJudgment{
		IsCoherentSpeech:      coherent,
		IsDirectedToAssistant: directed,
		IsCompleteTurn:        complete,
		Source:                "jev",
		Model:                 c.model,
		LatencyMs:             latencyMs,
		InputTokens:           parsed.Usage.InputTokens,
	}, nil
}

func readNoul(a answerPayload) (float64, bool) {
	if a.Noul == nil || math.IsNaN(*a.Noul) || math.IsInf(*a.Noul, 0) {
		return 0, false
	}
	v := *a.Noul
	if v < 0 || v > 1 {
		return 0, false
	}
	return v, true
}

func truncate(s string, maxChars int) string {
	runes := []rune(strings.TrimSpace(s))
	if len(runes) <= maxChars {
		return string(runes)
	}
	return string(runes[:maxChars])
}
