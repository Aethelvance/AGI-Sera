package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	convdomain "agi-sera/backend/internal/conversation/domain"
	lbapp "agi-sera/backend/internal/leaderboard/application"
	lbdomain "agi-sera/backend/internal/leaderboard/domain"
	musicapp "agi-sera/backend/internal/music/application"
)

const (
	ToolStartSwarmGame = "start_swarm_game"
	ToolStopSwarmGame  = "stop_swarm_game"
	ToolGetLeaderboard = "get_leaderboard"
	ToolPlayMusic      = "play_music"
	ToolControlMusic   = "control_music"
	ToolListMusic      = "list_music"
	ToolControlCamera  = "control_camera"
)

// Registry implements convdomain.ToolExecutorPort with Sera's interactive arcade and music tools.
type Registry struct {
	leaderboard *lbapp.ManageLeaderboardUseCase
	music       *musicapp.ManageMusicUseCase
}

func NewRegistry(leaderboard *lbapp.ManageLeaderboardUseCase, music *musicapp.ManageMusicUseCase) *Registry {
	return &Registry{
		leaderboard: leaderboard,
		music:       music,
	}
}

func (r *Registry) Definitions() []convdomain.ToolDefinition {
	return []convdomain.ToolDefinition{
		{
			Name: ToolStartSwarmGame,
			Description: "Desarma la nube de partículas de Sera para iniciar uno de sus tres juegos arcade 3D controlados con manos. OBLIGATORIO: antes de llamar esta herramienta debes saber DOS cosas del usuario: (1) qué juego quiere jugar ('space_shooter' para Naves Espaciales, 'neon_pong' para Pong Supervivencia contra Sera, o 'tank_1990' para Tank 1990 Supervivencia defendiendo el Núcleo) y (2) su nombre o apodo para la tabla de clasificación. Si falta alguno de los dos, pregúntalo primero sin llamar la herramienta.",
			Parameters: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"game_id": map[string]any{
						"type":        "string",
						"enum":        []string{lbdomain.GameSpaceShooter, lbdomain.GameNeonPong, lbdomain.GameTank1990},
						"description": "Juego elegido: 'space_shooter' (Naves con 2 pinzas), 'neon_pong' (Pong contra Sera con 1 mano), o 'tank_1990' (Tanques 1990 defendiendo el Núcleo).",
					},
					"player_name": map[string]any{
						"type":        "string",
						"description": "Nombre o apodo del jugador para la tabla de clasificación.",
					},
				},
				"required": []string{"game_id", "player_name"},
			},
		},
		{
			Name:        ToolStopSwarmGame,
			Description: "Detiene inmediatamente el juego activo y recompone la nube sináptica de Sera para volver a conversar.",
			Parameters: map[string]any{
				"type":       "object",
				"properties": map[string]any{},
			},
		},
		{
			Name:        ToolGetLeaderboard,
			Description: "Consulta la tabla de clasificación de los juegos de Sera (Naves Espaciales, Pong Supervivencia y Tank 1990) y la muestra en pantalla.",
			Parameters: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"game_id": map[string]any{
						"type":        "string",
						"enum":        []string{lbdomain.GameSpaceShooter, lbdomain.GameNeonPong, lbdomain.GameTank1990, "all"},
						"description": "Tabla a consultar: 'space_shooter', 'neon_pong', 'tank_1990' o 'all'.",
					},
					"limit": map[string]any{
						"type":        "integer",
						"description": "Cantidad de puestos por juego (por defecto 5).",
					},
				},
			},
		},
		{
			Name:        ToolPlayMusic,
			Description: "Busca y reproduce una canción específica o una radio de un artista en el sistema de audio de Sera. Tiene búsqueda inteligente difusa en tu biblioteca local de más de 425 canciones (sonando al instante con karaoke 3D si ya la tienes, sin ir a YouTube); si no existe localmente, la descarga en segundo plano (máx. 10 min) y sincroniza su letra automáticamente.",
			Parameters: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"query": map[string]any{
						"type":        "string",
						"description": "Canción y/o artista (ej. 'Qlona Karol G', 'Shelter Porter Robinson') o solo el nombre del artista si by_artist es true (ej. 'Karol G', 'ROSÉ', 'Avicii').",
					},
					"music_mode": map[string]any{
						"type":        "boolean",
						"description": "true si el usuario pidió Modo Fiesta, Karaoke o Modo Música inmersivo (colores neón, karaoke 3D, volumen hasta 200% con gesto V, crossfade con palma+pinza y salida con 2 palmas arriba); false para música de fondo en Modo Ambiente.",
					},
					"by_artist": map[string]any{
						"type":        "boolean",
						"description": "true si el usuario pidió escuchar música variada de un artista ('ponme canciones de Karol G', 'pon algo de La Rosé', 'música de Avicii') en lugar de una canción específica.",
					},
				},
				"required": []string{"query"},
			},
		},
		{
			Name:        ToolControlMusic,
			Description: "Controla el reproductor de música de Sera (pausar, reanudar, siguiente canción, anterior, detener, subir o bajar volumen, entrar o salir de Modo Fiesta/Karaoke, o marcar/desmarcar la pista actual como pista base).",
			Parameters: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"action": map[string]any{
						"type":        "string",
						"enum":        []string{"pause", "resume", "next", "previous", "stop", "volume_up", "volume_down", "enter_music_mode", "exit_music_mode", "toggle_base"},
						"description": "Acción de control a ejecutar sobre el reproductor de música.",
					},
				},
				"required": []string{"action"},
			},
		},
		{
			Name:        ToolListMusic,
			Description: "Busca canciones en la biblioteca local de Sera (búsqueda inteligente difusa por título o artista) o devuelve una muestra aleatoria de canciones con karaoke para que Sera pueda recomendar o elegir una.",
			Parameters: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"query": map[string]any{
						"type":        "string",
						"description": "Filtro opcional por artista o título (ej. 'Karol G', 'Avicii', 'Shelter').",
					},
					"random_sample": map[string]any{
						"type":        "boolean",
						"description": "true para obtener una muestra aleatoria de 15 canciones locales listas para elegir.",
					},
				},
			},
		},
		{
			Name:        ToolControlCamera,
			Description: "Muestra u oculta la ventana de vista previa de la cámara para que el usuario pueda verse en pantalla, o enciende/apaga la cámara real.",
			Parameters: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"action": map[string]any{
						"type":        "string",
						"enum":        []string{"show_preview", "hide_preview", "enable", "disable"},
						"description": "'show_preview' abre el recuadro de cámara para que el usuario se vea, 'hide_preview' oculta el recuadro (sigues viéndolo en segundo plano), 'enable' enciende la cámara sin mostrar recuadro, 'disable' apaga la cámara.",
					},
				},
				"required": []string{"action"},
			},
		},
	}
}

