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
	musicdomain "agi-sera/backend/internal/music/domain"
)

const (
	ToolStartSwarmGame      = "start_swarm_game"
	ToolStopSwarmGame       = "stop_swarm_game"
	ToolGetLeaderboard      = "get_leaderboard"
	ToolPlayMusic           = "play_music"
	ToolCurateDJSet         = "curate_dj_set"
	ToolControlMusic        = "control_music"
	ToolListMusic           = "list_music"
	ToolControlCamera       = "control_camera"
	ToolStartVoiceImitation = "start_voice_imitation"
	ToolResetVoice          = "reset_voice"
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
			Description: "Busca y reproduce una canción específica o una radio de un artista en el sistema de audio de Sera. Tiene búsqueda inteligente difusa en tu colección local de más de 950 canciones (sonando al instante con portada 3D y karaoke sílaba por sílaba si ya la tienes, sin ir a YouTube); si no existe localmente, la descarga en segundo plano (máx. 10 min) y sincroniza su letra automáticamente.",
			Parameters: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"query": map[string]any{
						"type":        "string",
						"description": "Canción y/o artista (ej. 'Qlona Karol G', 'Shelter Porter Robinson') o solo el nombre del artista si by_artist es true (ej. 'Karol G', 'ROSÉ', 'Avicii').",
					},
					"music_mode": map[string]any{
						"type":        "boolean",
						"description": "true si pidió Modo Fiesta, Karaoke o Modo Música inmersivo (nebulosa neón, portada 3D bailando con el beat, karaoke 3D, volumen hasta 200% con gesto V, crossfade con palma+pinza y salida con 2 palmas arriba); false para música de fondo en Modo Ambiente.",
					},
					"by_artist": map[string]any{
						"type":        "boolean",
						"description": "true si pidió escuchar música variada de un artista ('ponme canciones de Karol G', 'pon algo de Rosé', 'música de Avicii') en lugar de una canción específica.",
					},
				},
				"required": []string{"query"},
			},
		},
		{
			Name:        ToolCurateDJSet,
			Description: "Arma y reproduce al instante una lista coherente de entre 5 y 20 canciones locales con portada 3D y karaoke (elegidas leyendo sus letras reales) que encajen con una vibra, género, emoción o situación libre (ej. 'corazón roto', 'perreo', 'manejar de noche', 'pop dance', 'rock en español', 'electrónica', 'chill'). Tú decides cuántas canciones incluir en set_size (5 para tanda ágil, 10–20 para playlist más larga) y opcionalmente con qué artista abrir en lead_artist.",
			Parameters: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"mood_label": map[string]any{
						"type":        "string",
						"description": "Nombre corto y natural de la vibra o estado de ánimo (ej. 'Corazón roto', 'Perreo nocturno', 'Pop club', 'Electrónica', 'Chill').",
					},
					"vibe": map[string]any{
						"type":        "string",
						"description": "Macro-vibra opcional si encaja con una de estas: 'urbano_perreo', 'pop_dance', 'indie_etereo', 'rock_espanol', 'electronica_edm', 'chill_melancolico', 'nostalgia_clasicos', 'epico_anime'. Déjalo vacío para pedidos emocionales abiertos.",
					},
					"keywords": map[string]any{
						"type":        "array",
						"items":       map[string]any{"type": "string"},
						"description": "4 a 6 etiquetas semánticas en español que traduzcan lo pedido (ej. para 'corazón roto': ['corazon roto', 'despecho', 'triste', 'desamor', 'melancolico', 'balada']).",
					},
					"set_size": map[string]any{
						"type":        "integer",
						"description": "Cantidad de canciones que quieres poner en la lista (entre 5 y 20). Elige 5-6 para una tanda ágil de DJ, o 10, 15 hasta 20 si piden una lista/sesión más larga.",
					},
					"lead_artist": map[string]any{
						"type":        "string",
						"description": "Artista opcional para abrir la canción #1 de la lista (ej. 'De La Rose', 'Bad Bunny', 'Karol G') si el usuario lo pidió o quieres arrancar fuerte con alguien específico.",
					},
					"energy_min": map[string]any{
						"type":        "integer",
						"description": "Energía mínima deseada (1 muy suave a 5 explosiva). Opcional.",
					},
					"energy_max": map[string]any{
						"type":        "integer",
						"description": "Energía máxima deseada (1 muy suave a 5 explosiva). Opcional.",
					},
					"language": map[string]any{
						"type":        "string",
						"enum":        []string{"", "es", "en"},
						"description": "Idioma preferido solo si el usuario lo pidió explícitamente ('es' o 'en'). Si no, déjalo vacío.",
					},
					"exclude_vibe": map[string]any{
						"type":        "string",
						"description": "Macro-vibra a evitar cuando el usuario quiere cambiar de vibra actual.",
					},
				},
				"required": []string{"mood_label", "keywords"},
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
			Description: "Controla realmente la cámara del navegador: abre la vista previa en pantalla con video en vivo y lo que detectas, oculta solo la ventana, enciende la cámara en silencio o la apaga por completo.",
			Parameters: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"action": map[string]any{
						"type":        "string",
						"enum":        []string{"show_preview", "hide_preview", "enable", "disable"},
						"description": "'show_preview' (úsala por defecto cuando pidan activar, encender, abrir o mostrar la cámara) enciende la cámara y muestra el recuadro en vivo con detecciones; 'hide_preview' cierra/oculta el recuadro manteniendo tu vista activa en segundo plano; 'enable' enciende la cámara en silencio solo si piden expresamente no ver el recuadro; 'disable' apaga la cámara por completo y cierra el recuadro.",
					},
				},
				"required": []string{"action"},
			},
		},
		{
			Name:        ToolStartVoiceImitation,
			Description: "Prepara la cuenta regresiva 3D en partículas de 7 segundos para grabar la voz de la persona y clonarla temporalmente en sesión. OBLIGATORIO: antes de llamar esta herramienta debes saber el nombre real de la persona a imitar (nunca inventes uno). Al llamarla, dile al usuario que apenas empiece la cuenta regresiva hable durante 7 segundos para que puedas imitar su voz.",
			Parameters: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"name": map[string]any{
						"type":        "string",
						"description": "Nombre o apodo real de la persona cuya voz vas a imitar (ej. 'Carlos', 'Sofía').",
					},
				},
				"required": []string{"name"},
			},
		},
		{
			Name:        ToolResetVoice,
			Description: "Restaura inmediatamente la voz normal original de Sera dejando de imitar la voz temporal activa.",
			Parameters: map[string]any{
				"type":       "object",
				"properties": map[string]any{},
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
	case ToolCurateDJSet:
		return r.execCurateDJSet(ctx, call)
	case ToolControlMusic:
		return r.execControlMusic(ctx, call)
	case ToolListMusic:
		return r.execListMusic(ctx, call)
	case ToolControlCamera:
		return r.execControlCamera(call)
	case ToolStartVoiceImitation:
		return r.execStartVoiceImitation(call)
	case ToolResetVoice:
		return r.execResetVoice(call)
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

	var res musicapp.PlayRequestResult
	var err error
	if convdomain.IsLocalOnlyMusic(ctx) {
		res, err = r.music.RequestLocalOnlyPlay(ctx, query, true, args.ByArtist)
	} else {
		res, err = r.music.RequestPlay(ctx, query, args.MusicMode, false, args.ByArtist)
	}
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

func (r *Registry) execCurateDJSet(ctx context.Context, call convdomain.ToolCall) (convdomain.ToolExecutionResult, error) {
	if r.music == nil {
		return convdomain.ToolExecutionResult{
			ToolCallID: call.ID,
			Name:       call.Name,
			OutputJSON: `{"ok":false,"error":"el módulo de música no está disponible"}`,
		}, nil
	}
	var args struct {
		MoodLabel   string   `json:"mood_label"`
		Vibe        string   `json:"vibe"`
		Keywords    []string `json:"keywords"`
		SetSize     int      `json:"set_size"`
		LeadArtist  string   `json:"lead_artist"`
		EnergyMin   int      `json:"energy_min"`
		EnergyMax   int      `json:"energy_max"`
		Language    string   `json:"language"`
		ExcludeVibe string   `json:"exclude_vibe"`
	}
	if strings.TrimSpace(call.ArgumentsJSON) != "" {
		_ = json.Unmarshal([]byte(call.ArgumentsJSON), &args)
	}
	setSize := args.SetSize
	if setSize <= 0 {
		setSize = 8
		if convdomain.IsLocalOnlyMusic(ctx) {
			setSize = 5
		}
	}
	if setSize < 4 {
		setSize = 4
	}
	if setSize > 20 {
		setSize = 20
	}

	res, avgScore, err := r.music.CurateDJSet(ctx, musicdomain.MoodCurateCriteria{
		Vibe:        args.Vibe,
		MoodLabel:   args.MoodLabel,
		Keywords:    args.Keywords,
		LeadArtist:  args.LeadArtist,
		EnergyMin:   args.EnergyMin,
		EnergyMax:   args.EnergyMax,
		Language:    args.Language,
		ExcludeVibe: args.ExcludeVibe,
		Limit:       setSize,
	})
	if err != nil {
		return convdomain.ToolExecutionResult{
			ToolCallID: call.ID,
			Name:       call.Name,
			OutputJSON: fmt.Sprintf(`{"ok":false,"error":%q}`, err.Error()),
		}, nil
	}
	if res.ImmediateTrack == nil || len(res.Queue) == 0 {
		if convdomain.IsLocalOnlyMusic(ctx) {
			// In autonomous DJ mode, fall back cleanly to a fresh local karaoke track
			fallbackRes, fbErr := r.music.RequestLocalOnlyPlay(ctx, args.MoodLabel, true, false)
			if fbErr == nil && fallbackRes.ImmediateTrack != nil {
				res = fallbackRes
			}
		} else {
			return convdomain.ToolExecutionResult{
				ToolCallID: call.ID,
				Name:       call.Name,
				OutputJSON: `{"ok":false,"matches":0,"message":"No encontré suficientes canciones locales con ese mood tan específico. Puedes llamar a play_music para buscar en YouTube o proponer una vibra cercana de la biblioteca."}`,
			}, nil
		}
	}
	if res.ImmediateTrack == nil {
		return convdomain.ToolExecutionResult{
			ToolCallID: call.ID,
			Name:       call.Name,
			OutputJSON: `{"ok":false,"matches":0}`,
		}, nil
	}

	titles := make([]string, 0, len(res.Queue))
	for _, tr := range res.Queue {
		if tr.Artist != "" {
			titles = append(titles, fmt.Sprintf("%s (%s)", tr.Title, tr.Artist))
		} else {
			titles = append(titles, tr.Title)
		}
	}

	output, _ := json.Marshal(map[string]any{
		"ok":        true,
		"vibeKey":   res.VibeKey,
		"vibeLabel": res.VibeLabel,
		"matches":   len(res.Queue),
		"score":     avgScore,
		"first":     res.ImmediateTrack,
		"setTracks": titles,
	})

	return convdomain.ToolExecutionResult{
		ToolCallID: call.ID,
		Name:       call.Name,
		OutputJSON: string(output),
		ClientAction: &convdomain.ClientAction{
			Type: "music_play",
			Payload: map[string]any{
				"track":     res.ImmediateTrack,
				"queue":     res.Queue,
				"vibeKey":   res.VibeKey,
				"vibeLabel": res.VibeLabel,
				"isDjSet":   true,
				"musicMode": true,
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

func (r *Registry) execStartVoiceImitation(call convdomain.ToolCall) (convdomain.ToolExecutionResult, error) {
	var args struct {
		Name string `json:"name"`
	}
	if strings.TrimSpace(call.ArgumentsJSON) != "" {
		_ = json.Unmarshal([]byte(call.ArgumentsJSON), &args)
	}
	cleanName, err := lbdomain.SanitizePlayerName(args.Name)
	if err != nil {
		return convdomain.ToolExecutionResult{
			ToolCallID: call.ID,
			Name:       call.Name,
			OutputJSON: `{"ok":false,"error":"Falta el nombre real de la persona a imitar. Pregúntaselo primero antes de iniciar la grabación."}`,
		}, nil
	}

	output, _ := json.Marshal(map[string]any{
		"ok":          true,
		"armed":       true,
		"name":        cleanName,
		"durationSec": 7,
		"instruction": "Cuando termines de hablar esta frase, tus partículas mostrarán automáticamente la cuenta regresiva de 7 segundos y grabarán su voz. Dile ahora con naturalidad que cuando empiece la cuenta regresiva hable seguido durante 7 segundos para que puedas imitar su voz.",
	})
	return convdomain.ToolExecutionResult{
		ToolCallID: call.ID,
		Name:       call.Name,
		OutputJSON: string(output),
		ClientAction: &convdomain.ClientAction{
			Type: "voice_imitation_start",
			Payload: map[string]any{
				"name":        cleanName,
				"durationSec": 7,
			},
		},
	}, nil
}

func (r *Registry) execResetVoice(call convdomain.ToolCall) (convdomain.ToolExecutionResult, error) {
	return convdomain.ToolExecutionResult{
		ToolCallID: call.ID,
		Name:       call.Name,
		OutputJSON: `{"ok":true,"restored":true,"message":"Tu voz normal original ya fue restaurada para esta misma respuesta."}`,
		ClientAction: &convdomain.ClientAction{
			Type:    "voice_imitation_reset",
			Payload: map[string]any{},
		},
	}, nil
}
