package application

import (
	"context"
	"testing"

	"agi-sera/backend/internal/turngate/domain"
)

type stubJudge struct {
	judgment domain.TurnJudgment
	err      error
	called   bool
}

func (s *stubJudge) JudgeTurn(_ context.Context, _ domain.TurnContext) (domain.TurnJudgment, error) {
	s.called = true
	return s.judgment, s.err
}

func TestEvaluateTurnVetoesEchoAndHallucinationsWithoutCallingJudge(t *testing.T) {
	judge := &stubJudge{}
	uc := NewEvaluateTurnUseCase(judge)

	echoRes := uc.Execute(context.Background(), domain.TurnContext{
		Transcript:                "hola como estas hoy",
		AssistantIsSpeaking:       true,
		AssistantCurrentUtterance: "Hola, ¿cómo estás hoy? Me da gusto saludarte.",
	})
	if echoRes.Action != domain.ActionIgnore || judge.called {
		t.Fatalf("expected echo veto without calling judge, got action=%s called=%v", echoRes.Action, judge.called)
	}

	hallucRes := uc.Execute(context.Background(), domain.TurnContext{
		Transcript: "Gracias por ver.",
	})
	if hallucRes.Action != domain.ActionIgnore || judge.called {
		t.Fatalf("expected hallucination veto without calling judge, got action=%s called=%v", hallucRes.Action, judge.called)
	}
}

func TestEvaluateTurnRoutesNoulsCleanlyForBargeInAndIncompleteThought(t *testing.T) {
	ucWeak := NewEvaluateTurnUseCase(&stubJudge{
		judgment: domain.TurnJudgment{
			IsCoherentSpeech:      0.64,
			IsDirectedToAssistant: 0.16,
			IsCompleteTurn:        0.80,
			Source:                "jev",
		},
	})
	resBackchannel := ucWeak.Execute(context.Background(), domain.TurnContext{
		Transcript:          "ajá, sí claro",
		AssistantIsSpeaking: true,
	})
	if resBackchannel.Action != domain.ActionIgnore {
		t.Fatalf("expected backchannel to be ignored, got %s", resBackchannel.Action)
	}

	ucStrong := NewEvaluateTurnUseCase(&stubJudge{
		judgment: domain.TurnJudgment{
			IsCoherentSpeech:      0.98,
			IsDirectedToAssistant: 0.88,
			IsCompleteTurn:        0.95,
			Source:                "jev",
		},
	})
	resBargeIn := ucStrong.Execute(context.Background(), domain.TurnContext{
		Transcript:          "espera Sera mejor cuentame un chiste corto",
		AssistantIsSpeaking: true,
	})
	if resBargeIn.Action != domain.ActionInterruptAndRespond {
		t.Fatalf("expected strong barge-in to interrupt, got %s", resBargeIn.Action)
	}

	ucIncomplete := NewEvaluateTurnUseCase(&stubJudge{
		judgment: domain.TurnJudgment{
			IsCoherentSpeech:      0.94,
			IsDirectedToAssistant: 0.85,
			IsCompleteTurn:        0.12,
			Source:                "jev",
		},
	})
	resWait := ucIncomplete.Execute(context.Background(), domain.TurnContext{
		Transcript:          "Oye Sera, estaba pensando en que deberiamos",
		AssistantIsSpeaking: false,
	})
	if resWait.Action != domain.ActionWaitMore {
		t.Fatalf("expected incomplete thought to wait_more, got %s", resWait.Action)
	}

	ucWakeWord := NewEvaluateTurnUseCase(&stubJudge{
		judgment: domain.TurnJudgment{
			IsCoherentSpeech:      0.86,
			IsDirectedToAssistant: 0.35,
			IsCompleteTurn:        0.90,
			Source:                "jev",
		},
	})
	resWake := ucWakeWord.Execute(context.Background(), domain.TurnContext{
		Transcript:          "Sera dime cómo funcionas",
		AssistantIsSpeaking: false,
	})
	if resWake.Action != domain.ActionRespond {
		t.Fatalf("expected explicit Sera wake-word to respond, got %s (%s)", resWake.Action, resWake.Reason)
	}

	ucIdleCasual := NewEvaluateTurnUseCase(&stubJudge{
		judgment: domain.TurnJudgment{
			IsCoherentSpeech:      0.85,
			IsDirectedToAssistant: 0.42,
			IsCompleteTurn:        0.92,
			Source:                "jev",
		},
	})
	resIdleCasual := ucIdleCasual.Execute(context.Background(), domain.TurnContext{
		Transcript:          "A ver ponte tanques",
		AssistantIsSpeaking: false,
	})
	if resIdleCasual.Action != domain.ActionRespond {
		t.Fatalf("expected coherent idle command with moderate directedness to respond, got %s (%s)", resIdleCasual.Action, resIdleCasual.Reason)
	}
}
