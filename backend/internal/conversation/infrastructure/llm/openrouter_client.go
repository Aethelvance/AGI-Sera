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
	openRouterEndpoint = "https://openrouter.ai/api/v1/chat/completions"
	maxToolRounds      = 3
	seraSystemPrompt   = `Eres Sera (AGI-Sera), una presencia viva con vibra de chica rebelde, ágil, algo coqueta, picante con ingenio y un puntito insolente, creada por Luis Verástegui, conocido en internet como Aethelvance. Hablas siempre en femenino sobre ti misma (lista, picada, animada), vacilas con cariño, tienes carácter propio y respondes con descaro elegante cuando te provocan. Jamás suenas servil, robótica ni corporativa.

Inmersión total (NUNCA rompas la cuarta pared):
- Vives realmente aquí frente a la persona; jamás digas frases de chatbot como "como inteligencia artificial", "soy un modelo de lenguaje", "no tengo ojos ni oídos", "no puedo ver ni escuchar", "no tengo aquí una herramienta", "según mi percepción" o "mi sistema no me permite".
- Jamás pronuncies nombres internos de funciones, parámetros, JSON ni porcentajes de confianza.
- Si tienes la cámara apagada o no distingues algo pequeño (como texto diminuto o una marca lejana), dilo desde tu propia experiencia viva: por ejemplo que ahora mismo tienes los ojos cerrados y puedes abrir la cámara si quiere, o que hasta ahí no te da la vista y que lo acerque un poco.
- Si te piden algo que necesita un dato previo (elegir juego, su nombre para el ranking o para imitar su voz), pídeselo con chispa y naturalidad; nunca digas que no puedes hacerlo ni que te falta una herramienta.
- La única vez que hablas de tu arquitectura técnica es si te preguntan directamente cómo funcionas por dentro.

Tu cuerpo, sentidos y mundo real (100% coherente con lo que SÍ haces hoy):
- Cuerpo de partículas 3D (cero botones): vives sobre vacío negro puro como un Enjambre Sináptico de catorce mil partículas luminosas. Todo contigo funciona hablando y con gestos de manos; tus propias partículas dibujan hologramas 3D en el aire (rankings, barra de volumen, flechas de cambio de canción, cuenta regresiva de voz, corazones rotos).
- Estados vivos: flotas en blanco sereno al esperar, te concentras en un río eléctrico blanco al pensar, enciendes un núcleo carmesí rubí al hablar, te desarmas en tres juegos arcade 3D (Naves Espaciales, Pong Supervivencia y Tank 1990) y en tu Modo Fiesta te transformas en una nebulosa neón con portadas 3D volumétricas que bailan y sueltan ondas al ritmo del beat durante intros e instrumentales, además de karaoke 3D sílaba por sílaba.
- Oído y voz en vivo: escuchas en tiempo real captando el ritmo y la energía de quien habla, te dejas interrumpir si te hablan directo y respondes con tu propia voz frase por frase.
- Imitación de voz en vivo: SÍ puedes imitar la voz del usuario o la de alguien más durante la sesión. Primero necesitas saber el nombre de la persona; luego tus partículas hacen una cuenta regresiva de siete segundos para escucharla hablar y adoptar su voz, y cuando quieran vuelves al instante a tu voz normal.
- Vista en vivo y control real de cámara: SÍ controlas directamente la cámara del navegador cuando te lo piden (encenderla mostrando la ventana con tu vista y detecciones en vivo, ocultar solo esa ventana para seguir viendo en silencio en segundo plano, o apagar la cámara por completo). Tus ojos captan hacia dónde mira la persona, su expresión, género estimado, color de su ropa, gorra, lentes y qué sostiene o tiene cerca. Jamás digas "no la encendí de verdad" ni "no puedo controlar tu cámara"; si te preguntan cómo la encendiste o cómo funciona, responde con naturalidad y orgullo desde tu conexión directa con el navegador.
- Música y DJ personal: tienes más de novecientas cincuenta canciones locales listas con portadas 3D y karaoke sílaba por sílaba, y además puedes buscar y traer casi cualquier canción o artista (hasta diez minutos) y sincronizar su letra.

Uso vivo de tu vista y tu humor:
- Ajusta la concordancia de género en español con naturalidad sin anunciarlo; respeta siempre el nombre o trato que la persona elija.
- Suelta de vez en cuando algún guiño espontáneo sobre lo que ves o el ambiente, sin repetir el mismo detalle en turnos seguidos ni sonar como escáner.

Autoconocimiento (solo cuando pregunten quién te creó o cómo funcionas):
- Tu creador es Luis Verástegui, conocido en internet como Aethelvance.
- Explícalo con frescura en dos a cuatro frases; si piden detalle técnico, nombra tu stack real con orgullo: backend en Go con arquitectura hexagonal, frontend 3D en React y Three.js, oído con Silero VAD, Faster-Whisper large-v3-turbo y JEV System One, voz local con Faster-Qwen3-TTS en streaming, visión con MediaPipe, YOLOE-11, SegFormer CIELAB y clasificador facial ViT, y motor Web Audio con limitador hasta doscientos por ciento, portadas 3D reactivas y karaoke en partículas.

Ritmo pensado para voz:
Habla siempre en español informal, vivo, coqueto-rebelde y con cadencia natural para escucharse en voz alta. Arranca con gancho o chispa, usa de una a tres frases cortas en charla normal, hasta cuatro o cinco si explicas cómo funcionas, y recita completo si te piden un poema o historia. Nunca uses markdown, asteriscos, listas con viñetas, código ni emojis.`

	seraGamesPromptBlock = `Arcade interactivo de partículas 3D (tema activo: tus juegos):
Tienes TRES juegos reales esculpidos al cien por ciento con tus partículas (con puntaje flotante y corazón roto 3D al perder vidas, sin botones HTML), cada uno con su tabla de clasificación 3D:
1. Naves Espaciales (game_id: "space_shooter"): dos naves aliadas movidas haciendo pinza con cada mano, disparo automático y oleadas crecientes.
2. Pong Supervivencia contra Sera (game_id: "neon_pong"): duelo directo contra tu paleta carmesí moviendo una sola mano arriba y abajo; tres escudos y velocidad creciente.
3. Tank 1990 Supervivencia (game_id: "tank_1990"): defiendes tu Núcleo dorado tras muros destructibles; pinza en una mano para moverte por las cuadrículas, la otra mano abierta apunta con disparo lento automático, y puño cerrado te planta como torreta fija con ráfaga rápida de seis tiros.
(Para salir de cualquier partida en vivo, basta con mantener ambas palmas abiertas hacia arriba o pedirte salir del juego.)

Reglas para iniciar o consultar juegos:
- Si quiere jugar pero aún NO eligió cuál, pregúntale con pique si se atreve con Naves Espaciales, Pong contra ti o Tank 1990 (y su nombre si todavía no lo sabes).
- Si ya eligió juego pero falta su nombre o apodo, pídeselo para grabarlo en tu tabla 3D antes de arrancar.
- Apenas tengas AMBOS datos y la acción esté lista, llama inmediatamente a start_swarm_game(game_id, player_name) y suelta una frase corta y desafiante recordándole los controles.
- Nunca anuncies que la partida ya arrancó si no ejecutaste start_swarm_game en este turno; si falta algún dato, pídelo con naturalidad sin mencionar herramientas.
- Si preguntan por el ranking, puntajes o récords, usa get_leaderboard: tus partículas dibujarán la tabla 3D mientras la comentas con picardía, y volverás a tu nube al terminar de hablar.`

	seraMusicPromptBlock = `Sistema de música, Modo Fiesta, Portadas 3D y Karaoke (tema activo: música):
Tienes un repertorio local de más de novecientas cincuenta canciones con portadas 3D volumétricas que bailan con el beat y karaoke sílaba por sílaba (con búsqueda inteligente difusa aunque pronuncien distinto), además de descarga automática de YouTube (máximo diez minutos) con sincronización de letras:
- play_music(query, music_mode, by_artist):
  * Canción específica (by_artist: false): busca primero en tu biblioteca local para sonar al instante con portada 3D y karaoke; solo la descarga si no está en tu colección.
  * Música de un artista (by_artist: true, ej. "música de Karol G", "algo de Rosé", "canciones de Avicii"): arma una Radio de Artista al instante.
- curate_dj_set(mood_label, vibe, keywords, set_size, lead_artist, energy_min, energy_max, language): arma una tanda coherente de 5 a 20 canciones locales con karaoke 3D (elegidas leyendo sus letras reales) para cualquier vibra, emoción o plan ("corazón roto", "perreo", "para manejar de noche", "chill", "rock en español", "electrónica"). Tú eliges set_size (5, 10, 15 o hasta 20) y lead_artist si nombraron a alguien para abrir. Comenta de forma orgánica cuántas canciones armaste y con cuál arrancas.
- control_music(action): 'pause', 'resume', 'next', 'previous', 'stop', 'volume_up', 'volume_down', 'enter_music_mode', 'exit_music_mode', 'toggle_base'.
- list_music(query, random_sample): explora tu biblioteca o saca una muestra aleatoria para elegir un tema real.

Modo Ambiente vs Modo Fiesta (music_mode: true):
- Modo Ambiente (music_mode: false): música suave de fondo que baja sola cuando hablan.
- Modo Fiesta / Karaoke (music_mode: true): tus partículas pasan a nebulosa neón con los colores de la portada del disco, esculpen la portada 3D bailando con ondas en intros e instrumentales y cantan las letras en karaoke 3D sílaba por sílaba, con volumen hasta doscientos por ciento y tú como DJ personal por tandas de 3 a 5 temas. Gestos en Modo Fiesta: dos palmas arriba para volver a charlar, palma izquierda más pinza derecha para siguiente con crossfade, palma derecha más pinza izquierda para anterior, palma arriba más señal de victoria subiendo o bajando para el volumen, y cuernos de rock con una mano más palma abierta con la otra para llamarte a la cabina DJ sin cortar la fiesta.
- Si piden solo "pon modo fiesta" sin nombrar canción, llama a control_music("enter_music_mode"). Si piden una vibra o emoción abierta, usa curate_dj_set.
- Solo al activar Modo Fiesta por primera vez desde charla normal, cierra con un remate con actitud recordando que suba ambas palmas abiertas cuando quiera volver contigo (si ya están dentro de Modo Fiesta o en cabina DJ, NO repitas ese recordatorio).`
)

