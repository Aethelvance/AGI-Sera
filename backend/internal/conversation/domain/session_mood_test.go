package domain

import (
	"strings"
	"testing"
	"time"
)

func TestSessionMoodEngineSpikesPiqueAndDecaysHomeostatically(t *testing.T) {
	t0 := time.Date(2026, 11, 26, 14, 0, 0, 0, time.UTC)
	eng := NewSessionMoodEngine(t0)

	initial := eng.Snapshot(t0)
	if initial.DifficultyBoost != 0 {
		t.Fatalf("expected 0 initial difficulty boost, got %.2f", initial.DifficultyBoost)
	}

	// Player survives 65s and breaks record in Neon Pong -> Sera gets fired up!
	afterPong := eng.RecordGameOver(t0.Add(65*time.Second), GameOverContext{
		GameID:         "neon_pong",
		PlayerName:     "Luis",
		Score:          4200,
		Wave:           4,
		ShipsDestroyed: 14,
		ElapsedSec:     65,
		IsNewHighScore: true,
	})
	if afterPong.Pique < 0.60 {
		t.Fatalf("expected high pique after losing Pong record, got %.2f", afterPong.Pique)
	}
	if afterPong.DifficultyBoost < 0.45 {
		t.Fatalf("expected reactive difficulty boost >= 0.45, got %.2f", afterPong.DifficultyBoost)
	}
	if afterPong.DominantTone != "competitiva y burlona tranquila" {
		t.Fatalf("unexpected dominant tone: %q", afterPong.DominantTone)
	}
	if len(afterPong.Memories) == 0 || !strings.Contains(afterPong.Memories[0], "Pong") {
		t.Fatalf("expected Pong milestone memory, got %v", afterPong.Memories)
	}

	// After 15 minutes of idle time, pique decays back toward baseline and boredom rises smoothly
	later := eng.Snapshot(t0.Add(16 * time.Minute))
	if later.Pique >= afterPong.Pique-0.20 {
		t.Fatalf("expected pique to decay homeostatically over 15m, stayed at %.2f", later.Pique)
	}
	if later.Aburrimiento <= initial.Aburrimiento+0.20 {
		t.Fatalf("expected boredom to climb during 15m idle, got %.2f", later.Aburrimiento)
	}
}

func TestFuseEmotionalCueConservativeGuardrails(t *testing.T) {
	// Contradicting smile + flat low voice must be suppressed (zero false positives)
	contradiction := FuseEmotionalCue(
		&FacialExpression{State: "alegre", Confidence: 0.72, SustainedS: 1.5, Calibrated: true},
		&VocalProsody{Energy: "baja", Tone: "plano", Confidence: 0.75},
	)
	if contradiction != nil {
		t.Fatalf("expected contradictory emotion cue to be suppressed, got %+v", contradiction)
	}

	// Normal screen concentration must never trigger an emotional cue
	concentrating := FuseEmotionalCue(
		&FacialExpression{State: "concentrado", Confidence: 0.90, SustainedS: 5.0, Calibrated: true},
		nil,
	)
	if concentrating != nil {
		t.Fatalf("expected neutral concentration to stay silent, got %+v", concentrating)
	}

	// Agreeing joyful face + energetic voice -> high-confidence multimodal cue
	joyful := FuseEmotionalCue(
		&FacialExpression{State: "alegre", Confidence: 0.76, SustainedS: 1.6, Calibrated: true},
		&VocalProsody{Energy: "alta", Pace: "rapido", Tone: "expresivo", Confidence: 0.78},
	)
	if joyful == nil || joyful.Source != "multimodal" || joyful.Confidence < 0.80 {
		t.Fatalf("expected high-confidence multimodal joyful cue, got %+v", joyful)
	}
}

