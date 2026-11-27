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
	if afterPong.DominantTone != "picada y competitiva" {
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
		DominantTone:    "picada y competitiva",
		Memories:        []string{"Luis rompió el récord en Pong"},
		UserEmotion:     &EmotionalCue{Label: "alegre y con energía alta", State: "alegre", Confidence: 0.88, Source: "multimodal"},
	}
	block := snap.FormatPromptBlock()
	for _, forbidden := range []string{"0.62", "0.70", "88%", "45%"} {
		if strings.Contains(block, forbidden) {
			t.Errorf("prompt block leaked raw telemetry %q:\n%s", forbidden, block)
		}
	}
	if !strings.Contains(block, "picada y competitiva") || !strings.Contains(block, "alegre y con energía alta") {
		t.Errorf("prompt block missing qualitative mood/emotion cues:\n%s", block)
	}
}