func (r *Registry) Execute(ctx context.Context, call convdomain.ToolCall) (convdomain.ToolExecutionResult, error) {
	switch call.Name {
	case ToolStartSwarmGame:
		return r.execStartSwarmGame(ctx, call)
	case ToolStopSwarmGame:
		return r.execStopSwarmGame(call)
	case ToolGetLeaderboard:
		return r.execGetLeaderboard(ctx, call)
	case ToolPlayMusic:
		return r.execPlayMusic(ctx, call)
	case ToolControlMusic:
		return r.execControlMusic(ctx, call)
	case ToolListMusic:
		return r.execListMusic(ctx, call)
	case ToolControlCamera:
		return r.execControlCamera(call)
	default:
		return convdomain.ToolExecutionResult{
			ToolCallID: call.ID,
			Name:       call.Name,
			OutputJSON: fmt.Sprintf(`{"ok":false,"error":"herramienta desconocida: %s"}`, call.Name),
		}, nil
	}
}

func (r *Registry) execStartSwarmGame(ctx context.Context, call convdomain.ToolCall) (convdomain.ToolExecutionResult, error) {
	var args struct {
		GameID     string `json:"game_id"`
		PlayerName string `json:"player_name"`
	}
	if strings.TrimSpace(call.ArgumentsJSON) != "" {
		_ = json.Unmarshal([]byte(call.ArgumentsJSON), &args)
	}

	gameID, knownGame := lbdomain.IsKnownGameID(args.GameID)
	if !knownGame {
		return convdomain.ToolExecutionResult{
			ToolCallID: call.ID,
			Name:       call.Name,
			OutputJSON: `{"ok":false,"error":"Falta elegir el juego. Pregunta primero si quiere jugar Naves Espaciales (space_shooter), Pong Supervivencia contra ti (neon_pong) o Tank 1990 Supervivencia (tank_1990)."}`,
		}, nil
	}

	cleanName, err := lbdomain.SanitizePlayerName(args.PlayerName)
	if err != nil {
		return convdomain.ToolExecutionResult{
			ToolCallID: call.ID,
			Name:       call.Name,
			OutputJSON: `{"ok":false,"error":"Falta el nombre del jugador. Pregúntale su nombre o apodo para la tabla de clasificación antes de iniciar el juego."}`,
		}, nil
	}

	topScore := 0
	topPlayer := ""
	if r.leaderboard != nil {
		if top, err := r.leaderboard.GetTopByGame(ctx, gameID, 1); err == nil && len(top) > 0 {
			topScore = top[0].Score
			topPlayer = top[0].PlayerName
		}
	}

	controls := "Cada pinza (pulgar e índice juntos) de cada mano agarra y mueve una nave; disparo automático."
	gameLabel := "Naves Espaciales"
	if gameID == lbdomain.GameNeonPong {
		controls = "Mueve una sola mano arriba y abajo (abierta o en pinza) para controlar tu paleta cyan contra la paleta carmesí de Sera; cada rebote y gol suma puntos."
		gameLabel = "Pong Supervivencia contra Sera"
	} else if gameID == lbdomain.GameTank1990 {
		controls = "Haz pinza con una mano para mover tu tanque por las cuadrículas; usa la otra mano abierta para apuntar mientras dispara en automático más lento, y cierra el puño para plantarte como torreta fija y soltar una ráfaga rápida de 6 disparos (suelta el puño para volver a moverte mientras recarga)."
		gameLabel = "Tank 1990 Supervivencia"
	}

	output, _ := json.Marshal(map[string]any{
		"ok":         true,
		"started":    true,
		"gameId":     gameID,
		"gameLabel":  gameLabel,
		"playerName": cleanName,
		"topScore":   topScore,
		"topPlayer":  topPlayer,
		"controls":   controls,
	})

	return convdomain.ToolExecutionResult{
		ToolCallID: call.ID,
		Name:       call.Name,
		OutputJSON: string(output),
		ClientAction: &convdomain.ClientAction{
			Type: "start_swarm_game",
			Payload: map[string]any{
				"gameId":     gameID,
				"playerName": cleanName,
				"topScore":   topScore,
				"topPlayer":  topPlayer,
			},
		},
	}, nil
}

