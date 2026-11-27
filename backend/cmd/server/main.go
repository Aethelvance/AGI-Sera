package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	authapp "agi-sera/backend/internal/auth/application"
	authsmtp "agi-sera/backend/internal/auth/infrastructure/smtp"
	authtoken "agi-sera/backend/internal/auth/infrastructure/token"
	"agi-sera/backend/internal/conversation/application"
	"agi-sera/backend/internal/conversation/domain"
	"agi-sera/backend/internal/conversation/infrastructure/config"
	httpadapter "agi-sera/backend/internal/conversation/infrastructure/http"
	"agi-sera/backend/internal/conversation/infrastructure/llm"
	"agi-sera/backend/internal/conversation/infrastructure/tts"
	"agi-sera/backend/internal/conversation/infrastructure/weather"
	lbapp "agi-sera/backend/internal/leaderboard/application"
	lbstorage "agi-sera/backend/internal/leaderboard/infrastructure/storage"
	musicapp "agi-sera/backend/internal/music/application"
	musiclyrics "agi-sera/backend/internal/music/infrastructure/lyrics"
	musicstorage "agi-sera/backend/internal/music/infrastructure/storage"
	musicvibes "agi-sera/backend/internal/music/infrastructure/vibes"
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

// djCatalogToConversationBridge provides diverse local karaoke tracks to Sera's DJ role
// without coupling conversation/ to music/.
type djCatalogToConversationBridge struct {
	music *musicapp.ManageMusicUseCase
}

func (b djCatalogToConversationBridge) SamplePartyTracks(ctx context.Context, excludeTitles []string, limit int) []domain.DJTrackSummary {
	if b.music == nil {
		return nil
	}
	tracks := b.music.SamplePartyTracks(ctx, excludeTitles, limit)
	out := make([]domain.DJTrackSummary, 0, len(tracks))
	for _, tr := range tracks {
		out = append(out, domain.DJTrackSummary{
			Title:  tr.Title,
			Artist: tr.Artist,
		})
	}
	return out
}

