package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"agi-sera/backend/internal/conversation/application"
	"agi-sera/backend/internal/conversation/domain"
	"agi-sera/backend/internal/conversation/infrastructure/config"
	httpadapter "agi-sera/backend/internal/conversation/infrastructure/http"
	"agi-sera/backend/internal/conversation/infrastructure/llm"
	"agi-sera/backend/internal/conversation/infrastructure/tts"
	lbapp "agi-sera/backend/internal/leaderboard/application"
	lbstorage "agi-sera/backend/internal/leaderboard/infrastructure/storage"
	musicapp "agi-sera/backend/internal/music/application"
	musiclyrics "agi-sera/backend/internal/music/infrastructure/lyrics"
	musicstorage "agi-sera/backend/internal/music/infrastructure/storage"
	"agi-sera/backend/internal/music/infrastructure/ytdlp"
	perceptionapp "agi-sera/backend/internal/perception/application"
	visionworker "agi-sera/backend/internal/perception/infrastructure/worker"
	"agi-sera/backend/internal/tools"
	turnapp "agi-sera/backend/internal/turngate/application"
	turndomain "agi-sera/backend/internal/turngate/domain"
	"agi-sera/backend/internal/turngate/infrastructure/jev"
)

// perceptionToConversationBridge translates perception snapshots into the conversation domain's
// VisualAwareness without coupling conversation/ to perception/.
type perceptionToConversationBridge struct {
	vision *perceptionapp.ObserveVisionUseCase
}

func (b perceptionToConversationBridge) CurrentAwareness(ctx context.Context) domain.VisualAwareness {
	if b.vision == nil {
		return domain.VisualAwareness{CameraLive: false}
	}
	vCtx, cancel := context.WithTimeout(ctx, 80*time.Millisecond)
	defer cancel()

	state, err := b.vision.Snapshot(vCtx)
	if err != nil || !state.CameraLive {
		return domain.VisualAwareness{CameraLive: false}
	}

	awareness := domain.VisualAwareness{
		CameraLive:       true,
		PersonPresent:    state.PersonPresent,
		LookingAtCamera:  state.Gaze.LookingAtCamera,
		GazeDirection:    state.Gaze.Direction,
		GazeConfidence:   state.Gaze.Confidence,
		GenderLabel:      state.Gender.Label,
		GenderConfidence: state.Gender.Confidence,
		WearingGlasses:   state.WearingGlasses,
	}

	if state.UpperGarment != nil {
		awareness.UpperGarmentColor = state.UpperGarment.PrimaryColor
		awareness.UpperGarmentSecondaryColor = state.UpperGarment.SecondaryColor
	}
	if state.Hat != nil && state.Hat.Present {
		awareness.WearingHat = true
		awareness.HatColor = state.Hat.Color
	}
	for _, item := range state.Holding.Left {
		awareness.HoldingLeft = append(awareness.HoldingLeft, item.Label)
	}
	for _, item := range state.Holding.Right {
		awareness.HoldingRight = append(awareness.HoldingRight, item.Label)
	}
	for _, item := range state.NearbyObjects {
		awareness.NearbyObjects = append(awareness.NearbyObjects, item.Label)
	}
	return awareness
}

// leaderboardToConversationBridge exposes read-only Top standings to conversation prompts
// so Sera can answer mid-game record questions without invoking a tool round-trip.
type leaderboardToConversationBridge struct {
	leaderboard *lbapp.ManageLeaderboardUseCase
}

func (b leaderboardToConversationBridge) TopStandings(ctx context.Context, gameID string, limit int) []domain.LeaderboardEntrySummary {
	if b.leaderboard == nil {
		return nil
	}
	entries, err := b.leaderboard.GetTopByGame(ctx, gameID, limit)
	if err != nil || len(entries) == 0 {
		return nil
	}
	out := make([]domain.LeaderboardEntrySummary, 0, len(entries))
	for _, e := range entries {
		out = append(out, domain.LeaderboardEntrySummary{
			PlayerName: e.PlayerName,
			Score:      e.Score,
			Wave:       e.Wave,
		})
	}
	return out
}

func main() {
	cfg, err := config.Load(".env")
	if err != nil {
		log.Fatalf("[agi-sera-backend] config error: %v", err)
	}

	llmClient := llm.NewOpenRouterClient(cfg.OpenRouterAPIKey, cfg.OpenRouterModel)
	ttsClient := tts.NewKokoroClient(cfg.TTSURL)
	visionClient := visionworker.NewHTTPClient(cfg.VisionURL)
	jevClient := jev.NewClient(cfg.TypeSafeAPIKey)

	var judgePort turndomain.TurnJudgePort
	var gameRouterPort domain.GameRouterPort
	if jevClient.Configured() {
		judgePort = jevClient
		gameRouterPort = jevClient
	}

	leaderboardRepo, err := lbstorage.NewJSONLeaderboardRepository("data/leaderboard.json")
	if err != nil {
		log.Fatalf("[agi-sera-backend] leaderboard storage error: %v", err)
	}
	leaderboardUseCase := lbapp.NewManageLeaderboardUseCase(leaderboardRepo)

	musicRepo, err := musicstorage.NewJSONLibraryRepository("data/music")
	if err != nil {
		log.Fatalf("[agi-sera-backend] music storage error: %v", err)
	}
	spotifyCatalogDir := os.Getenv("SPOTIFY_ULTIMATE_STORAGE_DIR")
	if spotifyCatalogDir == "" {
		spotifyCatalogDir = "/home/aethelvance/Projects/Spicetify/CustomApps/SpotifyUltimate/storage"
	}
	spotifyCatalog := musicstorage.NewSpotifyUltimateCatalog(spotifyCatalogDir)
	lyricsProvider := musiclyrics.NewMultiSourceLyricsProvider(cfg.STTURL)
	musicUseCase := musicapp.NewManageMusicUseCase(musicRepo, ytdlp.NewDownloader(), spotifyCatalog, lyricsProvider)

	toolRegistry := tools.NewRegistry(leaderboardUseCase, musicUseCase)

	visionUseCase := perceptionapp.NewObserveVisionUseCase(visionClient)
	askUseCase := application.NewAskSeraUseCase(
		llmClient,
		ttsClient,
		domain.SpeechOptions{
			Voice: cfg.TTSVoice,
			Lang:  cfg.TTSLang,
			Speed: cfg.TTSSpeed,
		},
		perceptionToConversationBridge{vision: visionUseCase},
		toolRegistry,
		leaderboardToConversationBridge{leaderboard: leaderboardUseCase},
		gameRouterPort,
	)
	turnGateUseCase := turnapp.NewEvaluateTurnUseCase(judgePort)

	handler := httpadapter.NewHandler(
		askUseCase,
		ttsClient,
		visionUseCase,
		turnGateUseCase,
		leaderboardUseCase,
		musicUseCase,
		cfg.STTURL,
		jevClient.Configured(),
		cfg.CORSOrigin,
		cfg.OpenRouterModel,
		cfg.TTSVoice,
	)

	server := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           handler.Routes(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		log.Printf(
			"[agi-sera-backend] listening on :%s (model=%s, voice=%s, tts=%s, vision=%s, stt=%s, jev=%v)",
			cfg.Port,
			cfg.OpenRouterModel,
			cfg.TTSVoice,
			cfg.TTSURL,
			cfg.VisionURL,
			cfg.STTURL,
			jevClient.Configured(),
		)
		if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("[agi-sera-backend] server error: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = server.Shutdown(shutdownCtx)
}