func (r *Registry) execStopSwarmGame(call convdomain.ToolCall) (convdomain.ToolExecutionResult, error) {
	return convdomain.ToolExecutionResult{
		ToolCallID: call.ID,
		Name:       call.Name,
		OutputJSON: `{"ok":true,"stopped":true}`,
		ClientAction: &convdomain.ClientAction{
			Type: "stop_swarm_game",
		},
	}, nil
}

func (r *Registry) execGetLeaderboard(ctx context.Context, call convdomain.ToolCall) (convdomain.ToolExecutionResult, error) {
	var args struct {
		GameID string `json:"game_id"`
		Limit  int    `json:"limit"`
	}
	if strings.TrimSpace(call.ArgumentsJSON) != "" {
		_ = json.Unmarshal([]byte(call.ArgumentsJSON), &args)
	}
	limit := args.Limit
	if limit <= 0 || limit > 10 {
		limit = 5
	}

	focusGame := lbdomain.GameSpaceShooter
	if parsed, ok := lbdomain.IsKnownGameID(args.GameID); ok {
		focusGame = parsed
	}

	byGame := map[string][]lbdomain.ScoreEntry{
		lbdomain.GameSpaceShooter: {},
		lbdomain.GameNeonPong:     {},
		lbdomain.GameTank1990:     {},
	}
	if r.leaderboard != nil {
		if loaded, err := r.leaderboard.GetAllByGame(ctx, limit); err == nil {
			byGame = loaded
		}
	}

	output, _ := json.Marshal(map[string]any{
		"ok":     true,
		"gameId": focusGame,
		"byGame": byGame,
	})

	return convdomain.ToolExecutionResult{
		ToolCallID: call.ID,
		Name:       call.Name,
		OutputJSON: string(output),
		ClientAction: &convdomain.ClientAction{
			Type: "show_leaderboard",
			Payload: map[string]any{
				"gameId":  focusGame,
				"entries": byGame[focusGame],
				"byGame":  byGame,
			},
		},
	}, nil
}

