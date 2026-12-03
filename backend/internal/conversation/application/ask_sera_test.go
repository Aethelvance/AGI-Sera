package application

import (
	"context"
	"errors"
	"strings"
	"testing"

	"agi-sera/backend/internal/conversation/domain"
)

type fakeLLM struct {
	tokens          []string
	actions         []domain.ClientAction
	seenTools       *[]string
	seenGame        *domain.LiveGameState
	seenGamePrompt  *bool
}

func (f fakeLLM) StreamReply(
	_ context.Context,
	_ domain.Prompt,
	_ []domain.HistoryMessage,
	_ domain.VisualAwareness,
	_ domain.SessionMoodSnapshot,
	gameState domain.LiveGameState,
	_ bool,
	includeGamePrompt bool,
	_ bool,
	_ string,
	tools domain.ToolExecutorPort,
	onToken func(delta string) error,
	onAction func(action domain.ClientAction) error,
) error {
	if f.seenGame != nil {
		*f.seenGame = gameState
	}
	if f.seenGamePrompt != nil {
		*f.seenGamePrompt = includeGamePrompt
	}
	if f.seenTools != nil && tools != nil {
		var names []string
		for _, d := range tools.Definitions() {
			names = append(names, d.Name)
		}
		*f.seenTools = names
	}
	for _, action := range f.actions {
		if err := onAction(action); err != nil {
			return err
		}
	}
	for _, tok := range f.tokens {
		if err := onToken(tok); err != nil {
			return err
		}
	}
	return nil
}

type fakeTTS struct{}

func (fakeTTS) Synthesize(_ context.Context, text string, opts domain.SpeechOptions) (domain.SynthesizeResult, error) {
	return domain.SynthesizeResult{
		Wav:     []byte("WAV:" + text),
		SynthMs: 120,
		VoiceID: opts.Voice,
	}, nil
}

func (fakeTTS) SynthesizeStream(
	_ context.Context,
	text string,
	opts domain.SpeechOptions,
	onChunk func(chunk domain.AudioChunk) error,
) error {
	if err := onChunk(domain.AudioChunk{Wav: []byte("C0:" + text), SynthMs: 110, VoiceID: opts.Voice, IsFinal: false}); err != nil {
		return err
	}
	return onChunk(domain.AudioChunk{Wav: []byte("C1:" + text), SynthMs: 220, VoiceID: opts.Voice, IsFinal: true})
}

func (fakeTTS) HealthCheck(_ context.Context) error { return nil }

type fakeTools struct{}

func (fakeTools) Definitions() []domain.ToolDefinition {
	return []domain.ToolDefinition{
		{Name: "start_swarm_game"},
		{Name: "stop_swarm_game"},
		{Name: "get_leaderboard"},
	}
}

func (fakeTools) Execute(_ context.Context, call domain.ToolCall) (domain.ToolExecutionResult, error) {
	return domain.ToolExecutionResult{ToolCallID: call.ID, Name: call.Name, OutputJSON: `{"ok":true}`}, nil
}

type fakeLeaderboardProvider struct{}

func (fakeLeaderboardProvider) TopStandings(_ context.Context, _ string, _ int) []domain.LeaderboardEntrySummary {
	return []domain.LeaderboardEntrySummary{
		{PlayerName: "Luis", Score: 5470, Wave: 4},
	}
}

type fakeGameRouter struct {
	verdict domain.GameRouteVerdict
	err     error
}

func (f fakeGameRouter) RouteGameIntent(_ context.Context, _ domain.GameRouteInput) (domain.GameRouteVerdict, error) {
	return f.verdict, f.err
}

