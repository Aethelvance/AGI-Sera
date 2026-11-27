package httpadapter

import (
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

	authapp "agi-sera/backend/internal/auth/application"
	"agi-sera/backend/internal/conversation/application"
	"agi-sera/backend/internal/conversation/domain"
	lbapp "agi-sera/backend/internal/leaderboard/application"
	musicapp "agi-sera/backend/internal/music/application"
	perceptionapp "agi-sera/backend/internal/perception/application"
	perceptiondomain "agi-sera/backend/internal/perception/domain"
	turnapp "agi-sera/backend/internal/turngate/application"
)

type Handler struct {
	askUseCase    *application.AskSeraUseCase
	tts           domain.SpeechSynthesizerPort
	visionUseCase *perceptionapp.ObserveVisionUseCase
	turnGate      *turnapp.EvaluateTurnUseCase
	leaderboard   *lbapp.ManageLeaderboardUseCase
	music         *musicapp.ManageMusicUseCase
	auth          *authapp.AuthService
	ttsURL        string
	sttURL        string
	jevConfigured bool
	corsOrigin      string
	modelName       string
	voiceName       string
	frontendDistDir string

	requestCodeLimiter *ipRateLimiter
	verifyCodeLimiter  *ipRateLimiter
	healthClient       *http.Client
	visionAnalyzeSem chan struct{}
	visionCacheMu    sync.RWMutex
	lastVisionState  *perceptiondomain.VisualPerceptionState

	prosodyMu     sync.Mutex
	lastProsody   *domain.VocalProsody
	lastProsodyAt time.Time
}

func (h *Handler) recordProsody(p *domain.VocalProsody) {
	if p == nil || p.Confidence <= 0 {
		return
	}
	cp := *p
	h.prosodyMu.Lock()
	h.lastProsody = &cp
	h.lastProsodyAt = time.Now()
	h.prosodyMu.Unlock()
}

func (h *Handler) consumeRecentProsody() *domain.VocalProsody {
	h.prosodyMu.Lock()
	defer h.prosodyMu.Unlock()
	if h.lastProsody == nil || time.Since(h.lastProsodyAt) > 15*time.Second {
		return nil
	}
	cp := *h.lastProsody
	h.lastProsody = nil
	return &cp
}

func NewHandler(
	askUseCase *application.AskSeraUseCase,
	tts domain.SpeechSynthesizerPort,
	visionUseCase *perceptionapp.ObserveVisionUseCase,
	turnGate *turnapp.EvaluateTurnUseCase,
	leaderboard *lbapp.ManageLeaderboardUseCase,
	music *musicapp.ManageMusicUseCase,
	ttsURL string,
	sttURL string,
	jevConfigured bool,
	corsOrigin, modelName, voiceName string,
) *Handler {
	return &Handler{
		askUseCase:       askUseCase,
		tts:              tts,
		visionUseCase:    visionUseCase,
		turnGate:         turnGate,
		leaderboard:      leaderboard,
		music:            music,
		ttsURL:           strings.TrimRight(ttsURL, "/"),
		sttURL:           strings.TrimRight(sttURL, "/"),
		jevConfigured:    jevConfigured,
		corsOrigin:         corsOrigin,
		modelName:          modelName,
		voiceName:          voiceName,
		requestCodeLimiter: newIPRateLimiter(6, 10*time.Minute),
		verifyCodeLimiter:  newIPRateLimiter(15, 10*time.Minute),
		healthClient:       &http.Client{Timeout: 2 * time.Second},
		visionAnalyzeSem:   make(chan struct{}, 1),
	}
}

func (h *Handler) SetFrontendDistDir(dir string) {
	h.frontendDistDir = strings.TrimSpace(dir)
}

