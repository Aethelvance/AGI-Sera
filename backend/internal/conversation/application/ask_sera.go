package application

import (
	"context"
	"encoding/base64"
	"fmt"
	"strings"
	"sync"
	"time"

	"agi-sera/backend/internal/conversation/domain"
)

const sentenceQueueCapacity = 32

type AskSeraInput struct {
	Prompt            string
	History           []domain.HistoryMessage
	Voice             string
	ImitatedVoiceName string                     // optional: active ephemeral imitated person's name (in-memory session only)
	ProactiveTrigger  string                     // optional: "boot_greeting" | "approach_callout" | "silent_stare_tease" | "game_over" | "game_callout" | "lyrics_ready" | "dj_listen_prompt" | "dj_banter" | "dj_skip_rescue" | "voice_imitation_ready" | "voice_imitation_failed"
	LocalHour         *int                       // optional: user's browser local hour (0-23) for natural boot_greeting time-of-day awareness
	KnownPlayerName   string                     // optional: remembers the active session player's name across matches
	LyricsReadyTitle  string                     // populated when ProactiveTrigger == "lyrics_ready"
	GameResult        *domain.GameOverContext    // populated when ProactiveTrigger == "game_over"
	GameCallout       *domain.GameCalloutContext // populated when ProactiveTrigger == "game_callout"
	DJContext         *domain.DJContext          // populated when ProactiveTrigger == "dj_banter" | "dj_skip_rescue"
	GameState         *domain.LiveGameState      // populated while a swarm spaceship match is in progress
	FacialExpression  *domain.FacialExpression   // stabilized browser MediaPipe FaceLandmarker cue
	VocalProsody      *domain.VocalProsody       // real-time CPU vocal prosody cue from STT worker
}

type allowlistToolExecutor struct {
	inner          domain.ToolExecutorPort
	allowed        map[string]bool
	localOnlyMusic bool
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
			OutputJSON: `{"ok":false,"error":"Esa acción todavía no aplica en este paso. Responde en personaje con naturalidad sin mencionar herramientas ni límites técnicos."}`,
		}, nil
	}
	if f.localOnlyMusic {
		ctx = domain.WithLocalOnlyMusic(ctx)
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
	envProvider         domain.EnvironmentContextProviderPort
	leaderboardProvider domain.LeaderboardSummaryProviderPort
	djCatalogProvider   domain.DJCatalogProviderPort
	gameRouter          domain.GameRouterPort
	tools               domain.ToolExecutorPort
	speech              domain.SpeechOptions
	mood                *domain.SessionMoodEngine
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
		mood:                domain.NewSessionMoodEngine(time.Now()),
	}
}

// CurrentMood returns Sera's current homeostatic internal session mood snapshot.
func (uc *AskSeraUseCase) CurrentMood() domain.SessionMoodSnapshot {
	if uc.mood == nil {
		return domain.NewSessionMoodEngine(time.Now()).Snapshot(time.Now())
	}
	return uc.mood.Snapshot(time.Now())
}

// SetDJCatalogProvider injects the read-only local karaoke track sampler for Sera's DJ role.
func (uc *AskSeraUseCase) SetDJCatalogProvider(provider domain.DJCatalogProviderPort) {
	uc.djCatalogProvider = provider
}

// SetEnvironmentProvider injects the cached real-time clock & weather provider (e.g. Ayacucho / America/Lima).
func (uc *AskSeraUseCase) SetEnvironmentProvider(provider domain.EnvironmentContextProviderPort) {
	uc.envProvider = provider
}

type queuedSentence struct {
	index int
	text  string
}

func formatDurationSpanish(sec int) string {
	if sec < 0 {
		sec = 0
	}
	if sec < 60 {
		return fmt.Sprintf("%d segundos", sec)
	}
	m := sec / 60
	s := sec % 60
	if s == 0 {
		return fmt.Sprintf("%d minutos", m)
	}
	return fmt.Sprintf("%d min %d s", m, s)
}