func (r *Registry) execPlayMusic(ctx context.Context, call convdomain.ToolCall) (convdomain.ToolExecutionResult, error) {
	if r.music == nil {
		return convdomain.ToolExecutionResult{
			ToolCallID: call.ID,
			Name:       call.Name,
			OutputJSON: `{"ok":false,"error":"el módulo de música no está disponible"}`,
		}, nil
	}

	var args struct {
		Query     string `json:"query"`
		MusicMode bool   `json:"music_mode"`
		ByArtist  bool   `json:"by_artist"`
	}
	if strings.TrimSpace(call.ArgumentsJSON) != "" {
		_ = json.Unmarshal([]byte(call.ArgumentsJSON), &args)
	}
	query := strings.TrimSpace(args.Query)
	if query == "" {
		return convdomain.ToolExecutionResult{
			ToolCallID: call.ID,
			Name:       call.Name,
			OutputJSON: `{"ok":false,"error":"falta indicar qué canción, artista o estilo musical quieres escuchar"}`,
		}, nil
	}

	res, err := r.music.RequestPlay(ctx, query, args.MusicMode, false, args.ByArtist)
	if err != nil {
		return convdomain.ToolExecutionResult{
			ToolCallID: call.ID,
			Name:       call.Name,
			OutputJSON: fmt.Sprintf(`{"ok":false,"error":%q}`, err.Error()),
		}, nil
	}

	if res.ImmediateTrack != nil {
		output, _ := json.Marshal(map[string]any{
			"ok":          true,
			"status":      "ready",
			"cached":      true,
			"musicMode":   res.MusicMode,
			"artistLabel": res.ArtistLabel,
			"queueCount":  len(res.Queue),
			"track":       res.ImmediateTrack,
		})
		payload := map[string]any{
			"track":     res.ImmediateTrack,
			"musicMode": res.MusicMode,
		}
		if len(res.Queue) > 0 {
			payload["queue"] = res.Queue
			payload["artistLabel"] = res.ArtistLabel
		}
		return convdomain.ToolExecutionResult{
			ToolCallID: call.ID,
			Name:       call.Name,
			OutputJSON: string(output),
			ClientAction: &convdomain.ClientAction{
				Type:    "music_play",
				Payload: payload,
			},
		}, nil
	}

	output, _ := json.Marshal(map[string]any{
		"ok":          true,
		"status":      res.Job.Status,
		"cached":      false,
		"musicMode":   res.MusicMode,
		"artistLabel": res.ArtistLabel,
		"job":         res.Job,
	})
	return convdomain.ToolExecutionResult{
		ToolCallID: call.ID,
		Name:       call.Name,
		OutputJSON: string(output),
		ClientAction: &convdomain.ClientAction{
			Type: "music_play",
			Payload: map[string]any{
				"job":         res.Job,
				"musicMode":   res.MusicMode,
				"artistLabel": res.ArtistLabel,
			},
		},
	}, nil
}

