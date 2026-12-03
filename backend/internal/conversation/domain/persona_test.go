package domain

import (
	"regexp"
	"strings"
	"testing"
)

func TestDefaultPersonaProfile_CompactAndFreeOfTechOrLegacyLeaks(t *testing.T) {
	p := DefaultPersonaProfile()

	core := p.CoreSystemPrompt()
	tech := p.TechKnowledgePrompt()
	games := p.GamesSystemPrompt()
	music := p.MusicSystemPrompt()

	coreRunes := len([]rune(core))
	if coreRunes < 400 || coreRunes > 1900 {
		t.Fatalf("expected compact CoreSystemPrompt (400..1900 runes), got %d runes", coreRunes)
	}
	if len(tech) < 200 || len(games) < 200 || len(music) < 200 {
		t.Fatalf("expected non-empty tech, games, and music prompts")
	}

	// Core prompt must stay free of technical stack jargon (belongs strictly in lazy TechKnowledgePrompt)
	coreLower := strings.ToLower(core)
	for _, techTerm := range []string{"three.js", "yoloe", "segformer", "mediapipe", "web audio", "faster-whisper", "qwen3-tts", "hexagonal"} {
		if strings.Contains(coreLower, techTerm) {
			t.Errorf("CoreSystemPrompt leaked technical term %q (must stay in lazy TechKnowledgePrompt)", techTerm)
		}
	}

	// TechKnowledgePrompt must retain real stack facts for when the user asks
	techLower := strings.ToLower(tech)
	for _, expectedTech := range []string{"luis verástegui", "aethelvance", "three.js", "yoloe", "qwen3-tts"} {
		if !strings.Contains(techLower, expectedTech) {
			t.Errorf("TechKnowledgePrompt missing expected tech anchor %q", expectedTech)
		}
	}

	// Zero remnants of the old theatrical persona mold across ALL prompts
	all := strings.ToLower(core + "\n" + tech + "\n" + games + "\n" + music)
	bannedLegacy := []string{
		"coqueta",
		"coqueto",
		"rebelde",
		"picante",
		"descarada",
		"insolente",
		"picadísima",
		"remate con actitud",
		"esculpidos al cien por ciento",
		"portadas 3d volumétricas",
	}
	for _, word := range bannedLegacy {
		if strings.Contains(all, word) {
			t.Errorf("persona prompts still contain legacy/promo term %q", word)
		}
	}
}

func TestNeedsTechKnowledgePredicate(t *testing.T) {
	shouldTrigger := []string{
		"¿Quién te creó?",
		"A ver, cuéntame, ¿quién te ha hecho? Sera",
		"Oye Sera, cómo funcionas por dentro",
		"Qué modelo de voz usas y qué tecnologías tienes",
		"A ver, este, cuéntame las tecnologías que usa Sera.",
		"O sea, ¿qué tecnológías usas tú, Sera?",
		"¿Por qué tienes una voz humana?",
		"Háblame de Aethelvance",
		"Cómo me ves con la cámara",
		"A ver, qué sabes hacer",
	}
	for _, q := range shouldTrigger {
		if !NeedsTechKnowledge(q) {
			t.Errorf("expected NeedsTechKnowledge(%q) = true", q)
		}
	}

	shouldStayOff := []string{
		"Hola Sera, qué tal",
		"Recítame un poema cortito",
		"Pon algo de música tranquila",
		"Juguemos Pong contra ti",
		"A veces me complico demasiado con ideas simples",
		"Te quedó bien chévere esta voz nueva",
		"Me gusta tu voz",
	}
	for _, q := range shouldStayOff {
		if NeedsTechKnowledge(q) {
			t.Errorf("expected NeedsTechKnowledge(%q) = false", q)
		}
	}
}

func TestDefaultPersonaProfile_FewShotDialogueQualityAndVariance(t *testing.T) {
	p := DefaultPersonaProfile()
	ex := p.FewShotDialogue()
	if len(ex) < 8 {
		t.Fatalf("expected at least 8 few-shot dialogue exemplars, got %d", len(ex))
	}

	laughRe := regexp.MustCompile(`(?i)\b(?:ja|je|ji){2,}[a-z]*\b|\b(?:jsjs+|xd+)\b`)
	minWords := 999
	maxWords := 0

	for i, turn := range ex {
		if strings.TrimSpace(turn.User) == "" || strings.TrimSpace(turn.Assistant) == "" {
			t.Fatalf("exemplar %d has empty user or assistant text", i)
		}
		if strings.ContainsAny(turn.Assistant, ";:*`") {
			t.Errorf("exemplar %d assistant uses forbidden essay/markdown punctuation: %q", i, turn.Assistant)
		}
		if laughRe.MatchString(turn.Assistant) {
			t.Errorf("exemplar %d assistant contains written laugh: %q", i, turn.Assistant)
		}
		wc := len(strings.Fields(turn.Assistant))
		if wc < minWords {
			minWords = wc
		}
		if wc > maxWords {
			maxWords = wc
		}
	}

	// Ensure real structural variance (short dry replies mixed with fuller replies)
	if minWords > 10 || maxWords < 15 {
		t.Fatalf("expected structural length variance (min <= 10, max >= 15), got min=%d max=%d", minWords, maxWords)
	}

	// Defensive copy check
	ex[0].Assistant = "mutated"
	if p.FewShotDialogue()[0].Assistant == "mutated" {
		t.Fatalf("FewShotDialogue must return a defensive copy")
	}
}

func TestDefaultPersonaProfile_DistinctiveMarkersDefensiveCopy(t *testing.T) {
	p := DefaultPersonaProfile()
	m1 := p.DistinctiveMarkers()
	if len(m1) < 10 {
		t.Fatalf("expected at least 10 distinctive markers, got %d", len(m1))
	}

	seenKeys := make(map[string]bool, len(m1))
	for _, m := range m1 {
		if m.Key == "" || m.Display == "" || len(m.Patterns) == 0 {
			t.Fatalf("invalid marker rule: %+v", m)
		}
		if m.CooldownTurn < 4 {
			t.Fatalf("marker %q cooldown too low: %d", m.Key, m.CooldownTurn)
		}
		if seenKeys[m.Key] {
			t.Fatalf("duplicate marker key %q", m.Key)
		}
		seenKeys[m.Key] = true
	}

	if seenKeys["eh_eh"] || seenKeys["este_o_sea"] {
		t.Fatalf("hesitation fillers must stay free of cooldowns (unrestricted natural variety)")
	}

	m1[0].Key = "mutated"
	m1[0].Patterns[0] = "mutated"
	m2 := p.DistinctiveMarkers()
	if m2[0].Key == "mutated" || m2[0].Patterns[0] == "mutated" {
		t.Fatalf("DistinctiveMarkers must return a defensive copy")
	}
}
