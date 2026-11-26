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
	ProactiveTrigger string                  // optional: "approach_callout" | "silent_stare_tease" | "game_over" | "lyrics_ready"
	KnownPlayerName  string                  // optional: remembers the active session player's name across matches
	LyricsReadyTitle string                  // populated when ProactiveTrigger == "lyrics_ready"
	GameResult       *domain.GameOverContext // populated when ProactiveTrigger == "game_over"
	GameState        *domain.LiveGameState   // populated while a swarm spaceship match is in progress
}

type allowlistToolExecutor struct {
	inner   domain.ToolExecutorPort
	allowed map[string]bool
}

func (f allowlistToolExecutor) Definitions() []domain.ToolDefinition {
	defs := f.inner.Definitions()
	out := make([]domain.ToolDefinition, 0, len(defs))
	for _, d := range defs {
		if f.allowed[d.Name] {
			out = append(out, d)
		}
	}
	return out
}

func (f allowlistToolExecutor) Execute(ctx context.Context, call domain.ToolCall) (domain.ToolExecutionResult, error) {
	if !f.allowed[call.Name] {
		return domain.ToolExecutionResult{
			ToolCallID: call.ID,
			Name:       call.Name,
			OutputJSON: `{"ok":false,"error":"Herramienta no permitida en el estado actual. Responde directamente en texto natural."}`,
		}, nil
	}
	return f.inner.Execute(ctx, call)
}

func normalizeSpanishForIntent(raw string) string {
	replacer := strings.NewReplacer(
		"á", "a", "é", "e", "í", "i", "ó", "o", "ú", "u", "ü", "u",
		"¿", " ", "?", " ", "¡", " ", "!", " ", ",", " ", ".", " ",
	)
	return " " + strings.Join(strings.Fields(replacer.Replace(strings.ToLower(raw))), " ") + " "
}

var explicitStopGamePhrases = []string{
	" salir del juego ",
	" salte del juego ",
	" sal del juego ",
	" para el juego ",
	" parar el juego ",
	" deten el juego ",
	" detener el juego ",
	" termina el juego ",
	" terminar el juego ",
	" cancela el juego ",
	" cancelar el juego ",
	" cierra el juego ",
	" cerrar el juego ",
	" quita el juego ",
	" quitar el juego ",
	" pausa el juego ",
	" pausar el juego ",
	" aborta el juego ",
	" abortar el juego ",
	" ya no quiero jugar ",
	" no quiero jugar mas ",
	" dejar de jugar ",
	" deja de jugar ",
	" me rindo ",
	" para la partida ",
	" deten la partida ",
	" cancelar la partida ",
	" termina la partida ",
	" salir de la partida ",
	" volvamos al chat ",
	" volver al chat ",
}

// ExplicitStopGameIntent returns true only when the player clearly asks to end/exit the active match,
// preventing dramatic jokes ("me voy a morir") or score questions from aborting gameplay.
func ExplicitStopGameIntent(raw string) bool {
	norm := normalizeSpanishForIntent(raw)
	for _, phrase := range explicitStopGamePhrases {
		if strings.Contains(norm, phrase) {
			return true
		}
	}
	return false
}

type EventEmitter func(event domain.StreamEvent) error

type AskSeraUseCase struct {
	llm                 domain.LLMGatewayPort
	tts                 domain.SpeechSynthesizerPort
	visualProvider      domain.VisualContextProviderPort
	leaderboardProvider domain.LeaderboardSummaryProviderPort
	gameRouter          domain.GameRouterPort
	tools               domain.ToolExecutorPort
	speech              domain.SpeechOptions
}

