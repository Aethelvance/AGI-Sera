export type SwarmGameId = 'space_shooter' | 'neon_pong' | 'tank_1990'

export type GamePhase = 'idle' | 'playing' | 'score_reveal' | 'returning'

export interface LeaderboardEntry {
  readonly id: string
  readonly gameId: SwarmGameId
  readonly playerName: string
  readonly score: number
  readonly wave: number
  readonly shipsDestroyed: number
  readonly playedAt: string
}

export interface LeaderboardByGame {
  readonly space_shooter: readonly LeaderboardEntry[]
  readonly neon_pong: readonly LeaderboardEntry[]
  readonly tank_1990: readonly LeaderboardEntry[]
}

export interface RecordScoreResponse {
  readonly gameId: SwarmGameId
  readonly entry: LeaderboardEntry
  readonly rank: number
  readonly totalPlayers: number
  readonly isNewHighScore: boolean
  readonly topEntries: readonly LeaderboardEntry[]
}

export interface GameOverSummary {
  readonly gameId: SwarmGameId
  readonly playerName: string
  readonly score: number
  readonly wave: number
  readonly shipsDestroyed: number
  readonly isNewHighScore: boolean
}

export interface GameHudSnapshot {
  readonly gameId: SwarmGameId
  readonly phase: GamePhase
  readonly playerName: string
  readonly score: number
  readonly wave: number
  readonly lives: number
  readonly maxLives: number
  readonly shipsDestroyed: number
  readonly topScore: number
  readonly leftPinchActive: boolean
  readonly rightPinchActive: boolean
  readonly isNewHighScore: boolean
  readonly ammo?: number
  readonly maxAmmo?: number
  readonly reloading?: boolean
}

export const IDLE_GAME_HUD: GameHudSnapshot = {
  gameId: 'space_shooter',
  phase: 'idle',
  playerName: '',
  score: 0,
  wave: 1,
  lives: 5,
  maxLives: 5,
  shipsDestroyed: 0,
  topScore: 0,
  leftPinchActive: false,
  rightPinchActive: false,
  isNewHighScore: false,
}

export const EMPTY_LEADERBOARD_BY_GAME: LeaderboardByGame = {
  space_shooter: [],
  neon_pong: [],
  tank_1990: [],
}
