package llm

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"sort"
	"strings"
	"time"

	"agi-sera/backend/internal/conversation/domain"
)

const (
	openRouterEndpoint       = "https://openrouter.ai/api/v1/chat/completions"
	maxToolRounds            = 3
	defaultTemperature       = 0.85
	defaultFrequencyPenalty  = 0.15
	defaultPresencePenalty   = 0.25
	fewShotStartNotice       = "Ejemplos breves solo para calibrar tu ritmo y forma de hablar (no son parte de la charla actual):"
	fewShotEndBoundaryNotice = "Fin de ejemplos de estilo. A partir de aquí empieza la conversación real en vivo:"
)

type OpenRouterClient struct {
	apiKey     string
	model      string
	persona    domain.PersonaProfile
	httpClient *http.Client
}

func NewOpenRouterClient(apiKey, model string) *OpenRouterClient {
	return &OpenRouterClient{
		apiKey:  apiKey,
		model:   model,
		persona: domain.DefaultPersonaProfile(),
		httpClient: &http.Client{
			Timeout: 60 * time.Second,
		},
	}
}

type openAIToolFunction struct {
	Name        string         `json:"name"`
	Description string         `json:"description,omitempty"`
	Parameters  map[string]any `json:"parameters,omitempty"`
}

type openAIToolSpec struct {
	Type     string             `json:"type"`
	Function openAIToolFunction `json:"function"`
}

type openAIToolCallFunction struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

type openAIToolCall struct {
	ID       string                 `json:"id"`
	Type     string                 `json:"type"`
	Function openAIToolCallFunction `json:"function"`
}

type chatMessage struct {
	Role       string           `json:"role"`
	Content    string           `json:"content"`
	ToolCalls  []openAIToolCall `json:"tool_calls,omitempty"`
	ToolCallID string           `json:"tool_call_id,omitempty"`
	Name       string           `json:"name,omitempty"`
}

type reasoningConfig struct {
	Effort string `json:"effort"`
}

type providerPreferences struct {
	Sort string `json:"sort"`
}

type chatRequest struct {
	Model            string               `json:"model"`
	Messages         []chatMessage        `json:"messages"`
	Tools            []openAIToolSpec     `json:"tools,omitempty"`
	ToolChoice       string               `json:"tool_choice,omitempty"`
	Stream           bool                 `json:"stream"`
	Temperature      float64              `json:"temperature"`
	FrequencyPenalty float64              `json:"frequency_penalty,omitempty"`
	PresencePenalty  float64              `json:"presence_penalty,omitempty"`
	MaxTokens        int                  `json:"max_tokens"`
	Reasoning        *reasoningConfig     `json:"reasoning,omitempty"`
	Provider         *providerPreferences `json:"provider,omitempty"`
}