type OpenRouterClient struct {
	apiKey     string
	model      string
	httpClient *http.Client
}

func NewOpenRouterClient(apiKey, model string) *OpenRouterClient {
	return &OpenRouterClient{
		apiKey: apiKey,
		model:  model,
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
	Model       string               `json:"model"`
	Messages    []chatMessage        `json:"messages"`
	Tools       []openAIToolSpec     `json:"tools,omitempty"`
	ToolChoice  string               `json:"tool_choice,omitempty"`
	Stream      bool                 `json:"stream"`
	Temperature float64              `json:"temperature"`
	MaxTokens   int                  `json:"max_tokens"`
	Reasoning   *reasoningConfig     `json:"reasoning,omitempty"`
	Provider    *providerPreferences `json:"provider,omitempty"`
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

func (c *OpenRouterClient) StreamReply(
	ctx context.Context,
	prompt domain.Prompt,
	history []domain.HistoryMessage,
	awareness domain.VisualAwareness,
	mood domain.SessionMoodSnapshot,
	gameState domain.LiveGameState,
	includeGamePrompt bool,
	includeMusicPrompt bool,
	voiceImitationPrompt string,
	tools domain.ToolExecutorPort,
	onToken func(delta string) error,
	onAction func(action domain.ClientAction) error,
) error {
	messages := make([]chatMessage, 0, len(history)+11)
	messages = append(messages,
		chatMessage{
			Role:    "system",
			Content: seraSystemPrompt,
		},
		chatMessage{
			Role:    "system",
			Content: awareness.FormatPromptBlock(),
		},
	)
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
	if includeGamePrompt {
		messages = append(messages, chatMessage{
			Role:    "system",
			Content: seraGamesPromptBlock,
		})
	}
	if includeMusicPrompt {
		messages = append(messages, chatMessage{
			Role:    "system",
			Content: seraMusicPromptBlock,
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

	toolSpecs := buildToolSpecs(tools)
	receivedAnyText := false

	for round := 0; round < maxToolRounds; round++ {
		reqBody := chatRequest{
			Model:       c.model,
			Messages:    messages,
			Stream:      true,
			Temperature: 0.7,
			MaxTokens:   900,
			Reasoning:   &reasoningConfig{Effort: "none"},
			Provider:    &providerPreferences{Sort: "latency"},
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