func (h *Handler) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", h.handleHealth)
	mux.HandleFunc("GET /api/v1/auth/session", h.handleAuthSession)
	mux.HandleFunc("POST /api/v1/auth/request-code", h.handleAuthRequestCode)
	mux.HandleFunc("POST /api/v1/auth/verify-code", h.handleAuthVerifyCode)
	mux.HandleFunc("POST /api/v1/auth/logout", h.handleAuthLogout)
	mux.HandleFunc("POST /api/v1/conversation/ask", h.handleAsk)
	mux.HandleFunc("GET /api/v1/conversation/mood", h.handleMood)
	mux.HandleFunc("GET /api/v1/vision/health", h.handleVisionHealth)
	mux.HandleFunc("GET /api/v1/vision/state", h.handleVisionState)
	mux.HandleFunc("POST /api/v1/vision/analyze", h.handleVisionAnalyze)
	mux.HandleFunc("POST /api/v1/vision/reset", h.handleVisionReset)
	mux.HandleFunc("GET /api/v1/game/leaderboard", h.handleGetLeaderboard)
	mux.HandleFunc("POST /api/v1/game/score", h.handleRecordScore)
	mux.HandleFunc("GET /api/v1/music/library", h.handleMusicLibrary)
	mux.HandleFunc("POST /api/v1/music/play", h.handleMusicPlay)
	mux.HandleFunc("GET /api/v1/music/jobs/{id}", h.handleMusicJob)
	mux.HandleFunc("GET /api/v1/music/stream/{id}", h.handleMusicStream)
	mux.HandleFunc("GET /api/v1/music/cover/{id}", h.handleMusicCover)
	mux.HandleFunc("GET /api/v1/music/lyrics/{id}", h.handleMusicLyrics)
	mux.HandleFunc("GET /api/v1/music/lyrics-status/{id}", h.handleMusicLyricsStatus)
	mux.HandleFunc("POST /api/v1/music/tracks/{id}/base", h.handleMusicSetBase)
	mux.HandleFunc("DELETE /api/v1/music/tracks/{id}", h.handleMusicDelete)
	mux.HandleFunc("GET /api/v1/voice/ws", h.handleVoiceWS)
	mux.HandleFunc("POST /api/v1/voice/imitate", h.handleVoiceImitate)
	if h.frontendDistDir != "" {
		if info, err := os.Stat(filepath.Join(h.frontendDistDir, "index.html")); err == nil && !info.IsDir() {
			mux.Handle("/", staticFrontendHandler(h.frontendDistDir))
		}
	}
	return h.withSecurityHeaders(h.withCORS(h.withAuth(mux)))
}

func (h *Handler) allowedCORSOrigin(origin string) string {
	trimmed := strings.TrimSpace(origin)
	if trimmed == "" {
		return h.corsOrigin
	}
	if trimmed == h.corsOrigin ||
		trimmed == "https://aethelvance.com" ||
		strings.HasSuffix(trimmed, ".aethelvance.com") ||
		strings.HasSuffix(trimmed, ".trycloudflare.com") ||
		strings.HasPrefix(trimmed, "http://localhost:") ||
		strings.HasPrefix(trimmed, "http://127.0.0.1:") {
		return trimmed
	}
	return h.corsOrigin
}

