package llm

import (
	"strings"
	"testing"

	"agi-sera/backend/internal/conversation/domain"
)

func TestOpenRouterClient_BuildMessagesInjectsRealFewShotsAndLazyTech(t *testing.T) {
	client := NewOpenRouterClient("test-key", "openai/gpt-6-luna")
	prompt, err := domain.NewPrompt("Recítame un poema cortito")
	if err != nil {
		t.Fatalf("NewPrompt failed: %v", err)
	}

	// 1. Casual turn (includeTechPrompt=false): real user/assistant few-shots present, ZERO tech jargon
	casualMsgs := client.buildMessages(
		prompt,
		[]domain.HistoryMessage{{Role: domain.RoleUser, Text: "Hola"}, {Role: domain.RoleAssistant, Text: "Qué tal."}},
		domain.VisualAwareness{},
		domain.SessionMoodSnapshot{DominantTone: "tranquila y con confianza"},
		domain.LiveGameState{},
		false,
		false,
		false,
		"",
	)

	fewShotUserCount := 0
	fewShotAssistantCount := 0
	sawEndBoundary := false
	for _, m := range casualMsgs {
		if m.Role == "system" && m.Content == fewShotEndBoundaryNotice {
			sawEndBoundary = true
		}
		if !sawEndBoundary {
			if m.Role == "user" {
				fewShotUserCount++
			}
			if m.Role == "assistant" {
				fewShotAssistantCount++
			}
		}
		if strings.Contains(strings.ToLower(m.Content), "yoloe") || strings.Contains(strings.ToLower(m.Content), "three.js") {
			t.Errorf("casual turn unexpectedly included tech stack block: %s", m.Content)
		}
	}
	if !sawEndBoundary || fewShotUserCount < 8 || fewShotUserCount != fewShotAssistantCount {
		t.Fatalf("expected >=8 balanced few-shot user/assistant turns before boundary, got users=%d assistants=%d boundary=%v",
			fewShotUserCount, fewShotAssistantCount, sawEndBoundary)
	}

	// 2. Technical question (includeTechPrompt=true): lazy tech block IS injected
	techPrompt, _ := domain.NewPrompt("Cómo funcionas por dentro")
	techMsgs := client.buildMessages(
		techPrompt,
		nil,
		domain.VisualAwareness{},
		domain.SessionMoodSnapshot{DominantTone: "tranquila y con confianza"},
		domain.LiveGameState{},
		true,
		false,
		false,
		"",
	)
	foundTech := false
	for _, m := range techMsgs {
		if m.Role == "system" && strings.Contains(strings.ToLower(m.Content), "three.js") && strings.Contains(strings.ToLower(m.Content), "yoloe") {
			foundTech = true
			break
		}
	}
	if !foundTech {
		t.Fatalf("expected lazy TechKnowledgePrompt when includeTechPrompt=true")
	}
}
