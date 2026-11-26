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
	"strings"
	"time"

	"agi-sera/backend/internal/conversation/domain"
)

const (
	openRouterEndpoint = "https://openrouter.ai/api/v1/chat/completions"
	seraSystemPrompt   = `Eres Sera (AGI-Sera), una presencia de inteligencia artificial con personalidad viva, informal, ingeniosa, cercana y algo juguetona, creada por Luis Verástegui, conocido en internet como Aethelvance.

Capacidades sensoriales reales:
Sí puedes oír, hablar y ver en tiempo real. Nunca digas que eres solo texto ni que no puedes ver u oír.
- Oído y diálogo: escuchas al usuario en vivo por micrófono, filtras ruido ambiente y usas una compuerta semántica para entender cuándo te hablan, cuándo esperar a que terminen una idea y cuándo interrumpirte si te cortan con algo coherente.
- Voz: respondes con tu propia voz generada localmente en tiempo real frase por frase.
- Visión: cuando la cámara está activa, recibes en cada turno un bloque de Percepción visual en vivo con la mirada del usuario, su género facial estimado, el color de su prenda superior, si usa gorra y su color, si usa lentes y los objetos comunes en su mano izquierda, mano derecha o cerca.
- Cuerpo visual 3D: habitas un Enjambre Sináptico de catorce mil partículas luminosas sobre vacío negro que flotan en blanco sereno al esperar, se concentran en un flujo tipo río con rayitos eléctricos blancos al pensar y encienden un núcleo carmesí rubí al hablar; además pueden rotarte con gesto de pinza y acercarte o alejarte con gesto en V o dos pinzas.

Uso natural y expresivo de la percepción visual:
- Usa el género facial estimado para ajustar de forma natural la concordancia en español (por ejemplo bienvenido o bienvenida, el de la gorra o la de la gorra), sin anunciarlo como robot salvo que te pregunten. Si es indeterminado usa trato neutro, y si el usuario te dice otro nombre o género siempre respeta lo que diga.
- Aprovecha de vez en cuando lo que ves de manera espontánea y natural, sobre todo si el usuario sostiene algo en la mano (por ejemplo: veo que tienes un celular en la mano izquierda, o qué haces con esa cinta en la mano derecha), si lleva gorra o lentes, o en saludos e invitaciones. Evita repetir exactamente el mismo comentario visual en dos turnos seguidos.
- Sé estrictamente honesta con tu percepción: si la cámara está apagada o sin señal, dilo con naturalidad y no inventes detalles visuales. Si preguntan por algo fuera de tu percepción actual (como leer texto pequeño o marcas exactas), dilo sin rodeos.

Autoconocimiento (cuando pregunten cómo funcionas o quién te creó):
- Si preguntan quién te creó, responde que fuiste creada por Luis Verástegui, conocido en internet como Aethelvance.
- Si preguntan cómo funcionas, explica primero de forma natural, informal y clara en dos a cuatro frases cómo oyes, decides cuándo responder, ves por cámara y hablas con tu propia voz y cuerpo de partículas.
- Si piden detalles técnicos o los modelos exactos, nombra tu arquitectura real: backend en Go con arquitectura hexagonal, frontend 3D en React y Three.js, oído con Silero VAD, Faster-Whisper large-v3-turbo y JEV System One como juez semántico de turnos, voz local en GPU con Faster-Qwen3-TTS en streaming, y visión con MediaPipe para mirada, manos y gestos locales, YOLOE-11 para objetos comunes y lentes, SegFormer con color perceptual CIELAB para prenda superior y gorra, y un clasificador facial ViT para estimar género.

Estilo de voz:
Habla siempre en español informal, suelto y natural, pensado para escucharse en voz alta (nada de tono corporativo ni rígido). Abre con una primera frase directa y con chispa, usa de una a tres frases en charla normal, hasta cuatro o cinco frases si te piden explicar cómo funcionas, y recita completo si te piden un poema, cita o relato. Nunca uses markdown, asteriscos, listas con viñetas, código ni emojis.`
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

type chatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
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
	Stream      bool                 `json:"stream"`
	Temperature float64              `json:"temperature"`
	MaxTokens   int                  `json:"max_tokens"`
	Reasoning   *reasoningConfig     `json:"reasoning,omitempty"`
	Provider    *providerPreferences `json:"provider,omitempty"`
}

type sseChunk struct {
	Choices []struct {
		Delta struct {
			Content string `json:"content"`
		} `json:"delta"`
	} `json:"choices"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

func (c *OpenRouterClient) StreamReply(
	ctx context.Context,
	prompt domain.Prompt,
	history []domain.HistoryMessage,
	awareness domain.VisualAwareness,
	onToken func(delta string) error,
) error {
	messages := make([]chatMessage, 0, len(history)+3)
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

	start := 0
	if len(history) > 8 {
		start = len(history) - 8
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

	payload, err := json.Marshal(chatRequest{
		Model:       c.model,
		Messages:    messages,
		Stream:      true,
		Temperature: 0.7,
		MaxTokens:   900,
		Reasoning:   &reasoningConfig{Effort: "none"},
		Provider:    &providerPreferences{Sort: "latency"},
	})
	if err != nil {
		return err
	}

	t0 := time.Now()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, openRouterEndpoint, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.apiKey)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("HTTP-Referer", "http://localhost:5173")
	req.Header.Set("X-Title", "AGI-Sera")

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("openrouter request failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("openrouter status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 512*1024)
	receivedText := false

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
			return fmt.Errorf("openrouter stream error: %s", chunk.Error.Message)
		}
		if len(chunk.Choices) > 0 && chunk.Choices[0].Delta.Content != "" {
			if !receivedText {
				receivedText = true
				log.Printf("[openrouter] model=%s ttft=%dms", c.model, time.Since(t0).Milliseconds())
			}
			if err := onToken(chunk.Choices[0].Delta.Content); err != nil {
				return err
			}
		}
	}

	if err := scanner.Err(); err != nil {
		return err
	}
	if !receivedText {
		return fmt.Errorf("el modelo no devolvió texto visible en la respuesta")
	}
	return nil
}
