package vibes

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"sync"
	"time"

	"agi-sera/backend/internal/music/domain"
)

const (
	defaultJEVEndpoint = "https://api.typesafe.ai/v1/systemone"
	defaultJEVModel    = "jev-latest"
	jevMaxBatchRows    = 18 // Sweet spot per jev-production-grade composition.md (accuracy drops past ~20-25 rows)
)

// JEVVibeReranker uses TypeSafe JEV System One to score candidate tracks against an open-ended
// mood/vibe using their title, artist, vibe tag, and real lyric snippets in ≤ 2 parallel POSTs.
type JEVVibeReranker struct {
	apiKey   string
	endpoint string
	model    string
	client   *http.Client
}

func NewJEVVibeReranker(apiKey string) *JEVVibeReranker {
	return &JEVVibeReranker{
		apiKey:   strings.TrimSpace(apiKey),
		endpoint: defaultJEVEndpoint,
		model:    defaultJEVModel,
		client:   &http.Client{Timeout: 3500 * time.Millisecond},
	}
}

func (r *JEVVibeReranker) Configured() bool {
	return r != nil && r.apiKey != ""
}

// Strict JEV System One envelope: exactly {model, state, questions}.
type jevRequest struct {
	Model     string                 `json:"model"`
	State     map[string]any         `json:"state"`
	Questions map[string]jevQuestion `json:"questions"`
}

type jevQuestion struct {
	Type         string            `json:"type"`
	Instructions string            `json:"instructions"`
	Criteria     map[string]string `json:"criteria"`
}

type jevResponse struct {
	Answers map[string]struct {
		Noul *float64 `json:"noul,omitempty"`
	} `json:"answers"`
	Usage struct {
		InputTokens int `json:"input_tokens"`
	} `json:"usage"`
}

func (r *JEVVibeReranker) RerankCandidates(
	ctx context.Context,
	criteria domain.MoodCurateCriteria,
	candidates []domain.VibeCandidate,
) (map[string]float64, string, int64, int, error) {
	started := time.Now()
	if !r.Configured() {
		return nil, "error:Unconfigured", 0, 0, errors.New("TYPESAFE_API_KEY not configured")
	}
	if len(candidates) == 0 {
		return nil, "jev", 0, 0, nil
	}

	// Cap to 36 candidates (2 parallel batches of <=18 rows -> ~600ms wall clock)
	capped := candidates
	if len(capped) > jevMaxBatchRows*2 {
		capped = capped[:jevMaxBatchRows*2]
	}

	var batches [][]domain.VibeCandidate
	for start := 0; start < len(capped); start += jevMaxBatchRows {
		end := start + jevMaxBatchRows
		if end > len(capped) {
			end = len(capped)
		}
		batches = append(batches, capped[start:end])
	}

	type batchResult struct {
		scores map[string]float64
		inTok  int
		err    error
	}
	results := make([]batchResult, len(batches))
	var wg sync.WaitGroup
	for idx, b := range batches {
		wg.Add(1)
		go func(i int, batch []domain.VibeCandidate) {
			defer wg.Done()
			sc, tok, err := r.scoreBatch(ctx, criteria, batch)
			results[i] = batchResult{scores: sc, inTok: tok, err: err}
		}(idx, b)
	}
	wg.Wait()

	merged := make(map[string]float64, len(capped))
	totalInTok := 0
	var lastErr error
	for _, res := range results {
		totalInTok += res.inTok
		if res.err != nil {
			lastErr = res.err
			continue
		}
		for k, v := range res.scores {
			merged[k] = v
		}
	}

	elapsedMs := time.Since(started).Milliseconds()
	if len(merged) == 0 {
		if lastErr == nil {
			lastErr = errors.New("jev returned no valid candidate scores")
		}
		return nil, "error:RerankFailed", elapsedMs, totalInTok, lastErr
	}
	return merged, "jev", elapsedMs, totalInTok, nil
}

func (r *JEVVibeReranker) scoreBatch(
	ctx context.Context,
	criteria domain.MoodCurateCriteria,
	batch []domain.VibeCandidate,
) (map[string]float64, int, error) {
	rows := make(map[string]map[string]any, len(batch))
	questions := make(map[string]jevQuestion, len(batch))
	keyToTrackID := make(map[string]string, len(batch))

	for i, cand := range batch {
		key := fmt.Sprintf("r%d", i)
		keyToTrackID[key] = cand.Track.ID
		entry := map[string]any{
			"title":  cand.Track.Title,
			"artist": cand.Track.Artist,
			"vibe":   cand.Vibe,
		}
		if strings.TrimSpace(cand.LyricSnippet) != "" {
			entry["lyrics"] = cand.LyricSnippet
		}
		rows[key] = entry
		questions[key] = jevQuestion{
			Type: "noul",
			Instructions: fmt.Sprintf(
				"Judge whether candidate `%s` in `candidates` (using its real `lyrics` snippet, title, artist, and vibe) genuinely fits the user's `requested_mood` and `keywords` for a DJ playlist.",
				key,
			),
			Criteria: map[string]string{
				"true":  "Clearly matches the requested mood, emotional vibe, energy, or lyrical theme.",
				"false": "Different emotional tone, mismatched genre/energy, or unrelated lyrics.",
			},
		}
	}

	state := map[string]any{
		"requested_mood": strings.TrimSpace(criteria.MoodLabel),
		"requested_vibe": strings.TrimSpace(criteria.Vibe),
		"keywords":       criteria.Keywords,
		"candidates":     rows,
	}
	if criteria.EnergyMin > 0 || criteria.EnergyMax > 0 {
		state["energy_range"] = fmt.Sprintf("%d-%d", max(1, criteria.EnergyMin), max(criteria.EnergyMin, criteria.EnergyMax))
	}
	if strings.TrimSpace(criteria.Language) != "" {
		state["language"] = strings.TrimSpace(criteria.Language)
	}

	encoded, err := json.Marshal(jevRequest{
		Model:     r.model,
		State:     state,
		Questions: questions,
	})
	if err != nil {
		return nil, 0, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, r.endpoint, bytes.NewReader(encoded))
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Authorization", "Bearer "+r.apiKey)
	req.Header.Set("Content-Type", "application/json")

	resp, err := r.client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 8192))
		_ = resp.Body.Close()
	}()

	if resp.StatusCode >= 300 {
		return nil, 0, fmt.Errorf("jev HTTP %d", resp.StatusCode)
	}

	var parsed jevResponse
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return nil, 0, err
	}

	out := make(map[string]float64, len(batch))
	for key, trackID := range keyToTrackID {
		ans, ok := parsed.Answers[key]
		if !ok || ans.Noul == nil || math.IsNaN(*ans.Noul) || math.IsInf(*ans.Noul, 0) {
			return nil, parsed.Usage.InputTokens, fmt.Errorf("missing or non-finite noul answer for %s", key)
		}
		v := *ans.Noul
		if v < 0 || v > 1 {
			return nil, parsed.Usage.InputTokens, fmt.Errorf("out-of-range noul %.4f for %s", v, key)
		}
		out[trackID] = v
	}
	return out, parsed.Usage.InputTokens, nil
}