type sseToolCallDelta struct {
	Index    int    `json:"index"`
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

type sseChunk struct {
	Choices []struct {
		Delta struct {
			Content   string             `json:"content"`
			ToolCalls []sseToolCallDelta `json:"tool_calls"`
		} `json:"delta"`
		FinishReason string `json:"finish_reason"`
	} `json:"choices"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

type pendingToolCall struct {
	id   string
	name string
	args strings.Builder
}

func buildToolSpecs(executor domain.ToolExecutorPort) []openAIToolSpec {
	if executor == nil {
		return nil
	}
	defs := executor.Definitions()
	if len(defs) == 0 {
		return nil
	}
	specs := make([]openAIToolSpec, 0, len(defs))
	for _, d := range defs {
		specs = append(specs, openAIToolSpec{
			Type: "function",
			Function: openAIToolFunction{
				Name:        d.Name,
				Description: d.Description,
				Parameters:  d.Parameters,
			},
		})
	}
	return specs
}

func (c *OpenRouterClient) buildMessages(
	prompt domain.Prompt,
	history []domain.HistoryMessage,
	awareness domain.VisualAwareness,
	mood domain.SessionMoodSnapshot,
	gameState domain.LiveGameState,
	includeTechPrompt bool,
	includeGamePrompt bool,
	includeMusicPrompt bool,
	voiceImitationPrompt string,
) []chatMessage {
	fewShots := c.persona.FewShotDialogue()
	messages := make([]chatMessage, 0, len(history)+len(fewShots)*2+14)
	messages = append(messages, chatMessage{
		Role:    "system",
		Content: c.persona.CoreSystemPrompt(),
	})

	if len(fewShots) > 0 {
		messages = append(messages, chatMessage{
			Role:    "system",
			Content: fewShotStartNotice,
		})
		for _, ex := range fewShots {
			messages = append(messages,
				chatMessage{Role: "user", Content: ex.User},
				chatMessage{Role: "assistant", Content: ex.Assistant},
			)
		}
		messages = append(messages, chatMessage{
			Role:    "system",
			Content: fewShotEndBoundaryNotice,
		})
	}

	messages = append(messages, chatMessage{
		Role:    "system",
		Content: awareness.FormatPromptBlock(),
	})
	if envBlock := strings.TrimSpace(awareness.EnvironmentPromptBlock); envBlock != "" {
		messages = append(messages, chatMessage{
			Role:    "system",
			Content: envBlock,
		})
	}
	if mood.DominantTone != "" {
		messages = append(messages, chatMessage{
			Role:    "system",
			Content: mood.FormatPromptBlock(),
		})
	}
	if includeTechPrompt {
		messages = append(messages, chatMessage{
			Role:    "system",
			Content: c.persona.TechKnowledgePrompt(),
		})
	}
	if includeGamePrompt {
		messages = append(messages, chatMessage{
			Role:    "system",
			Content: c.persona.GamesSystemPrompt(),
		})
	}
	if includeMusicPrompt {
		messages = append(messages, chatMessage{
			Role:    "system",
			Content: c.persona.MusicSystemPrompt(),
		})
	}
	if trimmedVoicePrompt := strings.TrimSpace(voiceImitationPrompt); trimmedVoicePrompt != "" {
		messages = append(messages, chatMessage{
			Role:    "system",
			Content: trimmedVoicePrompt,
		})
	}
	if block := gameState.FormatPromptBlock(); block != "" {
		messages = append(messages, chatMessage{
			Role:    "system",
			Content: block,
		})
	}

	start := 0
	if len(history) > 10 {
		start = len(history) - 10
	}
	for _, msg := range history[start:] {
		if msg.Role != domain.RoleUser && msg.Role != domain.RoleAssistant {
			continue
		}
		trimmed := strings.TrimSpace(msg.Text)
		if trimmed == "" {
			continue
		}
		messages = append(messages, chatMessage{
			Role:    string(msg.Role),
			Content: trimmed,
		})
	}

	messages = append(messages, chatMessage{
		Role:    "user",
		Content: prompt.String(),
	})
	return messages
}

func (c *OpenRouterClient) StreamReply(
	ctx context.Context,
	prompt domain.Prompt,
	history []domain.HistoryMessage,
	awareness domain.VisualAwareness,
	mood domain.SessionMoodSnapshot,
	gameState domain.LiveGameState,
	includeTechPrompt bool,
	includeGamePrompt bool,
	includeMusicPrompt bool,
	voiceImitationPrompt string,
	tools domain.ToolExecutorPort,
	onToken func(delta string) error,
	onAction func(action domain.ClientAction) error,
) error {
	messages := c.buildMessages(
		prompt,
		history,
		awareness,
		mood,
		gameState,
		includeTechPrompt,
		includeGamePrompt,
		includeMusicPrompt,
		voiceImitationPrompt,
	)

	toolSpecs := buildToolSpecs(tools)
	receivedAnyText := false

	for round := 0; round < maxToolRounds; round++ {
		reqBody := chatRequest{
			Model:            c.model,
			Messages:         messages,
			Stream:           true,
			Temperature:      defaultTemperature,
			FrequencyPenalty: defaultFrequencyPenalty,
			PresencePenalty:  defaultPresencePenalty,
			MaxTokens:        900,
			Reasoning:        &reasoningConfig{Effort: "none"},
			Provider:         &providerPreferences{Sort: "latency"},
		}
		if len(toolSpecs) > 0 && round < maxToolRounds-1 {
			reqBody.Tools = toolSpecs
			reqBody.ToolChoice = "auto"
		}

		roundText, toolCalls, err := c.streamSingleRound(ctx, reqBody, round, &receivedAnyText, onToken)
		if err != nil {
			return err
		}

		if len(toolCalls) == 0 || tools == nil {
			break
		}

		assistantMsg := chatMessage{
			Role:      "assistant",
			Content:   roundText,
			ToolCalls: toolCalls,
		}
		messages = append(messages, assistantMsg)

		for _, tc := range toolCalls {
			log.Printf("[openrouter] tool_call round=%d name=%s args=%s", round, tc.Function.Name, tc.Function.Arguments)
			res, execErr := tools.Execute(ctx, domain.ToolCall{
				ID:            tc.ID,
				Name:          tc.Function.Name,
				ArgumentsJSON: tc.Function.Arguments,
			})
			if execErr != nil {
				res = domain.ToolExecutionResult{
					ToolCallID: tc.ID,
					Name:       tc.Function.Name,
					OutputJSON: fmt.Sprintf(`{"ok":false,"error":%q}`, execErr.Error()),
				}
			}
			if res.ClientAction != nil && onAction != nil {
				if err := onAction(*res.ClientAction); err != nil {
					return err
				}
			}
			messages = append(messages, chatMessage{
				Role:       "tool",
				ToolCallID: tc.ID,
				Name:       tc.Function.Name,
				Content:    res.OutputJSON,
			})
		}
	}

	if !receivedAnyText {
		return fmt.Errorf("el modelo no devolvió texto visible en la respuesta")
	}
	return nil
}

func (c *OpenRouterClient) streamSingleRound(
	ctx context.Context,
	reqBody chatRequest,
	round int,
	receivedAnyText *bool,
	onToken func(delta string) error,
) (string, []openAIToolCall, error) {
	payload, err := json.Marshal(reqBody)
	if err != nil {
		return "", nil, err
	}

	t0 := time.Now()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, openRouterEndpoint, bytes.NewReader(payload))
	if err != nil {
		return "", nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.apiKey)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("HTTP-Referer", "http://localhost:5173")
	req.Header.Set("X-Title", "AGI-Sera")

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return "", nil, fmt.Errorf("openrouter request failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return "", nil, fmt.Errorf("openrouter status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 512*1024)

	var roundText strings.Builder
	pendingCalls := make(map[int]*pendingToolCall)
	roundLoggedTTFT := false

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, ":") {
			continue
		}
		if !strings.HasPrefix(line, "data:") {
			continue
		}

		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "[DONE]" {
			break
		}

		var chunk sseChunk
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			continue
		}
		if chunk.Error != nil && chunk.Error.Message != "" {
			return "", nil, fmt.Errorf("openrouter stream error: %s", chunk.Error.Message)
		}
		if len(chunk.Choices) == 0 {
			continue
		}
		delta := chunk.Choices[0].Delta

		if delta.Content != "" {
			if !roundLoggedTTFT {
				roundLoggedTTFT = true
				log.Printf("[openrouter] model=%s round=%d ttft=%dms", c.model, round, time.Since(t0).Milliseconds())
			}
			*receivedAnyText = true
			roundText.WriteString(delta.Content)
			if err := onToken(delta.Content); err != nil {
				return "", nil, err
			}
		}

		for _, tcDelta := range delta.ToolCalls {
			entry, ok := pendingCalls[tcDelta.Index]
			if !ok {
				entry = &pendingToolCall{}
				pendingCalls[tcDelta.Index] = entry
			}
			if tcDelta.ID != "" {
				entry.id = tcDelta.ID
			}
			if tcDelta.Function.Name != "" {
				entry.name += tcDelta.Function.Name
			}
			if tcDelta.Function.Arguments != "" {
				entry.args.WriteString(tcDelta.Function.Arguments)
			}
		}
	}

	if err := scanner.Err(); err != nil {
		return "", nil, err
	}

	if len(pendingCalls) == 0 {
		return roundText.String(), nil, nil
	}

	indices := make([]int, 0, len(pendingCalls))
	for idx := range pendingCalls {
		indices = append(indices, idx)
	}
	sort.Ints(indices)

	calls := make([]openAIToolCall, 0, len(indices))
	for i, idx := range indices {
		entry := pendingCalls[idx]
		if strings.TrimSpace(entry.name) == "" {
			continue
		}
		callID := entry.id
		if callID == "" {
			callID = fmt.Sprintf("call_%d_%d", round, i)
		}
		args := strings.TrimSpace(entry.args.String())
		if args == "" {
			args = "{}"
		}
		calls = append(calls, openAIToolCall{
			ID:   callID,
			Type: "function",
			Function: openAIToolCallFunction{
				Name:      strings.TrimSpace(entry.name),
				Arguments: args,
			},
		})
	}

	return roundText.String(), calls, nil
}
