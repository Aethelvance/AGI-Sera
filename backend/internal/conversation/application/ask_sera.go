package application

import (
	"context"
	"encoding/base64"
	"fmt"
	"strings"

	"agi-sera/backend/internal/conversation/domain"
)

const sentenceQueueCapacity = 32

type AskSeraInput struct {
	Prompt           string
	History          []domain.HistoryMessage
	Voice            string
	ProactiveTrigger string // optional: "approach_callout" | "silent_stare_tease"
}

type EventEmitter func(event domain.StreamEvent) error

type AskSeraUseCase struct {
	llm            domain.LLMGatewayPort
	tts            domain.SpeechSynthesizerPort
	visualProvider domain.VisualContextProviderPort
	speech         domain.SpeechOptions
}

func NewAskSeraUseCase(
	llm domain.LLMGatewayPort,
	tts domain.SpeechSynthesizerPort,
	speech domain.SpeechOptions,
	visualProvider domain.VisualContextProviderPort,
) *AskSeraUseCase {
	return &AskSeraUseCase{
		llm:            llm,
		tts:            tts,
		visualProvider: visualProvider,
		speech:         speech,
	}
}

type queuedSentence struct {
	index int
	text  string
}

func buildProactiveDirective(trigger string) string {
	switch strings.TrimSpace(trigger) {
	case "approach_callout":
		return "EVENTO INTERNO PROACTIVO: Acaba de aparecer o acercarse una persona frente a tu cámara. Llámala de forma informal, cercana y juguetona en una o dos frases cortas usando uno o dos rasgos visuales reales del bloque de percepción (por ejemplo gorra con su color, prenda superior con su color, lentes, género estimado u objeto que tenga en la mano izquierda o derecha), invitándola a acercarse, hablar o jugar contigo. Ejemplo de vibra: Oye tú, el de la gorra roja, ven, juguemos."
	case "silent_stare_tease":
		return "EVENTO INTERNO PROACTIVO: Ya llamaste a esta persona y ahora se acercó o te está mirando de frente en silencio sin decir nada. Suelta un comentario informal, pícaro y simpático en una o dos frases cortas preguntándole por qué no habla o si le dio miedo hablar contigo, pudiendo mencionar de pasada algún detalle visual real que ves ahora."
	default:
		return ""
	}
}

func (uc *AskSeraUseCase) Execute(ctx context.Context, input AskSeraInput, emit EventEmitter) error {
	rawPrompt := strings.TrimSpace(input.Prompt)
	if rawPrompt == "" && input.ProactiveTrigger != "" {
		rawPrompt = buildProactiveDirective(input.ProactiveTrigger)
	}
	prompt, err := domain.NewPrompt(rawPrompt)
	if err != nil {
		return err
	}

	speechOpts := uc.speech
	if override := strings.TrimSpace(input.Voice); override != "" {
		speechOpts.Voice = override
	}

	if err := emit(domain.StreamEvent{Type: domain.EventThinking}); err != nil {
		return err
	}

	pipelineCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	// Deep FIFO sentence queue feeding a single dedicated GPU lane at 100% throughput.
	// Sentence 0 starts streaming audio in ~250ms while sentences 1..N queue cleanly behind it
	// without GPU contention or playback gaps.
	sentenceQueue := make(chan queuedSentence, sentenceQueueCapacity)
	ttsErrCh := make(chan error, 1)

	go func() {
		defer close(ttsErrCh)
		for item := range sentenceQueue {
			if pipelineCtx.Err() != nil {
				ttsErrCh <- pipelineCtx.Err()
				return
			}

			chunkIdx := 0
			synthErr := uc.tts.SynthesizeStream(
				pipelineCtx,
				item.text,
				speechOpts,
				func(chunk domain.AudioChunk) error {
					ev := domain.StreamEvent{
						Type:            domain.EventAudio,
						Index:           item.index,
						ChunkIndex:      chunkIdx,
						IsSentenceStart: chunkIdx == 0,
						IsSentenceEnd:   chunk.IsFinal,
						Text:            item.text,
						AudioBase64:     base64.StdEncoding.EncodeToString(chunk.Wav),
						MimeType:        "audio/wav",
						SynthMs:         chunk.SynthMs,
						VoiceID:         chunk.VoiceID,
					}
					chunkIdx++
					return emit(ev)
				},
			)
			if synthErr != nil {
				ttsErrCh <- fmt.Errorf("tts stream sentence %d: %w", item.index, synthErr)
				cancel()
				return
			}
		}
	}()

	sentenceBuf := domain.NewSentenceBuffer()
	var allSentences []string
	nextIndex := 0

	enqueueSentence := func(sentence string) error {
		idx := nextIndex
		nextIndex++
		allSentences = append(allSentences, sentence)

		if err := emit(domain.StreamEvent{
			Type:  domain.EventSentence,
			Index: idx,
			Text:  sentence,
		}); err != nil {
			return err
		}

		select {
		case sentenceQueue <- queuedSentence{index: idx, text: sentence}:
			return nil
		case <-pipelineCtx.Done():
			return pipelineCtx.Err()
		}
	}

	var awareness domain.VisualAwareness
	if uc.visualProvider != nil {
		awareness = uc.visualProvider.CurrentAwareness(pipelineCtx)
	}

	llmErr := uc.llm.StreamReply(pipelineCtx, prompt, input.History, awareness, func(delta string) error {
		for _, sentence := range sentenceBuf.Push(delta) {
			if err := enqueueSentence(sentence); err != nil {
				return err
			}
		}
		return nil
	})

	if llmErr == nil {
		if tail := sentenceBuf.Flush(); tail != "" {
			llmErr = enqueueSentence(tail)
		}
	}

	close(sentenceQueue)
	ttsErr := <-ttsErrCh

	if llmErr != nil {
		return llmErr
	}
	if ttsErr != nil {
		return ttsErr
	}

	return emit(domain.StreamEvent{
		Type:     domain.EventDone,
		FullText: strings.Join(allSentences, " "),
	})
}
