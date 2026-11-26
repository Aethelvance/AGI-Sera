package application

import (
	"context"
	"testing"

	"agi-sera/backend/internal/conversation/domain"
)

type fakeLLM struct {
	tokens []string
}

func (f fakeLLM) StreamReply(
	_ context.Context,
	_ domain.Prompt,
	_ []domain.HistoryMessage,
	_ domain.VisualAwareness,
	onToken func(delta string) error,
) error {
	for _, tok := range f.tokens {
		if err := onToken(tok); err != nil {
			return err
		}
	}
	return nil
}

type fakeTTS struct{}

func (fakeTTS) Synthesize(_ context.Context, text string, opts domain.SpeechOptions) (domain.SynthesizeResult, error) {
	return domain.SynthesizeResult{
		Wav:     []byte("WAV:" + text),
		SynthMs: 120,
		VoiceID: opts.Voice,
	}, nil
}

func (fakeTTS) SynthesizeStream(
	_ context.Context,
	text string,
	opts domain.SpeechOptions,
	onChunk func(chunk domain.AudioChunk) error,
) error {
	if err := onChunk(domain.AudioChunk{Wav: []byte("C0:" + text), SynthMs: 110, VoiceID: opts.Voice, IsFinal: false}); err != nil {
		return err
	}
	return onChunk(domain.AudioChunk{Wav: []byte("C1:" + text), SynthMs: 220, VoiceID: opts.Voice, IsFinal: true})
}

func (fakeTTS) HealthCheck(_ context.Context) error { return nil }

func TestAskSeraUseCaseEmitsOrderedStreamingChunks(t *testing.T) {
	uc := NewAskSeraUseCase(
		fakeLLM{tokens: []string{"Hola ", "mundo. ", "¿Todo ", "bien?"}},
		fakeTTS{},
		domain.SpeechOptions{Voice: "hutao_p6", Lang: "es", Speed: 1.0},
		nil,
	)

	var events []domain.StreamEvent
	err := uc.Execute(context.Background(), AskSeraInput{Prompt: "Hola"}, func(ev domain.StreamEvent) error {
		events = append(events, ev)
		return nil
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if events[0].Type != domain.EventThinking {
		t.Errorf("first event = %s, want thinking", events[0].Type)
	}
	last := events[len(events)-1]
	if last.Type != domain.EventDone {
		t.Errorf("last event = %s, want done", last.Type)
	}
	if last.FullText != "Hola mundo. ¿Todo bien?" {
		t.Errorf("fullText = %q, want %q", last.FullText, "Hola mundo. ¿Todo bien?")
	}

	var audios []domain.StreamEvent
	for _, ev := range events {
		if ev.Type == domain.EventAudio {
			audios = append(audios, ev)
		}
	}
	if len(audios) != 4 {
		t.Fatalf("expected 4 streamed audio chunks (2 per sentence), got %d", len(audios))
	}
	if !audios[0].IsSentenceStart || audios[0].IsSentenceEnd {
		t.Errorf("chunk 0 flags wrong: %+v", audios[0])
	}
	if audios[1].IsSentenceStart || !audios[1].IsSentenceEnd {
		t.Errorf("chunk 1 flags wrong: %+v", audios[1])
	}
	if audios[2].Index != 1 || !audios[2].IsSentenceStart {
		t.Errorf("chunk 2 should start sentence 1: %+v", audios[2])
	}
}
