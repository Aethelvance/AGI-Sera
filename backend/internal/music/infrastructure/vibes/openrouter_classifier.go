package vibes

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"agi-sera/backend/internal/music/domain"
)

// JSONVibeRepository persists cached track vibe/mood profiles in backend/data/music/vibes_cache.json.
type JSONVibeRepository struct {
	mu   sync.RWMutex
	path string
}

func NewJSONVibeRepository(path string) *JSONVibeRepository {
	return &JSONVibeRepository{path: path}
}

func (r *JSONVibeRepository) LoadAll() (map[string]domain.TrackVibeProfile, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()

	raw, err := os.ReadFile(r.path)
	if err != nil {
		if os.IsNotExist(err) {
			return make(map[string]domain.TrackVibeProfile), nil
		}
		return nil, err
	}
	var list []domain.TrackVibeProfile
	if err := json.Unmarshal(raw, &list); err != nil {
		return make(map[string]domain.TrackVibeProfile), nil
	}
	out := make(map[string]domain.TrackVibeProfile, len(list))
	for _, p := range list {
		if p.TrackID != "" && p.Vibe != "" {
			out[p.TrackID] = p
		}
	}
	return out, nil
}

func (r *JSONVibeRepository) SaveAll(profiles map[string]domain.TrackVibeProfile) error {
	r.mu.Lock()
	defer r.mu.Unlock()

	if err := os.MkdirAll(filepath.Dir(r.path), 0o755); err != nil {
		return err
	}
	list := make([]domain.TrackVibeProfile, 0, len(profiles))
	for _, p := range profiles {
		list = append(list, p)
	}
	data, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	tmp := r.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, r.path)
}

// OpenRouterVibeClassifier tags batches of tracks with macro-vibe, energy (1-5), language,
// and free semantic Spanish mood/situation tags (e.g. "corazon roto", "despecho", "perreo", "noche").
type OpenRouterVibeClassifier struct {
	apiKey     string
	model      string
	httpClient *http.Client
}

func NewOpenRouterVibeClassifier(apiKey, model string) *OpenRouterVibeClassifier {
	return &OpenRouterVibeClassifier{
		apiKey: strings.TrimSpace(apiKey),
		model:  strings.TrimSpace(model),
		httpClient: &http.Client{
			Timeout: 75 * time.Second,
		},
	}
}

const vibeClassifierSystemPrompt = `Eres un curador musical experto. Clasifica cada canción de la lista devolviendo ÚNICAMENTE un JSON válido (sin markdown, sin explicaciones) con un objeto {"items": [...]}.
Cada elemento debe tener exactamente:
- "id": el ID exacto recibido
- "vibe": UNA de estas macro-vibras: "urbano_perreo", "pop_dance", "indie_etereo", "rock_espanol", "electronica_edm", "chill_melancolico", "nostalgia_clasicos", "epico_anime"
- "energy": entero del 1 (muy suave/lenta) al 5 (muy intensa/explosiva)
- "lang": "es", "en", o "other"
- "moods": array de 4 a 6 etiquetas cortas en español en minúsculas describiendo emoción, género fino y situación real (ejemplos: "corazon roto", "despecho", "desamor", "triste", "perreo", "fiesta", "sensual", "gym", "manejar de noche", "nostalgia", "romantico", "euforico", "relajado", "rebelde", "kpop", "reggaeton", "balada", "anime", "rock", "synthwave").`

func (c *OpenRouterVibeClassifier) ClassifyBatch(ctx context.Context, tracks []domain.Track) ([]domain.TrackVibeProfile, error) {
	if c.apiKey == "" || len(tracks) == 0 {
		return nil, nil
	}

	var listBuilder strings.Builder
	for _, tr := range tracks {
		if strings.TrimSpace(tr.LyricSnippet) != "" {
			fmt.Fprintf(&listBuilder, "%s | %s | %s | letra: %s\n", tr.ID, tr.Title, tr.Artist, tr.LyricSnippet)
		} else {
			fmt.Fprintf(&listBuilder, "%s | %s | %s\n", tr.ID, tr.Title, tr.Artist)
		}
	}

	reqBody, _ := json.Marshal(map[string]any{
		"model": c.model,
		"messages": []map[string]string{
			{"role": "system", "content": vibeClassifierSystemPrompt},
			{"role": "user", "content": "Clasifica estas canciones:\n" + listBuilder.String()},
		},
		"temperature": 0.2,
		"max_tokens":  8192,
		"response_format": map[string]string{
			"type": "json_object",
		},
	})

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://openrouter.ai/api/v1/chat/completions", bytes.NewReader(reqBody))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.apiKey)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("HTTP-Referer", "https://agi-sera.local")
	req.Header.Set("X-Title", "AGI-Sera Vibe Indexer")

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, fmt.Errorf("vibe classifier HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}

	var apiResp struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&apiResp); err != nil {
		return nil, err
	}
	if len(apiResp.Choices) == 0 {
		return nil, fmt.Errorf("empty classifier response")
	}

	content := strings.TrimSpace(apiResp.Choices[0].Message.Content)
	content = strings.TrimPrefix(content, "```json")
	content = strings.TrimPrefix(content, "```")
	content = strings.TrimSuffix(content, "```")
	content = strings.TrimSpace(content)

	var parsed struct {
		Items []struct {
			ID     string   `json:"id"`
			Vibe   string   `json:"vibe"`
			Energy int      `json:"energy"`
			Lang   string   `json:"lang"`
			Moods  []string `json:"moods"`
		} `json:"items"`
	}
	if err := json.Unmarshal([]byte(content), &parsed); err != nil {
		return nil, fmt.Errorf("parse vibe json: %w", err)
	}

	out := make([]domain.TrackVibeProfile, 0, len(parsed.Items))
	for _, it := range parsed.Items {
		id := strings.TrimSpace(it.ID)
		vibe := strings.ToLower(strings.TrimSpace(it.Vibe))
		if id == "" || vibe == "" {
			continue
		}
		energy := it.Energy
		if energy < 1 {
			energy = 3
		}
		if energy > 5 {
			energy = 5
		}
		lang := strings.ToLower(strings.TrimSpace(it.Lang))
		if lang != "es" && lang != "en" {
			lang = "other"
		}
		moods := make([]string, 0, len(it.Moods))
		for _, m := range it.Moods {
			clean := strings.TrimSpace(strings.ToLower(m))
			if clean != "" {
				moods = append(moods, clean)
			}
		}
		out = append(out, domain.TrackVibeProfile{
			TrackID: id,
			Vibe:    vibe,
			Energy:  energy,
			Lang:    lang,
			Moods:   moods,
		})
	}
	return out, nil
}
