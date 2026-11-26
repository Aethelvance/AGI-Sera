package application

import (
	"context"
	"log"
	"strings"

	"agi-sera/backend/internal/conversation/domain"
)

// GameRoutingDecision is the code-owned policy output controlling what game prompt
// instructions and tools Sera sees on a given turn.
type GameRoutingDecision struct {
	InjectGamePrompt     bool
	InjectMusicPrompt    bool
	AllowStartGameTool   bool
	AllowStopGameTool    bool
	AllowLeaderboardTool bool
	AllowMusicTools      bool
	AllowCameraTool      bool
	Verdict              domain.GameRouteVerdict
}

var (
	fallbackGameStartPhrases = []string{
		" jugar ", " juguemos ", " juego ", " juegos ", " naves ", " navecitas ",
		" pong ", " ping pong ", " pelotita ", " tanque ", " tanques ", " tank ", " battle city ",
		" reto ", " revancha ", " otra partida ", " nueva partida ", " iniciar juego ",
		" arranca el juego ", " empecemos a jugar ",
	}
	fallbackLeaderboardPhrases = []string{
		" ranking ", " tabla ", " clasificacion ", " puntaje ", " puntajes ",
		" record ", " primer puesto ", " quien va primero ", " mejores puntajes ",
	}
	fallbackAssistantGameInvitePhrases = []string{
		" jugar ", " juego ", " naves ", " pong ", " tanque ", " tanques ", " tank ",
		" reto ", " revancha ", " tabla de clasificacion ", " nombre ", " apodo ", " prefieres jugar ",
	}
	fallbackDeclinePhrases = []string{
		" no quiero ", " ahora no ", " luego ", " despues ", " paso ", " mejor no ", " no gracias ",
	}
	fallbackMusicPhrases = []string{
		" musica ", " cancion ", " canciones ", " rola ", " temazo ", " pista ", " soundtrack ",
		" playlist ", " ponme ", " pon algo de ", " pon una ", " reproduce ", " reproducir ",
		" modo musica ", " modo fiesta ", " fiesta ", " karaoke ", " pon fiesta ", " activa fiesta ",
		" pausa la musica ", " pausar la musica ", " quita la musica ",
		" apaga la musica ", " sigue la musica ", " reanuda la musica ", " siguiente cancion ",
		" cambia la musica ", " cambia de cancion ", " sube el volumen ", " baja el volumen ",
		" subir volumen ", " bajar volumen ", " lofi ", " lo fi ", " synthwave ", " ambient ",
		" biblioteca musical ", " lista de musica ",
	}
	fallbackCameraPhrases = []string{
		" abre la camara ", " abrir la camara ", " muestra la camara ", " muestrame la camara ",
		" quiero verme ", " verme en camara ", " ver mi camara ", " pon la camara ",
		" oculta la camara ", " ocultar la camara ", " esconde la camara ", " cierra la camara ",
		" cerrar la camara ", " quita la camara ", " apaga la camara ", " apagar la camara ",
		" enciende la camara ", " prende la camara ", " activa la camara ",
	}
)

// FallbackGameIntentVerdict provides deterministic routing when JEV System One is
// unavailable, unconfigured, or times out—so Sera can still launch games on explicit
// requests without misfiring during casual greetings/introductions.
func FallbackGameIntentVerdict(input domain.GameRouteInput, reason string) domain.GameRouteVerdict {
	normUser := normalizeSpanishForIntent(input.UserMessage)
	normLast := normalizeSpanishForIntent(input.LastAssistantMessage)

	v := domain.GameRouteVerdict{
		Source: "fallback:" + reason,
	}

	if containsAnyPhrase(normUser, fallbackMusicPhrases) {
		v.WantsMusicControl = 0.92
	}
	if containsAnyPhrase(normUser, fallbackCameraPhrases) {
		v.WantsCameraControl = 0.92
	}

	if input.GameCurrentlyActive {
		v.IsGameRelated = 1.0
		if ExplicitStopGameIntent(input.UserMessage) {
			v.WantsToStopGame = 0.95
		}
		return v
	}

	declined := containsAnyPhrase(normUser, fallbackDeclinePhrases)
	explicitGame := containsAnyPhrase(normUser, fallbackGameStartPhrases)
	explicitLeaderboard := containsAnyPhrase(normUser, fallbackLeaderboardPhrases)
	assistantInvited := containsAnyPhrase(normLast, fallbackAssistantGameInvitePhrases)

	wordCount := len(strings.Fields(normUser))
	replyingToInvite := assistantInvited && !declined && (wordCount <= 6 || strings.Contains(normUser, " si ") || strings.Contains(normUser, " dale ") || strings.Contains(normUser, " soy ") || strings.Contains(normUser, " me llamo "))

	if explicitLeaderboard {
		v.IsGameRelated = 0.9
		v.WantsToCheckLeaderboard = 0.9
	}
	if (explicitGame && !declined) || replyingToInvite {
		v.IsGameRelated = 0.92
		v.WantsToStartGame = 0.88
		// Inspect combined user turns for explicit game choice & player name
		var combined strings.Builder
		for _, m := range input.RecentTurns {
			if m.Role == domain.RoleUser {
				combined.WriteString(" ")
				combined.WriteString(m.Text)
			}
		}
		combined.WriteString(" ")
		combined.WriteString(input.UserMessage)
		normAll := normalizeSpanishForIntent(combined.String())

		if containsAnyPhrase(normAll, []string{" naves ", " navecitas ", " pong ", " ping pong ", " pelotita ", " tanque ", " tanques ", " tank ", " battle city "}) {
			v.HasChosenGame = 0.9
		}
		if strings.TrimSpace(input.KnownPlayerName) != "" ||
			containsAnyPhrase(normAll, []string{" me llamo ", " soy ", " mi nombre es ", " ponme "}) ||
			(containsAnyPhrase(normLast, []string{" nombre ", " apodo ", " llamas "}) && wordCount <= 4) {
			v.HasProvidedPlayerName = 0.9
		}
	}

	return v
}