func TestAskSeraUseCaseEmitsOrderedStreamingChunks(t *testing.T) {
	uc := NewAskSeraUseCase(
		fakeLLM{
			tokens: []string{"Hola ", "mundo. ", "¿Todo ", "bien?"},
			actions: []domain.ClientAction{
				{Type: "start_swarm_game", Payload: map[string]any{"gameId": "neon_pong", "playerName": "Luis"}},
			},
		},
		fakeTTS{},
		domain.SpeechOptions{Voice: "hutao_p6", Lang: "es", Speed: 1.0},
		nil,
		nil,
		nil,
		nil,
	)

	var events []domain.StreamEvent
	err := uc.Execute(context.Background(), AskSeraInput{Prompt: "Hola"}, func(ev domain.StreamEvent) error {
		events = append(events, ev)
		return nil
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if events[0].Type != domain.EventThinking {
		t.Errorf("first event = %s, want thinking", events[0].Type)
	}
	if events[1].Type != domain.EventAction || events[1].Action == nil || events[1].Action.Type != "start_swarm_game" {
		t.Errorf("second event = %+v, want start_swarm_game action", events[1])
	}
	last := events[len(events)-1]
	if last.Type != domain.EventDone || last.FullText != "Hola mundo. ¿Todo bien?" {
		t.Errorf("last event = %+v", last)
	}
}

func TestAskSeraJevGatesCasualIntroVsGameStartAndFallsBackCleanly(t *testing.T) {
	var seenTools []string
	var seenPrompt bool

	// 1. JEV says casual greeting ("Hola soy Luis") is NOT game related -> 0 tools & no game prompt!
	ucCasual := NewAskSeraUseCase(
		fakeLLM{tokens: []string{"Hola Luis."}, seenTools: &seenTools, seenGamePrompt: &seenPrompt},
		fakeTTS{},
		domain.SpeechOptions{Voice: "hutao_p6", Lang: "es", Speed: 1.0},
		nil,
		fakeTools{},
		fakeLeaderboardProvider{},
		fakeGameRouter{verdict: domain.GameRouteVerdict{IsGameRelated: 0.04, WantsToStartGame: 0.02, Source: "jev"}},
	)
	if err := ucCasual.Execute(context.Background(), AskSeraInput{Prompt: "Hola soy Luis, ¿cómo estás?"}, func(_ domain.StreamEvent) error { return nil }); err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if seenPrompt || len(seenTools) != 0 {
		t.Fatalf("casual greeting must not inject game prompt or tools: prompt=%v tools=%v", seenPrompt, seenTools)
	}

	// 2. User wants to play generically without choosing game/name -> injects game prompt, 0 tools (cannot invent "Alex"!)
	seenTools = nil
	seenPrompt = false
	ucGeneric := NewAskSeraUseCase(
		fakeLLM{tokens: []string{"¿Prefieres Naves o Pong? ¿Y cómo te llamas?"}, seenTools: &seenTools, seenGamePrompt: &seenPrompt},
		fakeTTS{},
		domain.SpeechOptions{Voice: "hutao_p6", Lang: "es", Speed: 1.0},
		nil,
		fakeTools{},
		fakeLeaderboardProvider{},
		fakeGameRouter{verdict: domain.GameRouteVerdict{IsGameRelated: 0.97, WantsToStartGame: 0.92, HasChosenGame: 0.04, HasProvidedPlayerName: 0.02, Source: "jev"}},
	)
	if err := ucGeneric.Execute(context.Background(), AskSeraInput{Prompt: "Quiero jugar algo contigo"}, func(_ domain.StreamEvent) error { return nil }); err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if !seenPrompt || len(seenTools) != 0 {
		t.Fatalf("generic play request must inject game prompt but expose 0 tools until game+name are known: prompt=%v tools=%v", seenPrompt, seenTools)
	}

	// 3. If JEV FAILS (network error), deterministic fallback still lets explicit "quiero jugar pong, soy Luis" launch cleanly!
	seenTools = nil
	seenPrompt = false
	ucFallback := NewAskSeraUseCase(
		fakeLLM{tokens: []string{"¡Vamos a Pong!"}, seenTools: &seenTools, seenGamePrompt: &seenPrompt},
		fakeTTS{},
		domain.SpeechOptions{Voice: "hutao_p6", Lang: "es", Speed: 1.0},
		nil,
		fakeTools{},
		fakeLeaderboardProvider{},
		fakeGameRouter{verdict: domain.GameRouteVerdict{Source: "error:Transport"}, err: errors.New("timeout")},
	)
	if err := ucFallback.Execute(context.Background(), AskSeraInput{Prompt: "Quiero jugar pong, soy Luis"}, func(_ domain.StreamEvent) error { return nil }); err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if !seenPrompt || len(seenTools) != 1 || seenTools[0] != "start_swarm_game" {
		t.Fatalf("fallback on explicit game+name request must inject game prompt & start tool: prompt=%v tools=%v", seenPrompt, seenTools)
	}

	// 3. Mid-game dramatic joke with JEV failing -> 0 tools (never stops game!)
	seenTools = nil
	liveState := &domain.LiveGameState{Active: true, GameID: "neon_pong", Phase: "playing", PlayerName: "Luis", Score: 900, Wave: 2, Lives: 2, MaxLives: 3}
	if err := ucFallback.Execute(context.Background(), AskSeraInput{Prompt: "Sera, me voy a morir", GameState: liveState}, func(_ domain.StreamEvent) error { return nil }); err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if len(seenTools) != 0 {
		t.Fatalf("mid-game joke must expose 0 tools, got %v", seenTools)
	}
}

type voiceCaptureTools struct{}

func (voiceCaptureTools) Definitions() []domain.ToolDefinition {
	return []domain.ToolDefinition{
		{Name: "start_voice_imitation"},
		{Name: "reset_voice"},
	}
}

func (voiceCaptureTools) Execute(_ context.Context, call domain.ToolCall) (domain.ToolExecutionResult, error) {
	return domain.ToolExecutionResult{ToolCallID: call.ID, Name: call.Name, OutputJSON: `{"ok":true}`}, nil
}

func TestVoiceImitationRoutingAndImmediateResetVoice(t *testing.T) {
	emptyVerdict := domain.GameRouteVerdict{}

	// 1. User says "imita mi voz" without a name -> prompt asks for name, start_voice_imitation NOT exposed yet
	promptNoName, wants1, allowStart, allowReset := resolveVoiceImitationRouting("Sera, imita mi voz", "", "", "", emptyVerdict)
	if promptNoName == "" || !wants1 || allowStart || allowReset {
		t.Fatalf("without name must ask first: promptEmpty=%v wants=%v allowStart=%v allowReset=%v", promptNoName == "", wants1, allowStart, allowReset)
	}

	// 1b. Spanish Whisper typo "A ver, Sera, Imitate vos" still triggers voice imitation cleanly!
	_, wantsTypo, _, _ := resolveVoiceImitationRouting("A ver, Sera, Imitate vos", "", "", "", emptyVerdict)
	if !wantsTypo {
		t.Fatalf("Whisper typo 'Imitate vos' must still trigger voice imitation")
	}

	// 2. User answers "A mí mismo, Luis" after Sera asked "¿A quién quieres que imite?" -> start_voice_imitation exposed!
	_, _, allowStartWho, _ := resolveVoiceImitationRouting("A mí mismo, Luis", "¿A quién quieres que imite primero?", "", "", emptyVerdict)
	if !allowStartWho {
		t.Fatalf("replying 'A mí mismo, Luis' after '¿A quién quieres que imite?' must expose start_voice_imitation")
	}

	// 2b. JEV remembers name from recent turns when user follows up with "Imítame, Sera" -> start_voice_imitation exposed!
	_, _, allowStartJev, _ := resolveVoiceImitationRouting("Imítame, Sera", "Genial", "", "", domain.GameRouteVerdict{
		WantsVoiceImitation: 0.94,
		HasImitationName:    0.92,
	})
	if !allowStartJev {
		t.Fatalf("JEV wants_voice_imitation + has_imitation_name must expose start_voice_imitation")
	}

	// 3. Casual chat has ZERO voice prompt bloat & ZERO voice tools
	casualPrompt, _, casualStart, casualReset := resolveVoiceImitationRouting("Hola, qué tal tu día?", "Todo bien por aquí", "", "", emptyVerdict)
	if casualPrompt != "" || casualStart || casualReset {
		t.Fatalf("casual chat must have zero voice prompt/tools: prompt=%q start=%v reset=%v", casualPrompt, casualStart, casualReset)
	}

	// 3b. Active imitation + normal request ("A ver Sera, di un poema") must NEVER expose reset_voice!
	_, _, _, poemReset := resolveVoiceImitationRouting(
		"A ver Sera, di un poema",
		"¡Ya soy Luis! ¿Qué te parece? ¿Sigo hablando así o quieres que regrese a mi voz normal?",
		"Luis",
		"",
		emptyVerdict,
	)
	if poemReset {
		t.Fatalf("normal prompt during active imitation must NOT expose reset_voice")
	}

	// 3c. Active imitation + "quédate así" must NOT expose reset_voice (even if JEV were noisy)!
	_, _, _, keepReset := resolveVoiceImitationRouting(
		"No, quédate así",
		"¡Ya soy Luis! ¿Quieres que regrese a mi voz normal?",
		"Luis",
		"",
		domain.GameRouteVerdict{WantsVoiceReset: 0.8},
	)
	if keepReset {
		t.Fatalf("explicit keep-imitation reply must NOT expose reset_voice")
	}

	// 3d. Active imitation + short "sí, porfa" right after Sera asked MUST expose reset_voice!
	_, _, _, confirmReset := resolveVoiceImitationRouting(
		"Sí, porfa",
		"¡Ya soy Luis! ¿Qué te parece? ¿Sigo hablando así o quieres que regrese a mi voz normal?",
		"Luis",
		"",
		emptyVerdict,
	)
	if !confirmReset {
		t.Fatalf("short affirmative reply after Sera asked to reset MUST expose reset_voice")
	}

	// 3e. Active imitation + explicit reset at any later turn MUST expose reset_voice!
	_, _, _, explicitReset := resolveVoiceImitationRouting(
		"Bueno ya deja de imitarme",
		"Aquí tienes tu poema...",
		"Luis",
		"",
		emptyVerdict,
	)
	if !explicitReset {
		t.Fatalf("explicit reset phrase must expose reset_voice")
	}

	// 3f. Voice imitation turn vetoes accidental game-start prompt injection (e.g. "A mí mismo, Luis")
	dec := resolveGameRouting(
		context.Background(),
		fakeGameRouter{verdict: domain.GameRouteVerdict{
			WantsToStartGame:      0.80,
			HasProvidedPlayerName: 0.97,
			WantsVoiceImitation:   0.94,
			HasImitationName:      0.95,
			Source:                "jev",
		}},
		domain.GameRouteInput{
			UserMessage:          "A mí mismo, Luis",
			LastAssistantMessage: "¿A quién quieres que imite?",
		},
		"",
	)
	if dec.InjectGamePrompt || dec.AllowStartGameTool || !dec.AllowStartVoiceImitation {
		t.Fatalf("voice imitation must veto game prompt & expose start_voice_imitation: %+v", dec)
	}

	// 3g. Explicit score question ("¿Cuál es el puntaje de Tank?") exposes get_leaderboard even if JEV is borderline (0.46)
	decLb := resolveGameRouting(
		context.Background(),
		fakeGameRouter{verdict: domain.GameRouteVerdict{
			IsGameRelated:           0.98,
			HasChosenGame:           0.99,
			WantsToCheckLeaderboard: 0.46,
			Source:                  "jev",
		}},
		domain.GameRouteInput{
			UserMessage: "Hola Sera, ¿Cuál es el puntaje de Tank?",
		},
		"",
	)
	if !decLb.AllowLeaderboardTool || !decLb.InjectGamePrompt {
		t.Fatalf("score question must expose get_leaderboard: %+v", decLb)
	}

	// 3h. While imitation is already active, a stray residual utterance ("¿Entendé?") must NOT re-trigger start_voice_imitation!
	_, _, strayStart, _ := resolveVoiceImitationRouting(
		"¿Entendé?",
		"¡Ya soy Luis el Pro!",
		"Luis el Pro",
		"",
		domain.GameRouteVerdict{WantsVoiceImitation: 0.92, HasImitationName: 0.98},
	)
	if strayStart {
		t.Fatalf("residual utterance while imitation is active must NOT re-trigger start_voice_imitation")
	}

	// 4. When voice_imitation_reset action fires during a turn, TTS immediately switches back to Sera's default voice!
	uc := NewAskSeraUseCase(
		fakeLLM{
			tokens:  []string{"Listo, ya volví a mi voz normal."},
			actions: []domain.ClientAction{{Type: "voice_imitation_reset"}},
		},
		fakeTTS{},
		domain.SpeechOptions{Voice: "hutao_jp_warm", Lang: "es", Speed: 1.0},
		nil,
		voiceCaptureTools{},
		nil,
		fakeGameRouter{verdict: domain.GameRouteVerdict{Source: "jev"}},
	)
	var audioVoiceIDs []string
	err := uc.Execute(context.Background(), AskSeraInput{
		Prompt:            "Sí, vuelve a tu voz normal",
		Voice:             "imitate_carlos_123",
		ImitatedVoiceName: "Carlos",
	}, func(ev domain.StreamEvent) error {
		if ev.Type == domain.EventAudio {
			audioVoiceIDs = append(audioVoiceIDs, ev.VoiceID)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if len(audioVoiceIDs) == 0 || audioVoiceIDs[0] != "hutao_jp_warm" {
		t.Fatalf("expected immediate fallback to hutao_jp_warm on reset_voice turn, got %v", audioVoiceIDs)
	}
}

func TestAskSeraRecordsAssistantTurnAndUnifiesProactiveDirectives(t *testing.T) {
	uc := NewAskSeraUseCase(
		fakeLLM{tokens: []string{"Ojo, ", "eso suena ", "bastante chévere."}},
		fakeTTS{},
		domain.SpeechOptions{Voice: "voz2_enhanced_v2", Lang: "es", Speed: 1.0},
		nil,
		nil,
		nil,
		nil,
	)

	var doneMood *domain.SessionMoodSnapshot
	err := uc.Execute(context.Background(), AskSeraInput{Prompt: "Mira esta idea"}, func(ev domain.StreamEvent) error {
		if ev.Type == domain.EventDone {
			doneMood = ev.Mood
		}
		return nil
	})
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if doneMood == nil || len(doneMood.RecentOpeners) != 1 || doneMood.RecentOpeners[0] != "ojo eso suena" {
		t.Fatalf("expected recorded assistant opener in done mood, got %+v", doneMood)
	}
	if len(doneMood.CooldownMarkers) < 2 {
		t.Fatalf("expected cooldown markers for 'ojo' and 'chévere', got %v", doneMood.CooldownMarkers)
	}

	// Ensure all proactive directives are aligned with the natural persona (zero legacy theatrical wording)
	hour := 14
	directives := []string{
		buildProactiveDirective("boot_greeting", nil, nil, nil, nil, nil, "", "", &hour),
		buildProactiveDirective("voice_imitation_ready", nil, nil, nil, nil, nil, "", "Luis", &hour),
		buildProactiveDirective("voice_imitation_failed", nil, nil, nil, nil, nil, "", "Luis", &hour),
		buildProactiveDirective("lyrics_ready", nil, nil, nil, nil, nil, "Song", "", &hour),
		buildProactiveDirective("approach_callout", nil, nil, nil, nil, nil, "", "", &hour),
		buildProactiveDirective("silent_stare_tease", nil, nil, nil, nil, nil, "", "", &hour),
		buildProactiveDirective("game_callout", nil, &domain.GameCalloutContext{GameID: "space_shooter", Event: "life_lost", PlayerName: "Luis", Lives: 2, MaxLives: 3}, nil, nil, nil, "", "", &hour),
		buildProactiveDirective("dj_listen_prompt", nil, nil, &domain.DJContext{CurrentTrackTitle: "Track"}, nil, nil, "", "", &hour),
		buildProactiveDirective("dj_banter", nil, nil, &domain.DJContext{CurrentVibe: "chill"}, nil, nil, "", "", &hour),
		buildProactiveDirective("game_over", &domain.GameOverContext{GameID: "neon_pong", PlayerName: "Luis", Score: 1200, Rank: 1, TotalPlayers: 3}, nil, nil, nil, nil, "", "", &hour),
	}
	legacyWords := []string{"coqueta", "coqueto", "rebelde", "picante", "descarada", "picadísima", "con chispa", "picardía"}
	for i, d := range directives {
		if strings.TrimSpace(d) == "" {
			t.Fatalf("directive %d is empty", i)
		}
		lower := strings.ToLower(d)
		for _, w := range legacyWords {
			if strings.Contains(lower, w) {
				t.Errorf("directive %d still contains legacy term %q: %s", i, w, d)
			}
		}
	}
}

func TestJEVRoutesTechSelfKnowledgeWithDeterministicFallback(t *testing.T) {
	// 1. JEV understands indirect natural phrasing even without explicit keywords
	decJEV := resolveGameRouting(
		context.Background(),
		fakeGameRouter{verdict: domain.GameRouteVerdict{AsksTechKnowledge: 0.91, Source: "jev"}},
		domain.GameRouteInput{UserMessage: "¿Y todo esto corre en tu compu o en la nube?"},
		"",
	)
	if !decJEV.InjectTechPrompt {
		t.Fatalf("expected JEV AsksTechKnowledge=0.91 to inject tech prompt: %+v", decJEV)
	}

	// 2. JEV suppresses tech prompt on casual voice compliments
	decCasual := resolveGameRouting(
		context.Background(),
		fakeGameRouter{verdict: domain.GameRouteVerdict{AsksTechKnowledge: 0.04, Source: "jev"}},
		domain.GameRouteInput{UserMessage: "Te quedó bien chévere tu voz nueva"},
		"",
	)
	if decCasual.InjectTechPrompt {
		t.Fatalf("expected JEV AsksTechKnowledge=0.04 to keep tech prompt off: %+v", decCasual)
	}

	// 3. When JEV fails/times out, deterministic fallback still catches Whisper typos ("tecnológías")
	decFallback := resolveGameRouting(
		context.Background(),
		fakeGameRouter{verdict: domain.GameRouteVerdict{Source: "error:Transport"}, err: errors.New("timeout")},
		domain.GameRouteInput{UserMessage: "O sea, ¿qué tecnológías usas tú, Sera?"},
		"",
	)
	if !decFallback.InjectTechPrompt {
		t.Fatalf("expected deterministic fallback to inject tech prompt on Whisper typo: %+v", decFallback)
	}
}
