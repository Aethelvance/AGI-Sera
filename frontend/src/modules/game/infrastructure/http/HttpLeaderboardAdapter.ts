import type {
  LeaderboardByGame,
  LeaderboardEntry,
  RecordScoreResponse,
  SwarmGameId,
} from '../../domain/LeaderboardTypes'

interface LeaderboardApiResponse {
  entries?: LeaderboardEntry[]
  byGame?: {
    space_shooter?: LeaderboardEntry[]
    neon_pong?: LeaderboardEntry[]
    tank_1990?: LeaderboardEntry[]
  }
}

export class HttpLeaderboardAdapter {
  async getAllByGame(): Promise<LeaderboardByGame> {
    const res = await fetch('/api/v1/game/leaderboard')
    if (!res.ok) {
      throw new Error(`No se pudo consultar el ranking (${res.status}).`)
    }
    const data = (await res.json()) as LeaderboardApiResponse
    return {
      space_shooter: Array.isArray(data.byGame?.space_shooter)
        ? data.byGame.space_shooter
        : Array.isArray(data.entries)
          ? data.entries
          : [],
      neon_pong: Array.isArray(data.byGame?.neon_pong) ? data.byGame.neon_pong : [],
      tank_1990: Array.isArray(data.byGame?.tank_1990) ? data.byGame.tank_1990 : [],
    }
  }

  async recordScore(payload: {
    gameId: SwarmGameId
    playerName: string
    score: number
    wave: number
    shipsDestroyed: number
  }): Promise<RecordScoreResponse> {
    const res = await fetch('/api/v1/game/score', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(text.trim() || `No se pudo guardar el puntaje (${res.status}).`)
    }
    return (await res.json()) as RecordScoreResponse
  }
}