func containsAnyPhrase(normalized string, phrases []string) bool {
	for _, p := range phrases {
		if strings.Contains(normalized, p) {
			return true
		}
	}
	return false
}

func resolveGameRouting(
	ctx context.Context,
	router domain.GameRouterPort,
	input domain.GameRouteInput,
	proactiveTrigger string,
) GameRoutingDecision {
	trigger := strings.TrimSpace(proactiveTrigger)
	if trigger == "game_over" || trigger == "game_callout" {
		return GameRoutingDecision{
			InjectGamePrompt: true,
			Verdict:          domain.GameRouteVerdict{Source: "deterministic:" + trigger, IsGameRelated: 1.0},
		}
	}
	if trigger == "dj_listen_prompt" {
		return GameRoutingDecision{
			InjectMusicPrompt: true,
			Verdict:           domain.GameRouteVerdict{Source: "deterministic:dj_listen_prompt", WantsMusicControl: 1.0},
		}
	}
	if trigger == "dj_banter" || trigger == "dj_skip_rescue" {
		return GameRoutingDecision{
			InjectMusicPrompt: true,
			AllowMusicTools:   true,
			Verdict:           domain.GameRouteVerdict{Source: "deterministic:" + trigger, WantsMusicControl: 1.0},
		}
	}
	if trigger == "approach_callout" || trigger == "silent_stare_tease" {
		return GameRoutingDecision{
			InjectGamePrompt: true,
			Verdict:          domain.GameRouteVerdict{Source: "deterministic:proactive", IsGameRelated: 1.0},
		}
	}

	var verdict domain.GameRouteVerdict
	if router != nil {
		jevVerdict, err := router.RouteGameIntent(ctx, input)
		if err != nil {
			verdict = FallbackGameIntentVerdict(input, jevVerdict.Source)
			log.Printf("[game-router] jev_fallback err=%v source=%s related=%.2f start=%.2f lb=%.2f stop=%.2f",
				err, verdict.Source, verdict.IsGameRelated, verdict.WantsToStartGame, verdict.WantsToCheckLeaderboard, verdict.WantsToStopGame)
		} else {
			verdict = jevVerdict
		}
	} else {
		verdict = FallbackGameIntentVerdict(input, "no_router")
	}

	// Code owns all gating thresholds and safety vetoes:
	allowMusic := verdict.WantsMusicControl >= 0.56
	allowCamera := verdict.WantsCameraControl >= 0.58

	if input.GameCurrentlyActive {
		allowStop := verdict.WantsToStopGame >= 0.86 || (verdict.WantsToStopGame >= 0.65 && ExplicitStopGameIntent(input.UserMessage))
		log.Printf("[game-router] active_game=%s source=%s latency=%dms stop=%.2f music=%.2f cam=%.2f allowStop=%v allowMusic=%v allowCam=%v",
			input.ActiveGameID, verdict.Source, verdict.LatencyMs, verdict.WantsToStopGame, verdict.WantsMusicControl, verdict.WantsCameraControl, allowStop, allowMusic, allowCamera)
		return GameRoutingDecision{
			InjectGamePrompt:  true,
			InjectMusicPrompt: allowMusic,
			AllowStopGameTool: allowStop,
			AllowMusicTools:   allowMusic,
			AllowCameraTool:   allowCamera,
			Verdict:           verdict,
		}
	}

	// Idle chat: only inject game arcade context when JEV (or fallback) says the turn is game-related.
	// Only expose start_swarm_game once BOTH a specific game AND a player name have been provided
	// so fast non-reasoning models can never hallucinate fake names (e.g. "Alex") or guess the game.
	normUser := normalizeSpanishForIntent(input.UserMessage)
	declined := containsAnyPhrase(normUser, fallbackDeclinePhrases)

	hasName := strings.TrimSpace(input.KnownPlayerName) != "" || verdict.HasProvidedPlayerName >= 0.58
	allowStart := !declined &&
		verdict.WantsToStartGame >= 0.60 &&
		verdict.HasChosenGame >= 0.58 &&
		hasName
	allowLeaderboard := verdict.WantsToCheckLeaderboard >= 0.58
	injectPrompt := allowStart || allowLeaderboard || verdict.IsGameRelated >= 0.55 || (!declined && verdict.WantsToStartGame >= 0.55)

	log.Printf("[game-router] idle source=%s latency=%dms related=%.2f start=%.2f game=%.2f name=%.2f lb=%.2f music=%.2f cam=%.2f inject=%v allowStart=%v allowLb=%v allowMusic=%v allowCam=%v",
		verdict.Source, verdict.LatencyMs, verdict.IsGameRelated, verdict.WantsToStartGame,
		verdict.HasChosenGame, verdict.HasProvidedPlayerName, verdict.WantsToCheckLeaderboard, verdict.WantsMusicControl, verdict.WantsCameraControl,
		injectPrompt, allowStart, allowLeaderboard, allowMusic, allowCamera)

	return GameRoutingDecision{
		InjectGamePrompt:     injectPrompt,
		InjectMusicPrompt:    allowMusic,
		AllowStartGameTool:   allowStart,
		AllowLeaderboardTool: allowLeaderboard,
		AllowMusicTools:      allowMusic,
		AllowCameraTool:      allowCamera,
		Verdict:              verdict,
	}
}