func (h *Handler) withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", h.allowedCORSOrigin(r.Header.Get("Origin")))
		w.Header().Set("Access-Control-Allow-Credentials", "true")
		w.Header().Set("Vary", "Origin")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (h *Handler) handleHealth(w http.ResponseWriter, r *http.Request) {
	// Hide internal model, voice, and worker topology from unauthenticated external scanners
	if h.auth != nil && h.auth.Enabled() && !isDirectLoopbackRequest(r) {
		cookie, err := r.Cookie(sessionCookieName)
		if err != nil || !h.hasValidSession(cookie.Value) {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
			return
		}
	}

	healthCtx, healthCancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer healthCancel()

	ttsStatus := "ok"
	if err := h.tts.HealthCheck(healthCtx); err != nil {
		ttsStatus = "unreachable"
	}

	visionStatus := "disabled"
	if h.visionUseCase != nil {
		if vh, err := h.visionUseCase.Health(healthCtx); err != nil {
			visionStatus = "unreachable"
		} else {
			visionStatus = vh.Status
		}
	}

	sttStatus := "disabled"
	if h.sttURL != "" {
		sttCtx, sttCancel := context.WithTimeout(healthCtx, 1500*time.Millisecond)
		req, _ := http.NewRequestWithContext(sttCtx, http.MethodGet, h.sttURL+"/health", nil)
		client := h.healthClient
		if client == nil {
			client = http.DefaultClient
		}
		resp, err := client.Do(req)
		if err != nil {
			sttStatus = "unreachable"
		} else {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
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

func (h *Handler) cacheVisionState(state perceptiondomain.VisualPerceptionState) {
	cp := state
	h.visionCacheMu.Lock()
	h.lastVisionState = &cp
	h.visionCacheMu.Unlock()
}

func (h *Handler) cachedVisionState() (perceptiondomain.VisualPerceptionState, bool) {
	h.visionCacheMu.RLock()
	defer h.visionCacheMu.RUnlock()
	if h.lastVisionState == nil {
		return perceptiondomain.VisualPerceptionState{}, false
	}
	return *h.lastVisionState, true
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
	h.cacheVisionState(state)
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

	// Latest-frame-only backpressure: allow at most 1 frame in flight to the GPU vision worker.
	// If busy, return 200 OK with the latest cached state (never 429/503 which would trigger false UI errors).
	if h.visionAnalyzeSem != nil {
		select {
		case h.visionAnalyzeSem <- struct{}{}:
			defer func() { <-h.visionAnalyzeSem }()
		default:
			if cached, ok := h.cachedVisionState(); ok {
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(cached)
				return
			}
			snap, snapErr := h.visionUseCase.Snapshot(r.Context())
			if snapErr != nil {
				http.Error(w, "vision worker busy", http.StatusBadGateway)
				return
			}
			h.cacheVisionState(snap)
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(snap)
			return
		}
	}

	state, err := h.visionUseCase.AnalyzeFrame(r.Context(), jpegBytes)
	if err != nil {
		http.Error(w, "vision worker error", http.StatusBadGateway)
		return
	}
	h.cacheVisionState(state)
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
	h.cacheVisionState(state)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(state)
}

type askRequest struct {
	Prompt            string                     `json:"prompt"`
	History           []domain.HistoryMessage    `json:"history"`
	Voice             string                     `json:"voice,omitempty"`
	ImitatedVoiceName string                     `json:"imitatedVoiceName,omitempty"`
	ProactiveTrigger  string                     `json:"proactiveTrigger"`
	LocalHour         *int                       `json:"localHour,omitempty"`
	KnownPlayerName   string                     `json:"knownPlayerName,omitempty"`
	LyricsReadyTitle  string                     `json:"lyricsReadyTitle,omitempty"`
	GameResult        *domain.GameOverContext    `json:"gameResult,omitempty"`
	GameCallout       *domain.GameCalloutContext `json:"gameCallout,omitempty"`
	DJContext         *domain.DJContext          `json:"djContext,omitempty"`
	GameState         *domain.LiveGameState      `json:"gameState,omitempty"`
	FacialExpression  *domain.FacialExpression   `json:"facialExpression,omitempty"`
	VocalProsody      *domain.VocalProsody       `json:"vocalProsody,omitempty"`
}

func (h *Handler) handleMood(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(h.askUseCase.CurrentMood())
}

type recordScoreRequest struct {
	GameID         string `json:"gameId"`
	PlayerName     string `json:"playerName"`
	Score          int    `json:"score"`
	Wave           int    `json:"wave"`
	ShipsDestroyed int    `json:"shipsDestroyed"`
}

func (h *Handler) handleGetLeaderboard(w http.ResponseWriter, r *http.Request) {
	gameID := strings.TrimSpace(r.URL.Query().Get("gameId"))
	if gameID == "" {
		gameID = "space_shooter"
	}
	if h.leaderboard == nil {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"gameId":  gameID,
			"entries": []any{},
			"byGame":  map[string]any{"space_shooter": []any{}, "neon_pong": []any{}, "tank_1990": []any{}},
		})
		return
	}
	byGame, err := h.leaderboard.GetAllByGame(r.Context(), 10)
	if err != nil {
		http.Error(w, "leaderboard unavailable", http.StatusInternalServerError)
		return
	}
	entries := byGame[gameID]
	if entries == nil {
		entries = byGame["space_shooter"]
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"gameId":  gameID,
		"entries": entries,
		"byGame":  byGame,
	})
}

func (h *Handler) handleRecordScore(w http.ResponseWriter, r *http.Request) {
	if h.leaderboard == nil {
		http.Error(w, "leaderboard unavailable", http.StatusServiceUnavailable)
		return
	}
	var body recordScoreRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&body); err != nil {
		http.Error(w, "invalid JSON payload", http.StatusBadRequest)
		return
	}
	res, err := h.leaderboard.RecordScore(r.Context(), lbapp.RecordScoreInput{
		GameID:         body.GameID,
		PlayerName:     body.PlayerName,
		Score:          body.Score,
		Wave:           body.Wave,
		ShipsDestroyed: body.ShipsDestroyed,
	})
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(res)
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

	prosody := body.VocalProsody
	if prosody == nil && strings.TrimSpace(body.ProactiveTrigger) == "" {
		prosody = h.consumeRecentProsody()
	}

	err := h.askUseCase.Execute(r.Context(), application.AskSeraInput{
		Prompt:            body.Prompt,
		History:           body.History,
		Voice:             body.Voice,
		ImitatedVoiceName: body.ImitatedVoiceName,
		ProactiveTrigger:  body.ProactiveTrigger,
		LocalHour:         body.LocalHour,
		KnownPlayerName:   body.KnownPlayerName,
		LyricsReadyTitle:  body.LyricsReadyTitle,
		GameResult:        body.GameResult,
		GameCallout:       body.GameCallout,
		DJContext:         body.DJContext,
		GameState:         body.GameState,
		FacialExpression:  body.FacialExpression,
		VocalProsody:      prosody,
	}, writeEvent)

	if err != nil && r.Context().Err() == nil {
		_ = writeEvent(domain.StreamEvent{
			Type:  domain.EventError,
			Error: err.Error(),
		})
	}
}
