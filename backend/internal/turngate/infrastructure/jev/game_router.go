package jev

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	convdomain "agi-sera/backend/internal/conversation/domain"
)

// RouteGameIntent calls JEV System One in one calibrated noul fan-out round-trip
// to decide whether game instructions and game tools should be exposed to Sera.
func (c *Client) RouteGameIntent(
	ctx context.Context,
	input convdomain.GameRouteInput,
) (convdomain.GameRouteVerdict, error) {
	started := time.Now()
	if !c.Configured() {
		return convdomain.GameRouteVerdict{Source: "error:Unconfigured"}, errors.New("TYPESAFE_API_KEY not configured")
	}

	recent := make([]string, 0, 10)
	startIdx := 0
	if len(input.RecentTurns) > 10 {
		startIdx = len(input.RecentTurns) - 10
	}
	for _, msg := range input.RecentTurns[startIdx:] {
		txt := truncate(msg.Text, 160)
		if txt != "" {
			recent = append(recent, fmt.Sprintf("%s: %s", msg.Role, txt))
		}
	}

	state := map[string]any{
		"user_message":               truncate(input.UserMessage, 280),
		"last_assistant_message":     truncate(input.LastAssistantMessage, 280),
		"recent_turns":               recent,
		"known_player_name":          truncate(input.KnownPlayerName, 40),
		"game_currently_active":      input.GameCurrentlyActive,
		"active_game_id":             input.ActiveGameID,
		"active_imitated_voice_name": truncate(input.ActiveImitatedVoiceName, 40),
	}

	questions := map[string]questionDef{
		"is_game_related": {
			Type:         "noul",
			Instructions: "Considering `user_message`, `last_assistant_message`, and `recent_turns`, judge whether this turn is about playing Sera's interactive arcade games (Spaceships / Naves, Survival Pong, or Tank 1990 / Tanques), choosing a game, accepting a challenge, giving a player name to start a game, or asking about game rules/rankings.",
			Criteria: map[string]string{
				"true":  "Mentions playing/games/naves/pong/tanques/tank/reto/revancha/ranking/puntaje, OR accepts/replies with a name/game choice directly after Sera invited them to play or asked their name for a game.",
				"false": "Normal casual greeting, self-introduction ('hola soy Luis, qué tal'), general question, or unrelated conversation with no game context.",
			},
		},
		"wants_to_start_game": {
			Type:         "noul",
			Instructions: "Judge whether the user clearly intends to start or enter a game session right now (e.g. explicitly asking to play a game, accepting Sera's game challenge, selecting Naves, Pong, or Tanques, or supplying their player name right after Sera asked for it to start the game). Do NOT mark true for casual introductions or when the user declines ('no', 'luego', 'ahora no').",
			Criteria: map[string]string{
				"true":  "User wants to play now, accepts a challenge, selects a game, or provides their name directly in response to Sera's pre-game setup.",
				"false": "User is just chatting, greeting, introducing themselves outside a game setup, asking general info, or declining to play.",
			},
		},
		"has_chosen_game": {
			Type:         "noul",
			Instructions: "Looking across `user_message` and `recent_turns`, judge whether the user has ALREADY chosen a specific game among Spaceships (Naves / Navecitas), Survival Pong (Pong / Pelotita), or Tank 1990 (Tanques / Tank / Battle City). Saying only 'quiero jugar algo' or 'juguemos' without picking a specific game is FALSE.",
			Criteria: map[string]string{
				"true":  "A specific game (Naves / space_shooter, Pong / neon_pong, OR Tanques / tank_1990) has been explicitly selected by the user in `user_message` or `recent_turns`.",
				"false": "The user has not picked a specific game yet (e.g. only said 'quiero jugar', 'dale', or gave only their name).",
			},
		},
		"has_provided_player_name": {
			Type:         "noul",
			Instructions: "Looking across `known_player_name`, `user_message`, and `recent_turns`, judge whether the player's name or nickname is ALREADY known (non-empty `known_player_name` from a previous match, OR stated by the user in `user_message` or `recent_turns`, e.g. 'soy Luis', 'me llamo Ana', 'Luis'). If no player name is known yet, return FALSE.",
			Criteria: map[string]string{
				"true":  "`known_player_name` is non-empty OR the user explicitly provided a name or nickname in `user_message` or `recent_turns`.",
				"false": "`known_player_name` is empty AND no player name or nickname has been given anywhere in `user_message` or `recent_turns`.",
			},
		},
		"wants_to_check_leaderboard": {
			Type:         "noul",
			Instructions: "Judge whether the user is asking to see or hear about the game leaderboard, top players, scores, or high score record of any of Sera's games (Naves, Pong, Tank 1990). When `game_currently_active` is false, questions like 'cuál es el puntaje de Tank', 'muéstrame los puntajes', 'quién va primero' are TRUE.",
			Criteria: map[string]string{
				"true":  "Asks about ranking, tabla de clasificación, récord, puntaje(s) de un juego (e.g. 'cuál es el puntaje de Tank'), mejores puntajes, or who is in first place.",
				"false": "Not asking about leaderboard standings, game scores, or records.",
			},
		},
		"wants_music_control": {
			Type:         "noul",
			Instructions: "Judge whether the user wants Sera to play, search, change, pause, resume, stop, adjust volume of background music, start/exit Party Mode / Music Mode / Karaoke (Modo Fiesta / Modo Música / Karaoke), or check saved songs in the music library.",
			Criteria: map[string]string{
				"true":  "Asks to play a song/artist/genre ('ponme lo-fi', 'pon Interstellar', 'pon música'), start Party Mode or Karaoke ('modo fiesta', 'pon fiesta', 'karaoke', 'modo música'), pause/stop/resume/next track, change volume, or list saved songs.",
				"false": "Casual conversation, games, or unrelated requests with no music playback or control intent.",
			},
		},
		"wants_camera_control": {
			Type:         "noul",
			Instructions: "Judge whether the user explicitly asks Sera to show/open/hide/close/turn on/turn off the camera preview window so they can see themselves on screen or turn the camera off/on.",
			Criteria: map[string]string{
				"true":  "Asks to open/show/hide/close/turn off/turn on the camera ('abre la cámara', 'muéstrame la cámara', 'quiero verme', 'oculta la cámara', 'apaga la cámara', 'enciende la cámara').",
				"false": "Simply asks what Sera sees ('qué tengo en la mano', 'qué color es mi camisa') or normal conversation without requesting camera window/power control.",
			},
		},
		"wants_voice_imitation": {
			Type:         "noul",
			Instructions: "Judge across `user_message`, `last_assistant_message`, and `recent_turns` whether the user wants Sera to imitate or clone their voice or another person's voice right now (including slight Spanish ASR phonetic errors like 'imitate vos', 'invita mi voz', 'imítame', 'habla como yo', 'clona mi voz', OR answering with a person's name right after Sera asked who/what name to imitate). Casual chat or asking Sera to stop imitating is FALSE.",
			Criteria: map[string]string{
				"true":  "User asks Sera to imitate/clone a voice (e.g. 'imita mi voz', 'imítame', 'imitate vos', 'clona mi voz', 'habla como yo', 'imita a Carlos') OR replies with a name right after Sera asked who or what name to imitate (e.g. 'A mí mismo, Luis', 'Carlos').",
				"false": "Normal chat, games, music, or asking Sera to return to her normal voice.",
			},
		},
		"has_imitation_name": {
			Type:         "noul",
			Instructions: "Looking across `user_message` and `recent_turns` (ignoring older unrelated `known_player_name`), judge whether the user has explicitly provided a real person's name or nickname for the voice imitation request (e.g. 'Luis', 'A mí mismo, Luis', 'Carlos', 'imita a Sofía', or gave their name in the previous turn while asking to be imitated).",
			Criteria: map[string]string{
				"true":  "A real name or nickname for the person to imitate appears in `user_message` or recent voice-imitation turns in `recent_turns`.",
				"false": "No name or nickname was given yet (e.g. user only said 'imita mi voz' or 'imítame Sera').",
			},
		},
		"asks_self_architecture": {
			Type:         "noul",
			Instructions: "Considering `user_message` and `recent_turns`, judge whether the user is asking about Sera's creator (Luis Verástegui / Aethelvance), how Sera works internally, what technologies/models/languages/stack/architecture power her voice, vision, particles, or backend, why she has a human voice, whether she runs locally or in the cloud, or what capabilities she has.",
			Criteria: map[string]string{
				"true":  "Asks who made/created/programmed Sera, what technologies/models/stack/architecture she uses (even with Spanish ASR typos like 'tecnológías'), how her voice, vision, 3D particles, games, or music work internally, why her voice sounds human, where she runs, or what she knows how to do.",
				"false": "Casual conversation, greeting, poem, joke, life/food opinion, simple compliment on her voice ('me gusta tu voz', 'te quedó chévere esta voz nueva'), or directly commanding music/games/voice imitation without asking how she is built.",
			},
		},
	}

	if input.ActiveImitatedVoiceName != "" {
		questions["wants_voice_reset"] = questionDef{
			Type:         "noul",
			Instructions: "Sera is currently speaking with the temporary cloned voice of `active_imitated_voice_name`. Judge ONLY whether the user is asking or confirming to switch back to Sera's normal voice right now (e.g. 'vuelve a tu voz normal', 'deja de imitarme', 'habla normal', OR saying 'sí/porfa/dale' directly after Sera asked if she should go back to her normal voice). Asking Sera to say a poem, keep chatting, or saying 'quédate así' / 'sigue así' is FALSE.",
			Criteria: map[string]string{
				"true":  "Explicitly requests Sera's normal voice back, asks her to stop imitating, or says yes/porfa right after Sera asked whether to return to her normal voice.",
				"false": "Normal chat, asking for a poem/joke/song/game with the imitated voice, or telling Sera to stay with the imitated voice ('quédate así', 'sigue hablando así').",
			},
		}
	}

	if input.GameCurrentlyActive {
		questions["wants_to_stop_game"] = questionDef{
			Type:         "noul",
			Instructions: "A game is currently running (`game_currently_active` is true). Judge ONLY whether the user is explicitly commanding Sera to stop, exit, cancel, or quit the running game right now. Dramatic jokes ('me voy a morir', 'mis dedos duelen'), reactions, or questions about score/record are FALSE.",
			Criteria: map[string]string{
				"true":  "Explicit command to stop, quit, cancel, exit, or end the game ('para el juego', 'salir del juego', 'ya no quiero jugar', 'me rindo', 'ciérralo').",
				"false": "Asking about score/progress/record, joking dramatically ('me voy a morir'), chatting while playing, or complaining playfully without explicitly asking to quit.",
			},
		}
	}

	reqBody := systemOneRequest{
		Model:     c.model,
		State:     state,
		Questions: questions,
	}

	encoded, err := json.Marshal(reqBody)
	if err != nil {
		return convdomain.GameRouteVerdict{
			Source:    "error:Marshal",
			LatencyMs: time.Since(started).Milliseconds(),
		}, err
	}

	// Tight timeout so conversational latency never degrades if JEV has a network hiccup
	reqCtx, cancel := context.WithTimeout(ctx, 1400*time.Millisecond)
	defer cancel()

	httpReq, err := http.NewRequestWithContext(reqCtx, http.MethodPost, c.endpoint, bytes.NewReader(encoded))
	if err != nil {
		return convdomain.GameRouteVerdict{
			Source:    "error:Request",
			LatencyMs: time.Since(started).Milliseconds(),
		}, err
	}
	httpReq.Header.Set("Authorization", "Bearer "+c.apiKey)
	httpReq.Header.Set("Content-Type", "application/json")

	resp, err := c.client.Do(httpReq)
	latencyMs := time.Since(started).Milliseconds()
	if err != nil {
		return convdomain.GameRouteVerdict{
			Source:    "error:Transport",
			Model:     c.model,
			LatencyMs: latencyMs,
		}, err
	}
	defer drainAndClose(resp.Body)

	if resp.StatusCode >= 300 {
		return convdomain.GameRouteVerdict{
			Source:    fmt.Sprintf("error:HTTP%d", resp.StatusCode),
			Model:     c.model,
			LatencyMs: latencyMs,
		}, fmt.Errorf("jev game router returned HTTP %d", resp.StatusCode)
	}

	var parsed systemOneResponse
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return convdomain.GameRouteVerdict{
			Source:    "error:Decode",
			Model:     c.model,
			LatencyMs: latencyMs,
		}, err
	}

	related, ok1 := readNoul(parsed.Answers["is_game_related"])
	start, ok2 := readNoul(parsed.Answers["wants_to_start_game"])
	chosenGame, ok3 := readNoul(parsed.Answers["has_chosen_game"])
	providedName, ok4 := readNoul(parsed.Answers["has_provided_player_name"])
	lb, ok5 := readNoul(parsed.Answers["wants_to_check_leaderboard"])
	musicVal, okMusic := readNoul(parsed.Answers["wants_music_control"])
	cameraVal, okCam := readNoul(parsed.Answers["wants_camera_control"])
	voiceImitVal, okVoiceImit := readNoul(parsed.Answers["wants_voice_imitation"])
	voiceNameVal, okVoiceName := readNoul(parsed.Answers["has_imitation_name"])
	voiceResetVal, okVoiceReset := readNoul(parsed.Answers["wants_voice_reset"])
	techVal, okTech := readNoul(parsed.Answers["asks_self_architecture"])
	if !ok1 || !ok2 || !ok3 || !ok4 || !ok5 {
		return convdomain.GameRouteVerdict{
			Source:    "error:MalformedVerdict",
			Model:     c.model,
			LatencyMs: latencyMs,
		}, errors.New("jev game router missing required typed noul fields")
	}
	if !okMusic {
		musicVal = 0
	}
	if !okCam {
		cameraVal = 0
	}
	if !okVoiceImit {
		voiceImitVal = 0
	}
	if !okVoiceName {
		voiceNameVal = 0
	}
	if !okVoiceReset {
		voiceResetVal = 0
	}
	if !okTech {
		techVal = 0
	}

	stopProb := 0.0
	if input.GameCurrentlyActive {
		stopVal, okStop := readNoul(parsed.Answers["wants_to_stop_game"])
		if !okStop {
			return convdomain.GameRouteVerdict{
				Source:    "error:MalformedVerdict",
				Model:     c.model,
				LatencyMs: latencyMs,
			}, errors.New("jev game router missing wants_to_stop_game noul")
		}
		stopProb = stopVal
	}

	return convdomain.GameRouteVerdict{
		IsGameRelated:           related,
		WantsToStartGame:        start,
		HasChosenGame:           chosenGame,
		HasProvidedPlayerName:   providedName,
		WantsToCheckLeaderboard: lb,
		WantsToStopGame:         stopProb,
		WantsMusicControl:       musicVal,
		WantsCameraControl:      cameraVal,
		WantsVoiceImitation:     voiceImitVal,
		HasImitationName:        voiceNameVal,
		WantsVoiceReset:         voiceResetVal,
		AsksTechKnowledge:       techVal,
		Source:                  "jev",
		Model:                   c.model,
		LatencyMs:               latencyMs,
		InputTokens:             parsed.Usage.InputTokens,
	}, nil
}
