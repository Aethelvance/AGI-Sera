package application

import (
	"context"
	"errors"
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
	includeGamePrompt bool,
	_ bool,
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