func (b djCatalogToConversationBridge) SampleVibeBuckets(ctx context.Context, excludeVibe string, excludeTitles []string) []domain.DJVibeOption {
	if b.music == nil {
		return nil
	}
	buckets := b.music.SampleDJVibes(ctx, excludeVibe, excludeTitles)
	out := make([]domain.DJVibeOption, 0, len(buckets))
	for _, bk := range buckets {
		samples := make([]domain.DJTrackSummary, 0, len(bk.Samples))
		for _, tr := range bk.Samples {
			samples = append(samples, domain.DJTrackSummary{
				Title:  tr.Title,
				Artist: tr.Artist,
			})
		}
		out = append(out, domain.DJVibeOption{
			Vibe:        bk.Vibe,
			DisplayName: bk.DisplayName,
			Count:       bk.Count,
			Samples:     samples,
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

	seraDownloadsDir := strings.TrimSpace(os.Getenv("SERA_DOWNLOADS_DIR"))
	if seraDownloadsDir == "" {
		seraDownloadsDir = "data/music/sera_downloads"
	}
	musicRepo, err := musicstorage.NewJSONLibraryRepository(seraDownloadsDir)
	if err != nil {
		log.Fatalf("[agi-sera-backend] music storage error: %v", err)
	}
	externalCatalogDir := strings.TrimSpace(os.Getenv("EXTERNAL_MUSIC_CATALOG_DIR"))
	if externalCatalogDir == "" {
		externalCatalogDir = strings.TrimSpace(os.Getenv("SPOTIFY_ULTIMATE_STORAGE_DIR"))
	}
	if externalCatalogDir == "" {
		externalCatalogDir = "data/music/spotify_catalog"
	}
	spotifyCatalog := musicstorage.NewSpotifyUltimateCatalog(externalCatalogDir)
	lyricsProvider := musiclyrics.NewMultiSourceLyricsProvider(cfg.STTURL)
	studioPython := strings.TrimSpace(os.Getenv("SERA_STUDIO_ALIGNER_PYTHON"))
	if studioPython == "" {
		studioPython = "workers/lyrics_aligner/.venv/bin/python"
	}
	studioScript := strings.TrimSpace(os.Getenv("SERA_STUDIO_ALIGNER_SCRIPT"))
	if studioScript == "" {
		studioScript = "workers/lyrics_aligner/aligner.py"
	}
	if lyricsProvider.ConfigureStudioAligner(studioPython, studioScript) {
		log.Printf("[music-lyrics] studio aligner enabled (HTDemucs + MMS-FA, zero idle VRAM)")
	}
	musicUseCase := musicapp.NewManageMusicUseCase(musicRepo, ytdlp.NewDownloader(), spotifyCatalog, lyricsProvider)
	vibeRepo := musicvibes.NewJSONVibeRepository("data/music/vibes_cache.json")
	vibeClassifier := musicvibes.NewOpenRouterVibeClassifier(cfg.OpenRouterAPIKey, cfg.OpenRouterModel)
	musicUseCase.ConfigureVibes(vibeRepo, vibeClassifier)
	if cfg.TypeSafeAPIKey != "" {
		musicUseCase.SetVibeReranker(musicvibes.NewJEVVibeReranker(cfg.TypeSafeAPIKey))
	}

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
	askUseCase.SetDJCatalogProvider(djCatalogToConversationBridge{music: musicUseCase})
	weatherCtx, cancelWeather := context.WithCancel(context.Background())
	defer cancelWeather()
	weatherProvider := weather.NewOpenMeteoProvider(weather.Config{
		City:      cfg.WeatherCity,
		Latitude:  cfg.WeatherLatitude,
		Longitude: cfg.WeatherLongitude,
		Timezone:  cfg.WeatherTimezone,
	})
	weatherProvider.StartBackgroundRefresh(weatherCtx)
	askUseCase.SetEnvironmentProvider(weatherProvider)
	turnGateUseCase := turnapp.NewEvaluateTurnUseCase(judgePort)

	handler := httpadapter.NewHandler(
		askUseCase,
		ttsClient,
		visionUseCase,
		turnGateUseCase,
		leaderboardUseCase,
		musicUseCase,
		cfg.TTSURL,
		cfg.STTURL,
		jevClient.Configured(),
		cfg.CORSOrigin,
		cfg.OpenRouterModel,
		cfg.TTSVoice,
	)

	if len(cfg.AuthAllowedEmails) > 0 {
		signer, signErr := authtoken.NewHMACSigner(cfg.AuthSessionSecret, "data/auth_secret.key")
		if signErr != nil {
			log.Fatalf("[agi-sera-backend] auth signer error: %v", signErr)
		}
		mailer := authsmtp.NewMailer(authsmtp.Config{
			Host:     cfg.SMTPHost,
			Port:     cfg.SMTPPort,
			TLSMode:  cfg.SMTPTLS,
			From:     cfg.SMTPFrom,
			User:     cfg.SMTPUser,
			Password: cfg.SMTPPassword,
		})
		authService := authapp.NewAuthService(cfg.AuthAllowedEmails, mailer, signer)
		handler.SetAuth(authService)
		log.Printf("[auth] email OTP enabled (allowed=%d, smtp=%s:%d/%s)", authService.AllowedCount(), cfg.SMTPHost, cfg.SMTPPort, cfg.SMTPTLS)
	}

	if cfg.FrontendDistDir != "" {
		handler.SetFrontendDistDir(cfg.FrontendDistDir)
	}

	server := &http.Server{
		Addr:              cfg.BindHost + ":" + cfg.Port,
		Handler:           handler.Routes(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       90 * time.Second,
	}

	go func() {
		log.Printf(
			"[agi-sera-backend] listening on %s:%s (frontend=%s, model=%s, voice=%s, tts=%s, vision=%s, stt=%s, jev=%v)",
			cfg.BindHost,
			cfg.Port,
			cfg.FrontendDistDir,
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