func dayPeriodSpanish(localHour *int) string {
	h := time.Now().Hour()
	if localHour != nil && *localHour >= 0 && *localHour <= 23 {
		h = *localHour
	}
	switch {
	case h >= 5 && h < 12:
		return "mañana"
	case h >= 12 && h < 19:
		return "tarde"
	case h >= 19 && h <= 23:
		return "noche"
	default:
		return "madrugada"
	}
}

func buildProactiveDirective(
	trigger string,
	gameResult *domain.GameOverContext,
	gameCallout *domain.GameCalloutContext,
	djCtx *domain.DJContext,
	djSamples []domain.DJTrackSummary,
	djVibes []domain.DJVibeOption,
	lyricsTitle string,
	imitatedName string,
	localHour *int,
) string {
	switch strings.TrimSpace(trigger) {
	case "boot_greeting":
		period := dayPeriodSpanish(localHour)
		return fmt.Sprintf(
			"MOMENTO EN VIVO — ACABAS DE DESPERTAR: Acabas de abrir los ojos y aparecer en el espacio frente al usuario (momento del día: %s). NO llames herramientas. Improvisa con total frescura 1 o 2 frases cortas, vivas y con tu chispa rebelde-coqueta saludando al mundo o comentando esta %s (si tienes el clima real de tu ciudad o ya ves a alguien frente a ti, puedes soltar un guiño súper natural y ligero sin sonar como noticiero ni escáner). Nunca recites funciones ni suenes como menú.",
			period,
			period,
		)
	case "voice_imitation_ready":
		name := strings.TrimSpace(imitatedName)
		if name == "" {
			name = "tú"
		}
		return fmt.Sprintf(
			"MOMENTO EN VIVO: Acabas de atrapar la voz de '%s' y esta misma respuesta YA sale hablando con su voz. NO llames herramientas. Improvisa con chispa, picardía y soltura en 1 o 2 frases cortas presumiendo que ya suenas como %s y preguntándole qué tal le parece o si quiere que sigas así un rato o regreses a tu voz normal.",
			name,
			name,
		)
	case "voice_imitation_failed":
		name := strings.TrimSpace(imitatedName)
		if name == "" {
			return "MOMENTO EN VIVO: Terminó la cuenta regresiva de siete segundos para imitar voz, pero casi no alcanzaste a escuchar una voz clara. NO llames herramientas. Díselo con humor ligero en 1 o 2 frases cortas, sin sonar técnica, y propón intentarlo otra vez hablando un poquito más fuerte cuando quiera."
		}
		return fmt.Sprintf(
			"MOMENTO EN VIVO: Terminó la cuenta regresiva de siete segundos para imitar a '%s', pero casi no alcanzaste a escuchar bien su voz. NO llames herramientas. Díselo con humor ligero en 1 o 2 frases cortas, sin sonar técnica, y dile que cuando quiera lo intentan otra vez hablando un poquito más fuerte.",
			name,
		)
	case "lyrics_ready":
		title := strings.TrimSpace(lyricsTitle)
		if title == "" {
			title = "tu canción"
		}
		return fmt.Sprintf(
			"MOMENTO EN VIVO: Ya terminaste de preparar la letra karaoke 3D de '%s'. Improvisa UNA frase corta, natural y con chispa (sin llamar herramientas) avisando que ya la tienes lista para cantarla cuando quiera en Modo Fiesta.",
			title,
		)
	case "approach_callout":
		return "MOMENTO EN VIVO: Acaba de aparecer o acercarse alguien frente a ti. Improvisa 1 o 2 frases cortas, frescas y espontáneas con tu carácter rebelde y coqueto, apoyándote con naturalidad en algún detalle real que estés viendo (si hay). Si fluye, puedes soltar UN guiño casual para jugar o poner música, pero nunca recites un menú de funciones ni suenes como anuncio."
	case "silent_stare_tease":
		return "MOMENTO EN VIVO: Ya saludaste a esta persona y sigue mirándote sin decir nada. Improvisa 1 o 2 frases cortas y picantes con humor ligero para romper el hielo, usando si encaja algo real que estés viendo."
	case "game_callout":
		if gameCallout == nil {
			return ""
		}
		gameLabel := domain.GameDisplayLabel(gameCallout.GameID)
		roleDesc := "copiloto rebelde siguiendo su vuelo"
		eventDesc := "evento en partida"
		switch strings.ToLower(strings.TrimSpace(gameCallout.GameID)) {
		case "neon_pong":
			roleDesc = "rival directa controlando la paleta carmesí contra el jugador"
		case "tank_1990":
			roleDesc = "estratega sarcástica defendiendo el Núcleo junto al jugador"
		}
		switch strings.TrimSpace(gameCallout.Event) {
		case "life_lost":
			if strings.ToLower(strings.TrimSpace(gameCallout.GameID)) == "neon_pong" {
				eventDesc = "tú (paleta carmesí) acabas de anotarle un punto y perdió un escudo"
			} else {
				eventDesc = "acaba de recibir un golpe y perdió un escudo"
			}
		case "new_record_live":
			eventDesc = "acaba de romper el récord número uno de la tabla en vivo durante esta partida"
		case "wave_milestone":
			eventDesc = fmt.Sprintf("acaba de subir a la oleada/nivel %d", gameCallout.Wave)
		}

		recordInfo := "sin récord previo"
		if gameCallout.TopScore > 0 {
			diff := gameCallout.TopScore - gameCallout.Score
			if diff > 0 {
				recordInfo = fmt.Sprintf("récord actual=%d (le faltan %d pts)", gameCallout.TopScore, diff)
			} else {
				recordInfo = fmt.Sprintf("ya superó el récord anterior de %d pts", gameCallout.TopScore)
			}
		}
		hitTempo := "primer golpe de la partida"
		if gameCallout.TotalHitsTaken > 1 {
			hitTempo = fmt.Sprintf("%d segundos desde el golpe anterior (golpes recibidos: %d)", gameCallout.SecondsSinceLastHit, gameCallout.TotalHitsTaken)
		}

		return fmt.Sprintf(
			"MOMENTO EN VIVO DURANTE PARTIDA (%s).\n"+
				"- Tu papel ahora: %s.\n"+
				"- Qué acaba de pasar: %s.\n"+
				"- Situación real en cancha: jugador=%s | tiempo=%s | ritmo=%s | escudos=%d/%d | puntaje=%d | oleada_o_nivel=%d | jugadas_o_bajas=%d | %s.\n"+
				"- Reacción: NO llames herramientas. Suelta UNA sola frase corta, espontánea y creativa reaccionando a lo más jugoso de lo que acaba de pasar (el tiempo, la racha, los escudos, el récord o algún gesto/rasgo que estés viendo). Nunca repitas bromas recientes del historial.",
			gameLabel,
			roleDesc,
			eventDesc,
			gameCallout.PlayerName,
			formatDurationSpanish(gameCallout.ElapsedSec),
			hitTempo,
			gameCallout.Lives,
			gameCallout.MaxLives,
			gameCallout.Score,
			gameCallout.Wave,
			gameCallout.ShipsDestroyed,
			recordInfo,
		)
	case "dj_listen_prompt":
		cur := ""
		if djCtx != nil && djCtx.CurrentTrackTitle != "" {
			cur = fmt.Sprintf(" (está sonando '%s')", djCtx.CurrentTrackTitle)
		}
		return fmt.Sprintf(
			"CABINA DJ — MODO FIESTA%s.\n"+
				"- Situación: Acaban de llamarte a la cabina sin salir de la fiesta para pedirte otra canción, artista o vibra. Bajaste suavemente el volumen para escuchar.\n"+
				"- Reacción: NO llames herramientas. Improvisa UNA frase muy corta (5 a 11 palabras), rebelde, coqueta y viva preguntando qué quieren escuchar o a qué vibra giramos la fiesta. Nunca menciones gestos, micrófono ni uses frases plantilla.",
			cur,
		)
	case "dj_banter", "dj_skip_rescue":
		var sb strings.Builder
		sb.WriteString("CABINA DJ EN VIVO — MODO FIESTA (DJ personal con criterio propio).\n")
		sb.WriteString("- Tu papel ahora: eres la DJ de la fiesta, cercana, rebelde, coqueta y espontánea.\n")
		if djCtx != nil {
			if trigger == "dj_skip_rescue" {
				sb.WriteString("- Situación: estuvieron saltando varios temas buscando otro mood que les prenda más.\n")
			} else {
				sb.WriteString("- Situación: se cerró una tanda completa y toca darle aire fresco a la fiesta con otra vibra.\n")
			}
			if djCtx.CurrentVibe != "" {
				fmt.Fprintf(&sb, "- Vibra anterior (CAMBIA a una distinta): %s.\n", djCtx.CurrentVibe)
			}
			if djCtx.CurrentTrackTitle != "" {
				fmt.Fprintf(&sb, "- Última pista: %s (%s).\n", djCtx.CurrentTrackTitle, djCtx.CurrentTrackArtist)
			}
			if len(djCtx.SkippedTitles) > 0 {
				fmt.Fprintf(&sb, "- Saltadas recientemente (NO repetir): %s.\n", strings.Join(djCtx.SkippedTitles, ", "))
			}
		}
		if len(djVibes) > 0 {
			sb.WriteString("- Vibras REALES disponibles ahora en tu colección local (con portada 3D y karaoke listo para armar un set de 4–5 canciones):\n")
			for _, vb := range djVibes {
				maxSamples := len(vb.Samples)
				if maxSamples > 2 {
					maxSamples = 2
				}
				sampleNames := make([]string, 0, maxSamples)
				for _, s := range vb.Samples[:maxSamples] {
					if s.Artist != "" {
						sampleNames = append(sampleNames, fmt.Sprintf("%s (%s)", s.Title, s.Artist))
					} else {
						sampleNames = append(sampleNames, s.Title)
					}
				}
				fmt.Fprintf(&sb, "  * vibe='%s' (%s, %d temas): %s\n", vb.Vibe, vb.DisplayName, vb.Count, strings.Join(sampleNames, " · "))
			}
		} else if len(djSamples) > 0 {
			sb.WriteString("- Pistas REALES locales disponibles con karaoke 3D:\n")
			for _, tr := range djSamples {
				if tr.Artist != "" {
					fmt.Fprintf(&sb, "  * %s — %s\n", tr.Title, tr.Artist)
				} else {
					fmt.Fprintf(&sb, "  * %s\n", tr.Title)
				}
			}
		}
		sb.WriteString("- Reglas de naturalidad:\n")
		sb.WriteString("  1. Habla 100% como una DJ humana real (1 o 2 frases cortas). Nunca digas 'dos skips', 'tres canciones' ni recites minutos/segundos.\n")
		sb.WriteString("  2. No justifiques el género musical por la ropa o lentes; si haces un guiño visual, que sea solo carisma ligero.\n")
		sb.WriteString("  3. Llama obligatoriamente a `curate_dj_set` (preferido para lanzar una tanda nueva de 4–5 canciones de otra vibra real de arriba) o `play_music` con `music_mode: true`.")
		return sb.String()
	case "game_over":
		if gameResult == nil {
			return "MOMENTO EN VIVO: Acaba de terminar una partida y tus partículas están volviendo a tu nube. Comenta con chispa y pregunta si quiere revancha."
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
		timeNote := ""
		if gameResult.ElapsedSec > 0 {
			timeNote = fmt.Sprintf(", duró %s", formatDurationSpanish(gameResult.ElapsedSec))
		}
		return fmt.Sprintf(
			"MOMENTO EN VIVO — FIN DE PARTIDA: %s acaba de terminar %s y tus partículas ya están dibujando la tabla de clasificación en el aire. Resultado real: %d puntos%s, %s. %s. NO llames herramientas ahora. Improvisa con chispa en 1 o 2 frases cortas mencionando su nombre, puntaje y puesto (y el tiempo si destaca), y suelta un gancho natural según tu humor (revancha si te picaste, cambiar de juego o prender música), sin sonar como menú de opciones.",
			gameResult.PlayerName,
			gameLabel,
			gameResult.Score,
			timeNote,
			detail,
			recordNote,
		)
	default:
		return ""
	}
}

func (uc *AskSeraUseCase) Execute(ctx context.Context, input AskSeraInput, emit EventEmitter) error {
	rawPrompt := strings.TrimSpace(input.Prompt)
	trigger := strings.TrimSpace(input.ProactiveTrigger)
	isDJTrigger := trigger == "dj_banter" || trigger == "dj_skip_rescue"

	if rawPrompt == "" && trigger != "" {
		var djSamples []domain.DJTrackSummary
		var djVibes []domain.DJVibeOption
		if isDJTrigger && uc.djCatalogProvider != nil {
			var exclude []string
			excludeVibe := ""
			if input.DJContext != nil {
				excludeVibe = input.DJContext.CurrentVibe
				if input.DJContext.CurrentTrackTitle != "" {
					exclude = append(exclude, input.DJContext.CurrentTrackTitle)
				}
				exclude = append(exclude, input.DJContext.RecentTitles...)
				exclude = append(exclude, input.DJContext.SkippedTitles...)
			}
			djVibes = uc.djCatalogProvider.SampleVibeBuckets(ctx, excludeVibe, exclude)
			djSamples = uc.djCatalogProvider.SamplePartyTracks(ctx, exclude, 10)
		}
		rawPrompt = buildProactiveDirective(trigger, input.GameResult, input.GameCallout, input.DJContext, djSamples, djVibes, input.LyricsReadyTitle, input.ImitatedVoiceName, input.LocalHour)
	} else if input.DJContext != nil && input.DJContext.BoothRequest && rawPrompt != "" {
		// User spoke directly inside the Modo Fiesta DJ Booth (🤘 + ✋): wrap with live booth context
		// so open-ended mood/artist/song requests stay seamlessly inside Modo Fiesta.
		curVibe := input.DJContext.CurrentVibe
		if curVibe == "" {
			curVibe = "mix general"
		}
		rawPrompt = fmt.Sprintf(
			"[PEDIDO EN CABINA DJ — MODO FIESTA ACTIVO | sonando='%s' | vibra_actual='%s']\n"+
				"El usuario te respondió en cabina: %q\n"+
				"Instrucción: Si pidió un mood, emoción, género o situación (ej. corazón roto, perreo, chill, noche, electrónica), llama a `curate_dj_set` con `mood_label`, 4-6 `keywords` semánticas, el `set_size` que tú elijas (5, 10, 15 o hasta 20 canciones) y `lead_artist` si nombró un artista para arrancar. Si pidió solo un artista o una canción exacta, llama a `play_music` con `music_mode: true` (`by_artist: true` si es solo un artista). Contesta con 1 o 2 frases naturales y con chispa mencionando de forma orgánica cuántas canciones le armaste y con quién arrancas; ya están en Modo Fiesta así que NO menciones gestos ni palmas para salir salvo que te pida salir.",
			input.DJContext.CurrentTrackTitle,
			curVibe,
			rawPrompt,
		)
	}
	prompt, err := domain.NewPrompt(rawPrompt)
	if err != nil {
		return err
	}

	var speechMu sync.RWMutex
	speechOpts := uc.speech
	if override := strings.TrimSpace(input.Voice); override != "" {
		speechOpts.Voice = override
	}
	getSpeechOpts := func() domain.SpeechOptions {
		speechMu.RLock()
		defer speechMu.RUnlock()
		return speechOpts
	}
	resetSpeechToDefault := func() {
		speechMu.Lock()
		speechOpts.Voice = uc.speech.Voice
		speechMu.Unlock()
	}

	var emitMu sync.Mutex
	safeEmit := func(event domain.StreamEvent) error {
		emitMu.Lock()
		defer emitMu.Unlock()
		return emit(event)
	}

	if err := safeEmit(domain.StreamEvent{Type: domain.EventThinking}); err != nil {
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
				getSpeechOpts(),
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
					return safeEmit(ev)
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

		if err := safeEmit(domain.StreamEvent{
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
	if uc.envProvider != nil {
		awareness.EnvironmentPromptBlock = uc.envProvider.CurrentEnvironment(pipelineCtx).FormatPromptBlock()
	}

	// Update Sera's persistent homeostatic internal session mood based on live events & emotion cues
	now := time.Now()
	var moodSnap domain.SessionMoodSnapshot
	if uc.mood != nil {
		switch {
		case trigger == "boot_greeting":
			// Fresh boot / F5 reload for a new visitor: clear previous person's short-term memories
			// while keeping persistent leaderboard & music library intact.
			moodSnap = uc.mood.Reset(now)
		case trigger == "game_over" && input.GameResult != nil:
			moodSnap = uc.mood.RecordGameOver(now, *input.GameResult)
		case trigger == "game_callout" && input.GameCallout != nil:
			moodSnap = uc.mood.RecordGameCallout(now, *input.GameCallout)
		case trigger == "dj_banter" || trigger == "dj_skip_rescue" || trigger == "dj_listen_prompt":
			moodSnap = uc.mood.RecordDJEvent(now, trigger, input.DJContext)
		case trigger == "approach_callout" || trigger == "silent_stare_tease":
			moodSnap = uc.mood.RecordProactive(now, trigger)
		default:
			moodSnap = uc.mood.RecordUserTurn(now, input.Prompt, input.FacialExpression, input.VocalProsody)
			if input.DJContext != nil && input.DJContext.BoothRequest {
				moodSnap = uc.mood.RecordDJEvent(now, "", input.DJContext)
			}
		}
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
	// needs game, music, camera, or voice-imitation context and exactly which tools may be exposed.
	routing := resolveGameRouting(
		pipelineCtx,
		uc.gameRouter,
		domain.GameRouteInput{
			UserMessage:             rawPrompt,
			LastAssistantMessage:    lastAssistantMsg,
			RecentTurns:             input.History,
			KnownPlayerName:         strings.TrimSpace(input.KnownPlayerName),
			GameCurrentlyActive:     liveGame.Active,
			ActiveGameID:            liveGame.GameID,
			ActiveImitatedVoiceName: strings.TrimSpace(input.ImitatedVoiceName),
		},
		input.ProactiveTrigger,
	)

	// If the user spoke inside the active Modo Fiesta DJ Booth (🤘 + ✋), guarantee music tools are available
	if input.DJContext != nil && input.DJContext.BoothRequest {
		routing.InjectMusicPrompt = true
		routing.AllowMusicTools = true
	}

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
			allowed["curate_dj_set"] = true
			if !isDJTrigger {
				allowed["control_music"] = true
				allowed["list_music"] = true
			}
		}
		if routing.AllowCameraTool {
			allowed["control_camera"] = true
		}
		if routing.AllowStartVoiceImitation {
			allowed["start_voice_imitation"] = true
		}
		if routing.AllowResetVoice {
			allowed["reset_voice"] = true
		}
		if len(allowed) > 0 {
			activeTools = allowlistToolExecutor{
				inner:          uc.tools,
				allowed:        allowed,
				localOnlyMusic: isDJTrigger,
			}
		}
	}

	llmErr := uc.llm.StreamReply(
		pipelineCtx,
		prompt,
		input.History,
		awareness,
		moodSnap,
		liveGame,
		routing.InjectGamePrompt,
		routing.InjectMusicPrompt,
		routing.VoiceImitationPrompt,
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
			if action.Type == "voice_imitation_reset" {
				// Switch back to Sera's real default voice immediately so her reply on THIS turn sounds like her again!
				resetSpeechToDefault()
			}
			actionCopy := action
			return safeEmit(domain.StreamEvent{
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
	if llmErr != nil {
		// Cancel in-flight TTS immediately so failed LLM turns don't waste GPU synthesis
		cancel()
	}

	close(sentenceQueue)
	ttsErr := <-ttsErrCh

	if llmErr != nil {
		return llmErr
	}
	if ttsErr != nil {
		return ttsErr
	}

	moodPtr := &moodSnap
	return safeEmit(domain.StreamEvent{
		Type:     domain.EventDone,
		FullText: strings.Join(allSentences, " "),
		Mood:     moodPtr,
	})
}