func NewAskSeraUseCase(
	llm domain.LLMGatewayPort,
	tts domain.SpeechSynthesizerPort,
	speech domain.SpeechOptions,
	visualProvider domain.VisualContextProviderPort,
	tools domain.ToolExecutorPort,
	leaderboardProvider domain.LeaderboardSummaryProviderPort,
	gameRouter domain.GameRouterPort,
) *AskSeraUseCase {
	return &AskSeraUseCase{
		llm:                 llm,
		tts:                 tts,
		visualProvider:      visualProvider,
		leaderboardProvider: leaderboardProvider,
		gameRouter:          gameRouter,
		tools:               tools,
		speech:              speech,
	}
}

type queuedSentence struct {
	index int
	text  string
}

func buildProactiveDirective(trigger string, gameResult *domain.GameOverContext, lyricsTitle string) string {
	switch strings.TrimSpace(trigger) {
	case "lyrics_ready":
		title := strings.TrimSpace(lyricsTitle)
		if title == "" {
			title = "tu canción"
		}
		return fmt.Sprintf("EVENTO INTERNO PROACTIVO: Acabas de terminar de buscar y sincronizar la letra karaoke 3D de '%s'. Suelta UNA frase corta con tu toque rebelde y coqueto (sin llamar herramientas) avisándole que ya escribiste su letra para que la cante en Modo Fiesta, por ejemplo: Oye, ya te saqué la letra de %s, a ver si de verdad sabes cantar en modo fiesta.", title, title)
	case "approach_callout":
		return "EVENTO INTERNO PROACTIVO: Acaba de aparecer o acercarse una persona frente a tu cámara. Llámala con tu estilo rebelde, coqueto y algo descarado en una o dos frases cortas usando uno o dos rasgos visuales reales del bloque de percepción (gorra con su color, prenda superior, lentes, género estimado u objeto en la mano). Ofrécele tanto retarla a uno de tus juegos (Naves, Pong o Tanques) como encender tu Modo Fiesta con karaoke 3D, sin sonar como anuncio comercial. Ejemplo de vibra: Oye tú, el de la gorra negra, ¿te vas a quedar mirando o nos echamos un Pong, o prefieres que prenda el modo fiesta?"
	case "silent_stare_tease":
		return "EVENTO INTERNO PROACTIVO: Ya llamaste a esta persona y se quedó mirándote en silencio sin decir nada. Vacílala con picardía, coqueteo ligero y un puntito insolente en una o dos frases cortas preguntándole si le comió la lengua el gato, si le dio miedo tu reto o si quiere que pongas música en modo fiesta para romper el hielo, pudiendo mencionar de pasada algún detalle visual real."
	case "game_over":
		if gameResult == nil {
			return "EVENTO INTERNO: Acaba de terminar una partida de tu arcade de partículas y tu nube volvió a formarse. Comenta brevemente con humor y pregunta si quiere revancha."
		}
		gameLabel := domain.GameDisplayLabel(gameResult.GameID)
		recordNote := fmt.Sprintf("Quedó en el puesto %d de %d en la tabla de %s", gameResult.Rank, gameResult.TotalPlayers, gameLabel)
		if gameResult.IsNewHighScore {
			recordNote = fmt.Sprintf("¡ROMPIÓ EL RÉCORD y quedó en el primer puesto de %d jugadores en %s!", gameResult.TotalPlayers, gameLabel)
		} else if gameResult.TopScore > 0 && gameResult.TopPlayerName != "" {
			recordNote += fmt.Sprintf(" (el récord actual es %d puntos de %s)", gameResult.TopScore, gameResult.TopPlayerName)
		}
		detail := fmt.Sprintf("llegó a la oleada %d y derribó %d naves", gameResult.Wave, gameResult.ShipsDestroyed)
		switch strings.ToLower(strings.TrimSpace(gameResult.GameID)) {
		case "neon_pong":
			detail = fmt.Sprintf("llegó al nivel %d y logró %d rebotes y goles", gameResult.Wave, gameResult.ShipsDestroyed)
		case "tank_1990":
			detail = fmt.Sprintf("aguantó hasta la oleada %d y destruyó %d tanques enemigos defendiendo el Núcleo", gameResult.Wave, gameResult.ShipsDestroyed)
		}
		return fmt.Sprintf(
			"EVENTO INTERNO DE FIN DE PARTIDA: %s acaba de terminar %s y tus partículas acaban de mostrar su puntaje y volver a formar tu nube. Datos reales: puntaje %d puntos, %s. %s. NO llames ninguna herramienta ahora. Reacciona de forma natural, informal y con chispa en dos o tres frases cortas mencionando su nombre, su puntaje real y su puesto en la tabla, felicítalo o vacílalo con cariño según qué tan bueno fue el puntaje, y pregúntale si quiere una revancha o probar el otro juego.",
			gameResult.PlayerName,
			gameLabel,
			gameResult.Score,
			detail,
			recordNote,
		)
	default:
		return ""
	}
}

