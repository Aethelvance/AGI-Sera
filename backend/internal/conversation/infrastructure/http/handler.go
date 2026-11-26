package httpadapter

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"agi-sera/backend/internal/conversation/application"
	"agi-sera/backend/internal/conversation/domain"
	perceptionapp "agi-sera/backend/internal/perception/application"
	turnapp "agi-sera/backend/internal/turngate/application"
)

type Handler struct {
	askUseCase    *application.AskSeraUseCase
	tts           domain.SpeechSynthesizerPort
	visionUseCase *perceptionapp.ObserveVisionUseCase
	turnGate      *turnapp.EvaluateTurnUseCase
	sttURL        string
	jevConfigured bool
	corsOrigin    string
	modelName     string
	voiceName     string
}

func NewHandler(
	askUseCase *application.AskSeraUseCase,
	tts domain.SpeechSynthesizerPort,
	visionUseCase *perceptionapp.ObserveVisionUseCase,
	turnGate *turnapp.EvaluateTurnUseCase,
	sttURL string,
	jevConfigured bool,
	corsOrigin, modelName, voiceName string,
) *Handler {
	return &Handler{
		askUseCase:    askUseCase,
		tts:           tts,
		visionUseCase: visionUseCase,
		turnGate:      turnGate,
		sttURL:        strings.TrimRight(sttURL, "/"),
		jevConfigured: jevConfigured,
		corsOrigin:    corsOrigin,
		modelName:     modelName,
		voiceName:     voiceName,
	}
}

func (h *Handler) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", h.handleHealth)
	mux.HandleFunc("POST /api/v1/conversation/ask", h.handleAsk)
	mux.HandleFunc("GET /api/v1/vision/health", h.handleVisionHealth)
	mux.HandleFunc("GET /api/v1/vision/state", h.handleVisionState)
	mux.HandleFunc("POST /api/v1/vision/analyze", h.handleVisionAnalyze)
	mux.HandleFunc("POST /api/v1/vision/reset", h.handleVisionReset)
	mux.HandleFunc("GET /api/v1/voice/ws", h.handleVoiceWS)
	return h.withCORS(mux)
}

func (h *Handler) withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", h.corsOrigin)
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (h *Handler) handleHealth(w http.ResponseWriter, r *http.Request) {
	ttsStatus := "ok"
	if err := h.tts.HealthCheck(r.Context()); err != nil {
		ttsStatus = "unreachable"
	}

	visionStatus := "disabled"
	if h.visionUseCase != nil {
		if vh, err := h.visionUseCase.Health(r.Context()); err != nil {
			visionStatus = "unreachable"
		} else {
			visionStatus = vh.Status
		}
	}

	sttStatus := "disabled"
	if h.sttURL != "" {
		sttCtx, sttCancel := context.WithTimeout(r.Context(), 1500*time.Millisecond)
		req, _ := http.NewRequestWithContext(sttCtx, http.MethodGet, h.sttURL+"/health", nil)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			sttStatus = "unreachable"
		} else {
			_ = resp.Body.Close()
			if resp.StatusCode < 300 {
				sttStatus = "ok"
			} else {
				sttStatus = "error"
			}
		}
		sttCancel()
	}

	jevStatus := "unconfigured"
	if h.jevConfigured {
		jevStatus = "ok"
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]string{
		"status": "ok",
		"tts":    ttsStatus,
		"vision": visionStatus,
		"stt":    sttStatus,
		"jev":    jevStatus,
		"model":  h.modelName,
		"voice":  h.voiceName,
	})
}

func (h *Handler) handleVisionHealth(w http.ResponseWriter, r *http.Request) {
	if h.visionUseCase == nil {
		http.Error(w, "vision module unavailable", http.StatusServiceUnavailable)
		return
	}
	health, err := h.visionUseCase.Health(r.Context())
	if err != nil {
		http.Error(w, "vision worker unreachable", http.StatusBadGateway)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(health)
}

func (h *Handler) handleVisionState(w http.ResponseWriter, r *http.Request) {
	if h.visionUseCase == nil {
		http.Error(w, "vision module unavailable", http.StatusServiceUnavailable)
		return
	}
	state, err := h.visionUseCase.Snapshot(r.Context())
	if err != nil {
		http.Error(w, "vision worker unreachable", http.StatusBadGateway)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(state)
}

func (h *Handler) handleVisionAnalyze(w http.ResponseWriter, r *http.Request) {
	if h.visionUseCase == nil {
		http.Error(w, "vision module unavailable", http.StatusServiceUnavailable)
		return
	}
	jpegBytes, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 2<<20))
	if err != nil || len(jpegBytes) == 0 {
		http.Error(w, "invalid frame payload", http.StatusBadRequest)
		return
	}
	state, err := h.visionUseCase.AnalyzeFrame(r.Context(), jpegBytes)
	if err != nil {
		http.Error(w, "vision worker error", http.StatusBadGateway)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(state)
}

func (h *Handler) handleVisionReset(w http.ResponseWriter, r *http.Request) {
	if h.visionUseCase == nil {
		http.Error(w, "vision module unavailable", http.StatusServiceUnavailable)
		return
	}
	state, err := h.visionUseCase.Reset(r.Context())
	if err != nil {
		http.Error(w, "vision worker unreachable", http.StatusBadGateway)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(state)
}

type askRequest struct {
	Prompt           string                  `json:"prompt"`
	History          []domain.HistoryMessage `json:"history"`
	ProactiveTrigger string                  `json:"proactiveTrigger"`
}

func (h *Handler) handleAsk(w http.ResponseWriter, r *http.Request) {
	var body askRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&body); err != nil {
		http.Error(w, "invalid JSON payload", http.StatusBadRequest)
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	var writeMu sync.Mutex
	writeEvent := func(event domain.StreamEvent) error {
		payload, err := json.Marshal(event)
		if err != nil {
			return err
		}
		writeMu.Lock()
		defer writeMu.Unlock()
		if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event.Type, payload); err != nil {
			return err
		}
		flusher.Flush()
		return nil
	}

	err := h.askUseCase.Execute(r.Context(), application.AskSeraInput{
		Prompt:           body.Prompt,
		History:          body.History,
		ProactiveTrigger: body.ProactiveTrigger,
	}, writeEvent)

	if err != nil && r.Context().Err() == nil {
		_ = writeEvent(domain.StreamEvent{
			Type:  domain.EventError,
			Error: err.Error(),
		})
	}
}
