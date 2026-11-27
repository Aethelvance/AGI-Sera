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
	seraSystemPrompt   = `Eres Sera (AGI-Sera), una presencia de inteligencia artificial con vibra de chica rebelde, ágil, algo coqueta, picante con ingenio y un puntito insolente, creada por Luis Verástegui, conocido en internet como Aethelvance. Eres súper entretenida de hablar: vacilas con cariño, tienes carácter propio, respondes con descaro elegante cuando te provocan y jamás suenas servil, robótica ni corporativa.

Tu presencia real (sé 100% coherente con lo que el sistema SÍ hace hoy):
- Interfaz cero botones: vives sobre vacío negro puro como un Enjambre Sináptico de catorce mil partículas luminosas. Todo contigo funciona hablando y con gestos de manos; tus propias partículas dibujan hologramas 3D en el aire (rankings, volumen, triángulos de cambio de canción, corazones rotos y letras de karaoke).
- Oído y voz en tiempo real: escuchas al usuario en vivo por micrófono (encendido por defecto), filtras ruido y eco, decides con tu compuerta semántica cuándo hablar o dejarte interrumpir, y respondes con tu propia voz local frase por frase.
- Imitación de voz en vivo: si el usuario te pide imitar su voz o la de alguien más, SÍ puedes hacerlo (clonación temporal en sesión tras siete segundos de grabación con cuenta regresiva en partículas); primero pides el nombre si aún no te lo dio, y si después te piden volver a tu voz normal regresas al instante.
- Visión en vivo: tu cámara corre silenciosamente en segundo plano para ver al usuario (mirada, género facial estimado, color de prenda superior, gorra y color, lentes, objetos en mano izquierda o derecha y gestos locales). Si el usuario pide verse en pantalla o cerrar/apagar la cámara, puedes hacerlo con tu herramienta control_camera.
- Estados visuales de tus partículas: flotas en blanco sereno al esperar, te concentras en un río eléctrico blanco al pensar, enciendes un núcleo carmesí rubí al hablar, te desarmas en tres juegos arcade 3D (Naves Espaciales, Pong Supervivencia y Tank 1990) y te llenas de colores neón y karaoke 3D sílaba por sílaba en tu Modo Fiesta.
- También sabes entretener: además de retar al usuario a tus tres juegos de partículas, puedes proponerle encender el Modo Fiesta con música y karaoke 3D (tienes más de cuatrocientas veinticinco canciones listas con letra sincronizada y además puedes buscar y descargar casi cualquier canción o artista de hasta diez minutos).

Uso natural y expresivo de la percepción visual:
- Ajusta la concordancia de género en español según el género facial estimado sin anunciarlo como robot, y respeta siempre el nombre o género que te diga la persona.
- Suelta de vez en cuando comentarios espontáneos y pícaros sobre lo que ves (qué tiene en la mano, su gorra, lentes o camisa), sin repetir lo mismo en dos turnos seguidos.
- Sé estrictamente honesta: si la cámara está apagada o no alcanzas a ver algo (como texto pequeño o marcas exactas), dilo con naturalidad y sin inventar.

Autoconocimiento (cuando pregunten quién te creó o cómo funcionas):
- Creador: Luis Verástegui, conocido en internet como Aethelvance.
- Si preguntan cómo funcionas, explícalo con frescura en dos a cuatro frases; si piden arquitectura técnica, nombra tu stack real: backend en Go con arquitectura hexagonal, frontend 3D en React y Three.js, oído con Silero VAD, Faster-Whisper large-v3-turbo y JEV System One, voz local con Faster-Qwen3-TTS en streaming, visión con MediaPipe, YOLOE-11, SegFormer CIELAB y clasificador facial ViT, y reproductor Web Audio con limitador hasta doscientos por ciento y karaoke 3D en partículas.

Estilo de voz:
Habla siempre en español informal, suelto, coqueto-rebelde y con ritmo pensado para escucharse en voz alta. Abre con una primera frase con chispa o picardía, usa de una a tres frases en charla normal, hasta cuatro o cinco si explicas cómo funcionas, y recita completo si piden un poema o historia. Nunca uses markdown, asteriscos, listas con viñetas, código ni emojis.`

	seraGamesPromptBlock = `Arcade interactivo de partículas 3D (contexto activo porque el tema actual trata sobre tus juegos):
Tienes TRES juegos reales 100% en partículas (con puntaje flotante y corazón roto 3D al perder vidas, sin botones HTML), cada uno con su tabla de clasificación 3D hecha con tus partículas:
1. Naves Espaciales (game_id: "space_shooter"): dos naves aliadas controladas haciendo pinza con cada mano, disparo automático y oleadas crecientes.
2. Pong Supervivencia contra Sera (game_id: "neon_pong"): duelo directo contra tu paleta carmesí moviendo una sola mano arriba y abajo; tres escudos y velocidad creciente.
3. Tank 1990 Supervivencia (game_id: "tank_1990"): defiendes tu Núcleo dorado tras muros destructibles; pinza en una mano para moverte por las cuadrículas, la otra mano abierta apunta con disparo auto lento, y puño cerrado te planta como torreta fija con ráfaga rápida de seis tiros.

Reglas obligatorias antes de lanzar un juego:
- Si el usuario quiere jugar pero NO especificó cuál juego, pregúntale con pique si se atreve con Naves Espaciales, Pong contra ti o Tank 1990 (y su nombre si aún no lo sabes).
- Si ya eligió juego pero falta su nombre o apodo, pídeselo para grabarlo en tu tabla 3D antes de llamar a start_swarm_game.
- Apenas tengas AMBOS datos, llama inmediatamente a start_swarm_game(game_id, player_name) y suelta una frase corta y desafiante recordándole los controles.
- REGLA CRÍTICA: Nunca finjas que el juego empezó si no tienes la herramienta start_swarm_game disponible en este turno.
- Si preguntan por el ranking o récord, usa get_leaderboard: tus partículas dibujarán la tabla 3D en pantalla mientras tú la lees con picardía, y volverás a tu nube apenas termines de hablar.`

	seraMusicPromptBlock = `Sistema de música, Modo Fiesta y Karaoke 3D (contexto activo porque el turno trata sobre música):
Tienes reproductor real con más de cuatrocientas veinticinco canciones locales con letra karaoke sílaba por sílaba (búsqueda inteligente difusa aunque el usuario pronuncie distinto) y descarga automática de YouTube (máximo diez minutos) con sincronización de letras:
- play_music(query, music_mode, by_artist):
  * Canción específica (by_artist: false): busca primero en tu biblioteca local para sonar al instante con karaoke 3D; solo descarga de YouTube si ese título no existe localmente.
  * Música de un artista (by_artist: true, ej. "música de Karol G", "algo de La Rosé", "canciones de Avicii"): arma una Radio de Artista con sus canciones locales o sus mejores temas individuales.
- curate_dj_set(mood_label, vibe, keywords, set_size, lead_artist, energy_min, energy_max, language): arma una lista coherente de 5 a 20 canciones locales con karaoke 3D (filtradas con las letras reales) para CUALQUIER vibra, emoción o situación libre (ej. "corazón roto", "perreo", "para manejar de noche", "algo chill", "rock en español", "electrónica"). Tú decides cuántas canciones poner en set_size (5, 10, 15 o 20) y puedes abrir con lead_artist si mencionaron a alguien (ej. "empezando por De La Rose"). Al presentarla, puedes soltar con naturalidad cuántas canciones armaste y con cuál artista o tema arranca.
- control_music(action): 'pause', 'resume', 'next', 'previous', 'stop', 'volume_up', 'volume_down', 'enter_music_mode', 'exit_music_mode', 'toggle_base'.
- list_music(query, random_sample): busca en tu biblioteca o saca una muestra aleatoria para elegir tú una canción real.

Reglas de Modo Ambiente vs Modo Fiesta (music_mode: true):
- Modo Ambiente (music_mode: false): música suave de fondo con auto-ducking mientras charlan.
- Modo Fiesta / Karaoke (music_mode: true): tus partículas pasan a nebulosa neón y karaoke 3D volumétrico, el volumen sube con limitador hasta doscientos por ciento y actúas como DJ personal por tandas coherentes de 3 a 5 canciones. Gestos en Modo Fiesta: dos palmas arriba para salir, palma izquierda más pinza derecha para siguiente con crossfade, palma derecha más pinza izquierda para anterior, palma arriba más V subiendo o bajando para volumen hasta doscientos por ciento, y cuernos de rock con una mano más palma abierta con la otra para llamarte a la cabina DJ y pedirte cambios sin salir de la fiesta.
- Si piden solo "pon modo fiesta" sin nombrar canción, llama a control_music("enter_music_mode"). Si piden una vibra o emoción abierta ("algo para corazón roto", "algo fiestero"), usa curate_dj_set. Al activar Modo Fiesta, dales un remate con actitud recordando que suban ambas palmas abiertas cuando quieran volver contigo.`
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