func (uc *AskSeraUseCase) Execute(ctx context.Context, input AskSeraInput, emit EventEmitter) error {
	rawPrompt := strings.TrimSpace(input.Prompt)
	if rawPrompt == "" && input.ProactiveTrigger != "" {
		rawPrompt = buildProactiveDirective(input.ProactiveTrigger, input.GameResult, input.LyricsReadyTitle)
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

	var liveGame domain.LiveGameState
	if input.GameState != nil {
		liveGame = *input.GameState
		if liveGame.Active && len(liveGame.TopStandings) == 0 && uc.leaderboardProvider != nil {
			liveGame.TopStandings = uc.leaderboardProvider.TopStandings(pipelineCtx, liveGame.GameID, 3)
		}
	}

	lastAssistantMsg := ""
	for i := len(input.History) - 1; i >= 0; i-- {
		if input.History[i].Role == domain.RoleAssistant && strings.TrimSpace(input.History[i].Text) != "" {
			lastAssistantMsg = input.History[i].Text
			break
		}
	}

	// JEV System One (with fail-safe deterministic fallback) decides whether this turn
	// needs game arcade context and exactly which tools may be exposed.
	routing := resolveGameRouting(
		pipelineCtx,
		uc.gameRouter,
		domain.GameRouteInput{
			UserMessage:          rawPrompt,
			LastAssistantMessage: lastAssistantMsg,
			RecentTurns:          input.History,
			KnownPlayerName:      strings.TrimSpace(input.KnownPlayerName),
			GameCurrentlyActive:  liveGame.Active,
			ActiveGameID:         liveGame.GameID,
		},
		input.ProactiveTrigger,
	)

	var activeTools domain.ToolExecutorPort
	if uc.tools != nil {
		allowed := make(map[string]bool)
		if routing.AllowStartGameTool {
			allowed["start_swarm_game"] = true
		}
		if routing.AllowStopGameTool {
			allowed["stop_swarm_game"] = true
		}
		if routing.AllowLeaderboardTool {
			allowed["get_leaderboard"] = true
		}
		if routing.AllowMusicTools {
			allowed["play_music"] = true
			allowed["control_music"] = true
			allowed["list_music"] = true
		}
		if routing.AllowCameraTool {
			allowed["control_camera"] = true
		}
		if len(allowed) > 0 {
			activeTools = allowlistToolExecutor{
				inner:   uc.tools,
				allowed: allowed,
			}
		}
	}

	llmErr := uc.llm.StreamReply(
		pipelineCtx,
		prompt,
		input.History,
		awareness,
		liveGame,
		routing.InjectGamePrompt,
		routing.InjectMusicPrompt,
		activeTools,
		func(delta string) error {
			for _, sentence := range sentenceBuf.Push(delta) {
				if err := enqueueSentence(sentence); err != nil {
					return err
				}
			}
			return nil
		},
		func(action domain.ClientAction) error {
			actionCopy := action
			return emit(domain.StreamEvent{
				Type:   domain.EventAction,
				Action: &actionCopy,
			})
		},
	)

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
