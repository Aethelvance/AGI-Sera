package application

import (
	"context"
	"fmt"
	"log"
	"strings"

	"agi-sera/backend/internal/conversation/domain"
)

// GameRoutingDecision is the code-owned policy output controlling what game prompt
// instructions and tools Sera sees on a given turn.
type GameRoutingDecision struct {
	InjectGamePrompt         bool
	InjectMusicPrompt        bool
	VoiceImitationPrompt     string
	AllowStartGameTool       bool
	AllowStopGameTool        bool
	AllowLeaderboardTool     bool
	AllowMusicTools          bool
	AllowCameraTool          bool
	AllowStartVoiceImitation bool
	AllowResetVoice          bool
	Verdict                  domain.GameRouteVerdict
}

var (
	voiceImitationStartPhrases = []string{
		" imita mi voz ", " imitar mi voz ", " imita la voz ", " imitar la voz ",
		" imita a ", " imitar a ", " imitate ", " imita mi ", " imitar mi ",
		" clona mi voz ", " clonar mi voz ", " clona la voz ", " clonar la voz ",
		" habla como yo ", " hablar como yo ", " habla como mi amigo ", " habla como mi amiga ",
		" habla igual que yo ", " copia mi voz ", " copiar mi voz ", " imitame ",
		" quiero que me imites ", " puedes imitar ", " sabes imitar ", " imita nuestra voz ",
	}
	voiceImitationNameCues = []string{
		" me llamo ", " soy ", " mi nombre es ", " se llama ", " ponle ", " llamalo ", " llamala ",
		" imita a ", " imitar a ", " voz de ", " como mi amigo ", " como mi amiga ",
		" a mi mismo ", " a mi misma ",
	}
	voiceAssistantAskedNameCues = []string{
		" imitar ", " imite ", " imitarte ", " imitacion ", " clonar ", " tu voz ", " su voz ", " cuenta regresiva ",
	}
	voiceAssistantAskWhoOrNameCues = []string{
		" nombre ", " llamas ", " llama ", " apodo ", " a quien ", " de quien ", " quien quieres ", " quien te ",
	}
	voiceResetPhrases = []string{
		" voz normal ", " tu voz normal ", " regresa a tu voz ", " regresar a tu voz ",
		" vuelve a tu voz ", " volver a tu voz ", " vuelve a ser sera ", " volver a ser sera ",
		" quita la imitacion ", " quitar la imitacion ", " deja de imitar ", " dejar de imitar ",
		" deja de imitarme ", " ya no imites ", " ya no me imites ",
		" tu voz original ", " tu propia voz ", " habla normal ", " habla como antes ",
		" habla como tu ", " se tu misma ", " vuelve a hablar normal ", " regresa a hablar normal ",
		" cambia a tu voz ", " pon tu voz ", " usa tu voz ", " quiero tu voz ", " vuelve a la normal ",
	}
	voiceResetAffirmativeCues = []string{
		" si ", " sip ", " dale ", " porfa ", " por favor ", " claro ", " vale ", " bueno ",
		" ok ", " okay ", " regresa ", " vuelve ", " mejor si ", " cambiala ",
	}
	voiceKeepImitationCues = []string{
		" quedate asi ", " sigue asi ", " habla asi ", " dejala asi ", " dejalo asi ",
		" me gusta asi ", " no regreses ", " no vuelvas ", " no cambies ", " asi esta bien ",
		" asi esta genial ", " no quiero que regreses ", " no quiero que vuelvas ",
	}
)

