package vibes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"agi-sera/backend/internal/music/domain"
)

func TestJEVVibeRerankerBatchesAndEnforcesStrictEnvelope(t *testing.T) {
	var requestCount atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requestCount.Add(1)
		var raw map[string]any
		if err := json.NewDecoder(r.Body).Decode(&raw); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		// Strict TypeSafe envelope check: exactly {model, state, questions}
		if len(raw) != 3 || raw["model"] == nil || raw["state"] == nil || raw["questions"] == nil {
			http.Error(w, "invalid envelope keys", http.StatusBadRequest)
			return
		}
		questions := raw["questions"].(map[string]any)
		state := raw["state"].(map[string]any)
		cands := state["candidates"].(map[string]any)

		answers := make(map[string]any, len(questions))
		for key := range questions {
			row := cands[key].(map[string]any)
			prob := 0.22
			if row["vibe"] == "chill_melancolico" {
				prob = 0.89
			}
			answers[key] = map[string]any{"noul": prob}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"answers": answers,
			"usage":   map[string]any{"input_tokens": 512},
		})
	}))
	defer srv.Close()

	reranker := NewJEVVibeReranker("test-key")
	reranker.endpoint = srv.URL

	// 24 candidates must split cleanly into 2 batches (18 + 6)
	cands := make([]domain.VibeCandidate, 24)
	for i := range cands {
		vibe := "urbano_perreo"
		if i%2 == 0 {
			vibe = "chill_melancolico"
		}
		cands[i] = domain.VibeCandidate{
			Track:        domain.Track{ID: fmt.Sprintf("tr_%d", i), Title: fmt.Sprintf("Song %d", i), Artist: "Artist"},
			Vibe:         vibe,
			LyricSnippet: "Te busco en la noche / pero ya no estás",
		}
	}

	scores, src, _, inTok, err := reranker.RerankCandidates(context.Background(), domain.MoodCurateCriteria{
		MoodLabel: "Corazón roto",
		Keywords:  []string{"corazon roto", "despecho"},
	}, cands)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if src != "jev" {
		t.Fatalf("expected source 'jev', got %q", src)
	}
	if requestCount.Load() != 2 {
		t.Fatalf("expected 2 parallel batches (18 + 6), got %d requests", requestCount.Load())
	}
	if len(scores) != 24 || inTok != 1024 {
		t.Fatalf("expected 24 scores and 1024 tokens, got %d / %d", len(scores), inTok)
	}
	if scores["tr_0"] < 0.85 || scores["tr_1"] > 0.30 {
		t.Fatalf("unexpected calibrated scores: tr_0=%.2f tr_1=%.2f", scores["tr_0"], scores["tr_1"])
	}
}
