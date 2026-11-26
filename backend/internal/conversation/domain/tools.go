package domain

import (
	"context"
	"fmt"
	"strings"
)

// ToolDefinition declares a callable tool schema exposed to the LLM gateway.
type ToolDefinition struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Parameters  map[string]any `json:"parameters"`
}

// ToolCall represents a single model-invoked tool call with raw JSON arguments.
type ToolCall struct {
	ID            string
	Name          string
	ArgumentsJSON string
}

// ClientAction instructs the frontend UI / 3D engine to perform a synchronized action.
type ClientAction struct {
	Type    string         `json:"type"`
	Payload map[string]any `json:"payload,omitempty"`
}

// ToolExecutionResult captures both the JSON payload fed back to the LLM and any
// side-effect action streamed to the frontend client.
type ToolExecutionResult struct {
	ToolCallID   string
	Name         string
	OutputJSON   string
	ClientAction *ClientAction
}

// ToolExecutorPort decouples conversation orchestration from concrete tool implementations.
type ToolExecutorPort interface {
	Definitions() []ToolDefinition
	Execute(ctx context.Context, call ToolCall) (ToolExecutionResult, error)
}

type localOnlyMusicCtxKey struct{}

// WithLocalOnlyMusic marks a context so music playback tools only resolve tracks from
// the local/SpotifyUltimate catalog and never initiate YouTube downloads.
func WithLocalOnlyMusic(ctx context.Context) context.Context {
	return context.WithValue(ctx, localOnlyMusicCtxKey{}, true)
}

// IsLocalOnlyMusic reports whether the current turn restricts play_music to local tracks only.
func IsLocalOnlyMusic(ctx context.Context) bool {
	v, _ := ctx.Value(localOnlyMusicCtxKey{}).(bool)
	return v
}

// GameOverContext carries verified end-of-match stats so Sera can comment naturally
// on the player's actual score and leaderboard standing.
type GameOverContext struct {
	GameID         string `json:"gameId"`
	PlayerName     string `json:"playerName"`
	Score          int    `json:"score"`
	Wave           int    `json:"wave"`
	ShipsDestroyed int    `json:"shipsDestroyed"`
	Rank           int    `json:"rank"`
	TotalPlayers   int    `json:"totalPlayers"`
	IsNewHighScore bool   `json:"isNewHighScore"`
	TopScore       int    `json:"topScore"`
	TopPlayerName  string `json:"topPlayerName"`
	ElapsedSec     int    `json:"elapsedSec,omitempty"`
}

// GameCalloutContext carries real-time spatiotemporal match telemetry for spontaneous
// in-game reactions without hardcoded scripts.
type GameCalloutContext struct {
	Event               string `json:"event"` // "life_lost" | "new_record_live" | "wave_milestone"
	GameID              string `json:"gameId"`
	PlayerName          string `json:"playerName"`
	Score               int    `json:"score"`
	Wave                int    `json:"wave"`
	Lives               int    `json:"lives"`
	MaxLives            int    `json:"maxLives"`
	ShipsDestroyed      int    `json:"shipsDestroyed"`
	TopScore            int    `json:"topScore"`
	ElapsedSec          int    `json:"elapsedSec"`
	SecondsSinceLastHit int    `json:"secondsSinceLastHit"`
	TotalHitsTaken      int    `json:"totalHitsTaken"`
}

// DJContext carries live Modo Fiesta timing, current vibe, and recent track history for Sera's DJ role.
type DJContext struct {
	CurrentTrackTitle  string   `json:"currentTrackTitle,omitempty"`
	CurrentTrackArtist string   `json:"currentTrackArtist,omitempty"`
	CurrentVibe        string   `json:"currentVibe,omitempty"`
	RecentTitles       []string `json:"recentTitles,omitempty"`
	SkippedTitles      []string `json:"skippedTitles,omitempty"`
	TracksPlayed       int      `json:"tracksPlayed"`
	SkipStreak         int      `json:"skipStreak"`
	PartyDurationSec   int      `json:"partyDurationSec"`
	BoothRequest       bool     `json:"boothRequest,omitempty"`
}

// DJTrackSummary is a compact read-only catalog option shown to Sera in DJ role.
type DJTrackSummary struct {
	Title  string
	Artist string
}

// DJVibeOption describes an available real vibe bucket in the local 425-track library.
type DJVibeOption struct {
	Vibe        string
	DisplayName string
	Count       int
	Samples     []DJTrackSummary
}