func (r *Registry) execControlMusic(ctx context.Context, call convdomain.ToolCall) (convdomain.ToolExecutionResult, error) {
	var args struct {
		Action string `json:"action"`
	}
	if strings.TrimSpace(call.ArgumentsJSON) != "" {
		_ = json.Unmarshal([]byte(call.ArgumentsJSON), &args)
	}
	action := strings.ToLower(strings.TrimSpace(args.Action))
	switch action {
	case "pause", "resume", "next", "previous", "stop", "volume_up", "volume_down", "enter_music_mode", "exit_music_mode", "toggle_base":
	default:
		return convdomain.ToolExecutionResult{
			ToolCallID: call.ID,
			Name:       call.Name,
			OutputJSON: `{"ok":false,"error":"acción de música no reconocida"}`,
		}, nil
	}

	payload := map[string]any{
		"action": action,
	}
	outMap := map[string]any{
		"ok":     true,
		"action": action,
	}
	if action == "enter_music_mode" && r.music != nil {
		if partyTrack, ok := r.music.PickRandomPartyTrack(ctx); ok {
			payload["suggestedTrack"] = partyTrack
			outMap["suggestedTrack"] = partyTrack.Title
			outMap["suggestedArtist"] = partyTrack.Artist
			outMap["hasLyrics"] = partyTrack.HasLyrics
		}
	}

	output, _ := json.Marshal(outMap)
	return convdomain.ToolExecutionResult{
		ToolCallID: call.ID,
		Name:       call.Name,
		OutputJSON: string(output),
		ClientAction: &convdomain.ClientAction{
			Type:    "music_control",
			Payload: payload,
		},
	}, nil
}

func (r *Registry) execListMusic(ctx context.Context, call convdomain.ToolCall) (convdomain.ToolExecutionResult, error) {
	if r.music == nil {
		return convdomain.ToolExecutionResult{
			ToolCallID: call.ID,
			Name:       call.Name,
			OutputJSON: `{"ok":true,"tracks":[]}`,
		}, nil
	}
	var args struct {
		Query        string `json:"query"`
		RandomSample bool   `json:"random_sample"`
	}
	if strings.TrimSpace(call.ArgumentsJSON) != "" {
		_ = json.Unmarshal([]byte(call.ArgumentsJSON), &args)
	}
	tracks, totalCount, err := r.music.SearchLibrary(ctx, args.Query, args.RandomSample || strings.TrimSpace(args.Query) == "", 15)
	if err != nil {
		return convdomain.ToolExecutionResult{
			ToolCallID: call.ID,
			Name:       call.Name,
			OutputJSON: fmt.Sprintf(`{"ok":false,"error":%q}`, err.Error()),
		}, nil
	}
	summary := make([]map[string]any, 0, len(tracks))
	for _, tr := range tracks {
		summary = append(summary, map[string]any{
			"id":        tr.ID,
			"title":     tr.Title,
			"artist":    tr.Artist,
			"isBase":    tr.IsBase,
			"hasLyrics": tr.HasLyrics,
		})
	}
	output, _ := json.Marshal(map[string]any{
		"ok":         true,
		"totalCount": totalCount,
		"shown":      len(summary),
		"tracks":     summary,
	})
	return convdomain.ToolExecutionResult{
		ToolCallID: call.ID,
		Name:       call.Name,
		OutputJSON: string(output),
	}, nil
}

func (r *Registry) execControlCamera(call convdomain.ToolCall) (convdomain.ToolExecutionResult, error) {
	var args struct {
		Action string `json:"action"`
	}
	if strings.TrimSpace(call.ArgumentsJSON) != "" {
		_ = json.Unmarshal([]byte(call.ArgumentsJSON), &args)
	}
	action := strings.ToLower(strings.TrimSpace(args.Action))
	switch action {
	case "show_preview", "hide_preview", "enable", "disable":
	default:
		return convdomain.ToolExecutionResult{
			ToolCallID: call.ID,
			Name:       call.Name,
			OutputJSON: `{"ok":false,"error":"acción de cámara no reconocida"}`,
		}, nil
	}

	output, _ := json.Marshal(map[string]any{
		"ok":     true,
		"action": action,
	})
	return convdomain.ToolExecutionResult{
		ToolCallID: call.ID,
		Name:       call.Name,
		OutputJSON: string(output),
		ClientAction: &convdomain.ClientAction{
			Type: "camera_control",
			Payload: map[string]any{
				"action": action,
			},
		},
	}, nil
}