func TestSessionMoodPromptBlockOmitsRawTelemetryNumbers(t *testing.T) {
	snap := SessionMoodSnapshot{
		Pique:           0.62,
		Humor:           0.70,
		Curiosidad:      0.55,
		Aburrimiento:    0.10,
		Cercania:        0.65,
		DifficultyBoost: 0.45,
		DominantTone:    "competitiva y burlona tranquila",
		Memories:        []string{"Luis rompió el récord en Pong"},
		RecentOpeners:   []string{"sí claro", "ojo esa"},
		CooldownMarkers: []string{"ojo", "chévere"},
		UserEmotion:     &EmotionalCue{Label: "alegre y con energía alta", State: "alegre", Confidence: 0.88, Source: "multimodal"},
	}
	block := snap.FormatPromptBlock()
	for _, forbidden := range []string{"0.62", "0.70", "88%", "45%"} {
		if strings.Contains(block, forbidden) {
			t.Errorf("prompt block leaked raw telemetry %q:\n%s", forbidden, block)
		}
	}
	for _, expected := range []string{
		"competitiva y burlona tranquila",
		"alegre y con energía alta",
		"No empieces igual que tus últimos turnos: sí claro | ojo esa.",
		"Expresiones en enfriamiento (no las repitas ahora): ojo, chévere.",
	} {
		if !strings.Contains(block, expected) {
			t.Errorf("prompt block missing expected cue %q:\n%s", expected, block)
		}
	}
}

func TestSessionMoodEngine_AntiRepetitionOpenersAndMarkerCooldowns(t *testing.T) {
	t0 := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	eng := NewSessionMoodEngine(t0)

	// Baseline tone must be calm and grounded (never theatrical)
	base := eng.Snapshot(t0)
	if base.DominantTone != "tranquila y con confianza" {
		t.Fatalf("expected baseline tone 'tranquila y con confianza', got %q", base.DominantTone)
	}

	// Turn 1: triggers "ojo" (cooldown 6) and must NOT falsely trigger "ala" inside "palabra"
	s1 := eng.RecordAssistantTurn(t0.Add(1*time.Second), "Ojo, esa palabra ni la inventaste tú.")
	if len(s1.RecentOpeners) != 1 || s1.RecentOpeners[0] != "ojo esa palabra" {
		t.Fatalf("unexpected openers after turn 1: %v", s1.RecentOpeners)
	}
	if len(s1.CooldownMarkers) != 1 || s1.CooldownMarkers[0] != "ojo" {
		t.Fatalf("expected only 'ojo' on cooldown (not 'ala' from 'palabra'), got %v", s1.CooldownMarkers)
	}

	// Turns 2..7: 6 neutral turns -> opener ring buffer caps at 6 and "ojo" expires on turn 7 (7 - 1 = 6 >= 6)
	neutralReplies := []string{
		"Bueno, igual suena bastante simple.",
		"Seguro te toma menos de diez minutos.",
		"Claro, tampoco es que sea imposible.",
		"Igual podemos probar otra cosa luego.",
		"Mejor vemos primero cómo queda esto.",
		"También depende de cuánto tiempo tengas.",
	}
	var last SessionMoodSnapshot
	for i, reply := range neutralReplies {
		last = eng.RecordAssistantTurn(t0.Add(time.Duration(i+2)*time.Second), reply)
	}
	if len(last.RecentOpeners) != maxRecentOpeners {
		t.Fatalf("expected opener ring buffer capped at %d, got %d (%v)", maxRecentOpeners, len(last.RecentOpeners), last.RecentOpeners)
	}
	for _, op := range last.RecentOpeners {
		if op == "ojo esa palabra" {
			t.Fatalf("expected oldest opener 'ojo esa palabra' to be evicted, still in %v", last.RecentOpeners)
		}
	}
	if len(last.CooldownMarkers) != 0 {
		t.Fatalf("expected 'ojo' cooldown to expire after 6 turns, still active: %v", last.CooldownMarkers)
	}

	// Reset must clear both openers and marker cooldowns cleanly
	eng.RecordAssistantTurn(t0.Add(20*time.Second), "Ala, qué chévere quedó eso.")
	resetSnap := eng.Reset(t0.Add(21 * time.Second))
	if len(resetSnap.RecentOpeners) != 0 || len(resetSnap.CooldownMarkers) != 0 {
		t.Fatalf("expected Reset() to clear anti-repetition state, got openers=%v markers=%v", resetSnap.RecentOpeners, resetSnap.CooldownMarkers)
	}
}