// LeaderboardEntrySummary is a compact read-only projection of top standings for live prompts.
type LeaderboardEntrySummary struct {
	PlayerName string `json:"playerName"`
	Score      int    `json:"score"`
	Wave       int    `json:"wave"`
}

// LiveGameState carries real-time match telemetry when the player talks to Sera mid-game.
type LiveGameState struct {
	Active         bool                      `json:"active"`
	GameID         string                    `json:"gameId"`
	Phase          string                    `json:"phase"`
	PlayerName     string                    `json:"playerName"`
	Score          int                       `json:"score"`
	Wave           int                       `json:"wave"`
	Lives          int                       `json:"lives"`
	MaxLives       int                       `json:"maxLives"`
	ShipsDestroyed int                       `json:"shipsDestroyed"`
	TopScore       int                       `json:"topScore"`
	TopStandings   []LeaderboardEntrySummary `json:"topStandings,omitempty"`
}

func GameDisplayLabel(gameID string) string {
	switch strings.ToLower(strings.TrimSpace(gameID)) {
	case "neon_pong":
		return "Pong Supervivencia contra Sera"
	case "tank_1990":
		return "Tank 1990 Supervivencia"
	default:
		return "Naves Espaciales"
	}
}

func (g LiveGameState) FormatPromptBlock() string {
	if !g.Active {
		return ""
	}
	effectiveTop := g.TopScore
	topHolder := ""
	if len(g.TopStandings) > 0 && g.TopStandings[0].Score >= effectiveTop {
		effectiveTop = g.TopStandings[0].Score
		topHolder = g.TopStandings[0].PlayerName
	}

	recordLine := "Sin récord previo registrado todavía."
	if effectiveTop > 0 {
		holderSuffix := ""
		if topHolder != "" {
			holderSuffix = fmt.Sprintf(" de %s", topHolder)
		}
		if g.Score > effectiveTop {
			recordLine = fmt.Sprintf("¡Va rompiendo el récord actual (%d puntos%s)!", effectiveTop, holderSuffix)
		} else if g.Score == effectiveTop {
			recordLine = fmt.Sprintf("¡Va empatado con el récord actual (%d puntos%s)!", effectiveTop, holderSuffix)
		} else {
			recordLine = fmt.Sprintf("El récord a vencer es %d puntos%s (le faltan %d puntos).", effectiveTop, holderSuffix, effectiveTop-g.Score)
		}
	}

	standingsLine := ""
	if len(g.TopStandings) > 0 {
		parts := make([]string, 0, len(g.TopStandings))
		for idx, item := range g.TopStandings {
			parts = append(parts, fmt.Sprintf("#%d %s (%d pts)", idx+1, item.PlayerName, item.Score))
		}
		standingsLine = "\n- Top actual en esta tabla: " + strings.Join(parts, ", ") + "."
	}

	statLine := fmt.Sprintf("Oleada actual: %d. Naves enemigas derribadas: %d. Escudos restantes: %d de %d.",
		g.Wave, g.ShipsDestroyed, g.Lives, g.MaxLives)
	switch strings.ToLower(strings.TrimSpace(g.GameID)) {
	case "neon_pong":
		statLine = fmt.Sprintf("Nivel de velocidad: %d. Rebotes/goles logrados: %d. Escudos restantes: %d de %d.",
			g.Wave, g.ShipsDestroyed, g.Lives, g.MaxLives)
	case "tank_1990":
		statLine = fmt.Sprintf("Oleada actual: %d. Tanques enemigos destruidos: %d. Integridad del Núcleo y escudos restantes: %d de %d.",
			g.Wave, g.ShipsDestroyed, g.Lives, g.MaxLives)
	}

	return fmt.Sprintf(
		"Estado del juego %s EN VIVO (partida en curso):\n"+
			"- Fase: %s. Jugador: %s.\n"+
			"- Puntaje actual: %d puntos. %s%s\n"+
			"- %s\n"+
			"- Instrucción clave: La partida YA está corriendo mientras hablan. Responde rápido, animado y en una o dos frases cortas usando estos datos reales sin cortar el juego. Si el jugador bromea (por ejemplo 'me voy a morir' o 'me duelen los dedos'), síguele el juego y anímalo sin detener la partida.",
		GameDisplayLabel(g.GameID),
		g.Phase,
		g.PlayerName,
		g.Score,
		recordLine,
		standingsLine,
		statLine,
	)
}