// resolveVoiceImitationRouting fuses JEV System One's calibrated semantic probabilities with
// deterministic ASR-typo & safety rules so:
//   - normal chat pays ZERO extra prompt tokens and exposes ZERO voice tools,
//   - Spanish STT slips ("imitate vos") and free phrasing ("¿A quién?" -> "A mí mismo, Luis") work seamlessly,
//   - fast non-reasoning models cannot invent fake names OR accidentally reset an active cloned voice.
func resolveVoiceImitationRouting(
	userMessage string,
	lastAssistantMessage string,
	activeImitatedName string,
	proactiveTrigger string,
	verdict domain.GameRouteVerdict,
) (promptBlock string, wantsImitation bool, allowStart bool, allowReset bool) {
	trigger := strings.TrimSpace(proactiveTrigger)
	if trigger != "" {
		return "", false, false, false
	}

	normUser := normalizeSpanishForIntent(userMessage)
	normLast := normalizeSpanishForIntent(lastAssistantMessage)
	declined := containsAnyPhrase(normUser, fallbackDeclinePhrases)
	activeName := strings.TrimSpace(activeImitatedName)

	explicitStart := containsAnyPhrase(normUser, voiceImitationStartPhrases)
	explicitReset := containsAnyPhrase(normUser, voiceResetPhrases)
	keepImitation := containsAnyPhrase(normUser, voiceKeepImitationCues)

	assistantAskedName := containsAnyPhrase(normLast, voiceAssistantAskWhoOrNameCues) &&
		containsAnyPhrase(normLast, voiceAssistantAskedNameCues)
	wordCount := len(strings.Fields(normUser))
	replyingWithName := assistantAskedName && !declined && wordCount >= 1 && wordCount <= 8 && !explicitReset

	assistantAskedToReset := containsAnyPhrase(normLast, []string{
		" voz normal ", " regrese a mi voz ", " vuelva a mi voz ", " regresar a mi voz ", " volver a mi voz ",
	})
	confirmedResetAfterAsk := activeName != "" &&
		assistantAskedToReset &&
		!keepImitation &&
		!declined &&
		wordCount >= 1 && wordCount <= 7 &&
		containsAnyPhrase(normUser, voiceResetAffirmativeCues)

	jevWantsImitation := verdict.WantsVoiceImitation >= 0.58
	jevHasName := verdict.HasImitationName >= 0.58
	jevWantsReset := verdict.WantsVoiceReset >= 0.72

	// If an imitation is ALREADY active, only start a brand-new imitation if the user explicitly asks
	// for it (prevents stale recent_turns context from re-triggering a second recording right after reveal).
	if activeName != "" {
		wantsImitation = !declined && !explicitReset && explicitStart
	} else {
		wantsImitation = !declined && !explicitReset && (jevWantsImitation || explicitStart || replyingWithName)
	}
	hasName := jevHasName || replyingWithName || (explicitStart && containsAnyPhrase(normUser, voiceImitationNameCues))

	var blocks []string
	if activeName != "" {
		if !keepImitation && (explicitReset || confirmedResetAfterAsk || jevWantsReset) {
			allowReset = true
			blocks = append(blocks, fmt.Sprintf(
				"Imitación de voz activa (%s): el usuario pidió regresar a tu voz normal. Llama inmediatamente a reset_voice() y responde ya con tu voz normal.",
				activeName,
			))
		} else {
			blocks = append(blocks, fmt.Sprintf(
				"Imitación de voz activa: estás hablando con la voz clonada temporal de %s. Sigue charlando y cumpliendo lo que pida usando esa voz normalmente (NO cambies de voz).",
				activeName,
			))
		}
	} else if explicitReset {
		allowReset = true
	}

	if wantsImitation {
		if hasName {
			allowStart = true
			blocks = append(blocks,
				"Imitación de voz en vivo (7 segundos): SÍ tienes la herramienta real start_voice_imitation(name) disponible en este turno y el usuario ya dio el nombre. Llama inmediatamente a start_voice_imitation(name) usando ese nombre exacto (nunca lo inventes) y dile con entusiasmo en 1 o 2 frases cortas que apenas empiece la cuenta regresiva en tus partículas hable seguido durante siete segundos para que puedas imitar su voz.",
			)
		} else {
			blocks = append(blocks,
				"Imitación de voz en vivo (7 segundos): SÍ puedes imitar su voz en vivo, pero el usuario AÚN NO te ha dado un nombre. Pregúntale primero con chispa cómo se llama o qué nombre le ponemos para imitar su voz antes de iniciar la cuenta regresiva de siete segundos (NO digas que no puedes clonar su voz, ni digas que la cuenta regresiva ya empezó todavía).",
			)
		}
	}

	return strings.Join(blocks, "\n"), wantsImitation, allowStart, allowReset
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
	if trigger == "voice_imitation_ready" || trigger == "voice_imitation_failed" || trigger == "lyrics_ready" {
		return GameRoutingDecision{
			Verdict: domain.GameRouteVerdict{Source: "deterministic:" + trigger},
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
	voicePrompt, wantsVoiceImitation, allowVoiceStart, allowVoiceReset := resolveVoiceImitationRouting(
		input.UserMessage,
		input.LastAssistantMessage,
		input.ActiveImitatedVoiceName,
		proactiveTrigger,
		verdict,
	)

	if input.GameCurrentlyActive {
		allowStop := verdict.WantsToStopGame >= 0.86 || (verdict.WantsToStopGame >= 0.65 && ExplicitStopGameIntent(input.UserMessage))
		log.Printf("[game-router] active_game=%s source=%s latency=%dms stop=%.2f music=%.2f cam=%.2f vReset=%.2f allowStop=%v allowMusic=%v allowCam=%v allowVReset=%v",
			input.ActiveGameID, verdict.Source, verdict.LatencyMs, verdict.WantsToStopGame, verdict.WantsMusicControl, verdict.WantsCameraControl, verdict.WantsVoiceReset, allowStop, allowMusic, allowCamera, allowVoiceReset)
		return GameRoutingDecision{
			InjectGamePrompt:     true,
			InjectMusicPrompt:    allowMusic,
			VoiceImitationPrompt: voicePrompt,
			AllowStopGameTool:    allowStop,
			AllowMusicTools:      allowMusic,
			AllowCameraTool:      allowCamera,
			AllowResetVoice:      allowVoiceReset,
			Verdict:              verdict,
		}
	}

	// Idle chat: only inject game arcade context when JEV (or fallback) says the turn is game-related.
	// Only expose start_swarm_game once BOTH a specific game AND a player name have been provided
	// so fast non-reasoning models can never hallucinate fake names (e.g. "Alex") or guess the game.
	normUser := normalizeSpanishForIntent(input.UserMessage)
	declined := containsAnyPhrase(normUser, fallbackDeclinePhrases)
	explicitLeaderboard := containsAnyPhrase(normUser, fallbackLeaderboardPhrases)

	hasName := strings.TrimSpace(input.KnownPlayerName) != "" || verdict.HasProvidedPlayerName >= 0.58
	startThreshold := 0.60
	if verdict.HasChosenGame >= 0.65 {
		startThreshold = 0.54
	}
	allowStart := !declined &&
		!wantsVoiceImitation &&
		verdict.WantsToStartGame >= startThreshold &&
		verdict.HasChosenGame >= 0.58 &&
		hasName
	allowLeaderboard := verdict.WantsToCheckLeaderboard >= 0.42 || (explicitLeaderboard && !wantsVoiceImitation)
	injectPrompt := !wantsVoiceImitation && (allowStart || allowLeaderboard || verdict.IsGameRelated >= 0.55 || (!declined && verdict.WantsToStartGame >= 0.55))

	log.Printf("[game-router] idle source=%s latency=%dms related=%.2f start=%.2f game=%.2f name=%.2f lb=%.2f music=%.2f cam=%.2f vImit=%.2f vName=%.2f vReset=%.2f inject=%v allowStart=%v allowLb=%v allowMusic=%v allowCam=%v allowVStart=%v allowVReset=%v",
		verdict.Source, verdict.LatencyMs, verdict.IsGameRelated, verdict.WantsToStartGame,
		verdict.HasChosenGame, verdict.HasProvidedPlayerName, verdict.WantsToCheckLeaderboard, verdict.WantsMusicControl, verdict.WantsCameraControl,
		verdict.WantsVoiceImitation, verdict.HasImitationName, verdict.WantsVoiceReset,
		injectPrompt, allowStart, allowLeaderboard, allowMusic, allowCamera, allowVoiceStart, allowVoiceReset)

	return GameRoutingDecision{
		InjectGamePrompt:         injectPrompt,
		InjectMusicPrompt:        allowMusic,
		VoiceImitationPrompt:     voicePrompt,
		AllowStartGameTool:       allowStart,
		AllowLeaderboardTool:     allowLeaderboard,
		AllowMusicTools:          allowMusic,
		AllowCameraTool:          allowCamera,
		AllowStartVoiceImitation: allowVoiceStart,
		AllowResetVoice:          allowVoiceReset,
		Verdict:                  verdict,
	}
}
