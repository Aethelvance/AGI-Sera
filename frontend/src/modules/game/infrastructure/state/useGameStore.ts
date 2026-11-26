import { create } from 'zustand'
import { particleHologram } from '../../../particles/infrastructure/ParticleHologramEngine'
import { setGameInputLocked } from '../../../vision/infrastructure/state/gestureBridge'
import { EMPTY_LEADERBOARD_BY_GAME, IDLE_GAME_HUD } from '../../domain/LeaderboardTypes'
import type {
  GameHudSnapshot,
  GameOverSummary,
  LeaderboardByGame,
  RecordScoreResponse,
  SwarmGameId,
} from '../../domain/LeaderboardTypes'
import { HttpLeaderboardAdapter } from '../http/HttpLeaderboardAdapter'
import {
  getActiveGameEngine,
  getSwarmSeedPositions,
  registerGameCallbacks,
  selectActiveGameEngine,
  swarmGameSfx,
} from './gameRuntime'

const leaderboardApi = new HttpLeaderboardAdapter()

function formatGameBoardTitle(gameId: SwarmGameId): string {
  if (gameId === 'neon_pong') return 'RANKING · PONG'
  if (gameId === 'tank_1990') return 'RANKING · TANQUES'
  return 'RANKING · NAVES'
}

export type GameOverReporter = (result: {
  gameId: SwarmGameId
  playerName: string
  score: number
  wave: number
  shipsDestroyed: number
  rank: number
  totalPlayers: number
  isNewHighScore: boolean
  topScore: number
  topPlayerName: string
  elapsedSec?: number
}) => Promise<void>

export type GameCalloutReporter = (callout: {
  event: 'life_lost' | 'new_record_live' | 'wave_milestone'
  gameId: SwarmGameId
  playerName: string
  score: number
  wave: number
  lives: number
  maxLives: number
  shipsDestroyed: number
  topScore: number
  elapsedSec: number
  secondsSinceLastHit: number
  totalHitsTaken: number
}) => Promise<void>

let gameOverReporter: GameOverReporter | null = null
let gameCalloutReporter: GameCalloutReporter | null = null
let ensureCameraActiveHandler: (() => Promise<void>) | null = null
let difficultyBoostProvider: (() => number) | null = null
let pendingRecordedResult: RecordScoreResponse | null = null
let pendingRecordPromise: Promise<RecordScoreResponse | null> | null = null

// Per-match spatiotemporal telemetry for Sera's live commentary
let matchStartedAt = 0
let lastHitAt = 0
let totalHitsTaken = 0
let trackedLives = -1
let trackedWave = -1
let recordBrokenNotified = false

export function registerGameOverReporter(reporter: GameOverReporter): void {
  gameOverReporter = reporter
}

export function registerGameCalloutReporter(reporter: GameCalloutReporter): void {
  gameCalloutReporter = reporter
}

export function registerEnsureCameraActive(handler: () => Promise<void>): void {
  ensureCameraActiveHandler = handler
}

export function registerDifficultyBoostProvider(provider: () => number): void {
  difficultyBoostProvider = provider
}

interface GameStoreState {
  hud: GameHudSnapshot
  lastPlayerName: string
  leaderboardByGame: LeaderboardByGame
  activeLeaderboardTab: SwarmGameId
  isLeaderboardOpen: boolean
  lastRecorded: RecordScoreResponse | null
  startGame: (gameId: SwarmGameId, playerName: string, topScoreHint?: number) => void
  stopGame: () => void
  syncHudFromEngine: () => void
  setLeaderboardTab: (gameId: SwarmGameId) => void
  openLeaderboard: (focusGame?: SwarmGameId, byGame?: Partial<LeaderboardByGame>) => Promise<void>
  showParticleLeaderboard: (focusGame?: SwarmGameId, byGame?: Partial<LeaderboardByGame>) => Promise<void>
  closeLeaderboard: () => void
  refreshLeaderboard: () => Promise<void>
}

export const useGameStore = create<GameStoreState>((set, get) => {
  registerGameCallbacks({
    onShoot: () => swarmGameSfx.playShoot(),
    onEnemyHit: () => swarmGameSfx.playEnemyHit(),
    onEnemyDestroyed: (heavy) => swarmGameSfx.playEnemyDestroyed(heavy),
    onPlayerHit: () => swarmGameSfx.playPlayerHit(),
    onWaveUp: () => swarmGameSfx.playWaveUp(),
    onScoreReveal: (summary: GameOverSummary) => {
      swarmGameSfx.playScoreReveal(summary.isNewHighScore)
      set({ hud: getActiveGameEngine().getHudSnapshot() })

      pendingRecordedResult = null
      pendingRecordPromise = leaderboardApi
        .recordScore({
          gameId: summary.gameId,
          playerName: summary.playerName,
          score: summary.score,
          wave: summary.wave,
          shipsDestroyed: summary.shipsDestroyed,
        })
        .then((recorded) => {
          pendingRecordedResult = recorded
          set((state) => ({
            lastRecorded: recorded,
            activeLeaderboardTab: summary.gameId,
            leaderboardByGame: {
              ...state.leaderboardByGame,
              [summary.gameId]: [...recorded.topEntries],
            },
          }))
          return recorded
        })
        .catch(() => null)
    },
    onReturnedToCloud: (summary: GameOverSummary | null) => {
      setGameInputLocked(false)
      set({ hud: IDLE_GAME_HUD })

      if (!summary || !gameOverReporter) return
      const reporter = gameOverReporter

      const notifySera = async () => {
        const recorded =
          pendingRecordedResult ?? (pendingRecordPromise ? await pendingRecordPromise : null)
        pendingRecordedResult = null
        pendingRecordPromise = null

        const boardEntries = recorded?.topEntries ?? get().leaderboardByGame[summary.gameId] ?? []
        particleHologram.showLeaderboard(
          formatGameBoardTitle(summary.gameId),
          boardEntries.map((e) => ({ playerName: e.playerName, score: e.score, wave: e.wave })),
        )

        const elapsedSec =
          matchStartedAt > 0 ? Math.max(1, Math.round((Date.now() - matchStartedAt) / 1000)) : undefined

        const topEntry = recorded?.topEntries[0]
        await reporter({
          gameId: summary.gameId,
          playerName: summary.playerName,
          score: summary.score,
          wave: summary.wave,
          shipsDestroyed: summary.shipsDestroyed,
          rank: recorded?.rank ?? 1,
          totalPlayers: recorded?.totalPlayers ?? 1,
          isNewHighScore: recorded?.isNewHighScore ?? summary.isNewHighScore,
          topScore: topEntry?.score ?? summary.score,
          topPlayerName: topEntry?.playerName ?? summary.playerName,
          elapsedSec,
        })
      }

      void notifySera()
    },
  })

  return {
    hud: IDLE_GAME_HUD,
    lastPlayerName: '',
    leaderboardByGame: EMPTY_LEADERBOARD_BY_GAME,
    activeLeaderboardTab: 'space_shooter',
    isLeaderboardOpen: false,
    lastRecorded: null,

    startGame: (gameId, playerName, topScoreHint) => {
      const currentEngine = getActiveGameEngine()
      if (currentEngine.getPhase() === 'playing' || currentEngine.getPhase() === 'score_reveal') {
        return
      }

      const engine = selectActiveGameEngine(gameId)
      const board = get().leaderboardByGame[gameId]
      const currentTop = topScoreHint ?? (board.length > 0 ? board[0].score : 0)

      setGameInputLocked(true)
      const difficultyBoost = difficultyBoostProvider ? difficultyBoostProvider() : 0
      engine.start(playerName, currentTop, getSwarmSeedPositions(), difficultyBoost)
      swarmGameSfx.playGameStart()

      const initialHud = engine.getHudSnapshot()
      matchStartedAt = Date.now()
      lastHitAt = matchStartedAt
      totalHitsTaken = 0
      trackedLives = initialHud.lives
      trackedWave = initialHud.wave
      recordBrokenNotified = false

      set({
        hud: initialHud,
        lastPlayerName: playerName.trim(),
        activeLeaderboardTab: gameId,
        isLeaderboardOpen: false,
        lastRecorded: null,
      })

      if (ensureCameraActiveHandler) {
        void ensureCameraActiveHandler()
      }
      void get().refreshLeaderboard()
    },

    stopGame: () => {
      const engine = getActiveGameEngine()
      engine.abortToCloud()
      set({ hud: engine.getHudSnapshot() })
    },

    syncHudFromEngine: () => {
      const next = getActiveGameEngine().getHudSnapshot()
      const prev = get().hud
      if (
        prev.gameId !== next.gameId ||
        prev.phase !== next.phase ||
        prev.score !== next.score ||
        prev.wave !== next.wave ||
        prev.lives !== next.lives ||
        prev.shipsDestroyed !== next.shipsDestroyed ||
        prev.leftPinchActive !== next.leftPinchActive ||
        prev.rightPinchActive !== next.rightPinchActive ||
        prev.ammo !== next.ammo ||
        prev.reloading !== next.reloading
      ) {
        set({ hud: next })
      }

      // Detect key spatiotemporal match moments for Sera's spontaneous voice reactions
      if (next.phase === 'playing' && gameCalloutReporter && matchStartedAt > 0) {
        const now = Date.now()
        const elapsedSec = Math.max(1, Math.round((now - matchStartedAt) / 1000))

        if (trackedLives >= 0 && next.lives < trackedLives && next.lives > 0) {
          const secSinceLastHit = Math.max(0, Math.round((now - lastHitAt) / 1000))
          lastHitAt = now
          totalHitsTaken++
          trackedLives = next.lives
          void gameCalloutReporter({
            event: 'life_lost',
            gameId: next.gameId,
            playerName: next.playerName,
            score: next.score,
            wave: next.wave,
            lives: next.lives,
            maxLives: next.maxLives,
            shipsDestroyed: next.shipsDestroyed,
            topScore: next.topScore,
            elapsedSec,
            secondsSinceLastHit: secSinceLastHit,
            totalHitsTaken,
          })
          return
        }
        trackedLives = next.lives

        if (!recordBrokenNotified && next.topScore > 0 && next.score > next.topScore) {
          recordBrokenNotified = true
          void gameCalloutReporter({
            event: 'new_record_live',
            gameId: next.gameId,
            playerName: next.playerName,
            score: next.score,
            wave: next.wave,
            lives: next.lives,
            maxLives: next.maxLives,
            shipsDestroyed: next.shipsDestroyed,
            topScore: next.topScore,
            elapsedSec,
            secondsSinceLastHit: Math.max(0, Math.round((now - lastHitAt) / 1000)),
            totalHitsTaken,
          })
          return
        }

        if (trackedWave >= 0 && next.wave > trackedWave) {
          const reachedWave = next.wave
          trackedWave = reachedWave
          if (reachedWave === 3 || reachedWave === 5 || reachedWave === 8 || reachedWave === 12) {
            void gameCalloutReporter({
              event: 'wave_milestone',
              gameId: next.gameId,
              playerName: next.playerName,
              score: next.score,
              wave: next.wave,
              lives: next.lives,
              maxLives: next.maxLives,
              shipsDestroyed: next.shipsDestroyed,
              topScore: next.topScore,
              elapsedSec,
              secondsSinceLastHit: Math.max(0, Math.round((now - lastHitAt) / 1000)),
              totalHitsTaken,
            })
          }
        } else {
          trackedWave = next.wave
        }
      }
    },

    setLeaderboardTab: (gameId) => set({ activeLeaderboardTab: gameId }),

    openLeaderboard: async (focusGame, byGame) => {
      if (byGame) {
        set((state) => ({
          leaderboardByGame: {
            space_shooter: byGame.space_shooter ?? state.leaderboardByGame.space_shooter,
            neon_pong: byGame.neon_pong ?? state.leaderboardByGame.neon_pong,
            tank_1990: byGame.tank_1990 ?? state.leaderboardByGame.tank_1990,
          },
          activeLeaderboardTab: focusGame ?? state.activeLeaderboardTab,
          isLeaderboardOpen: true,
        }))
        return
      }
      set((state) => ({
        activeLeaderboardTab: focusGame ?? state.activeLeaderboardTab,
        isLeaderboardOpen: true,
      }))
      await get().refreshLeaderboard()
    },

    showParticleLeaderboard: async (focusGame, byGame) => {
      const targetGame = focusGame ?? get().activeLeaderboardTab
      if (byGame) {
        set((state) => ({
          leaderboardByGame: {
            space_shooter: byGame.space_shooter ?? state.leaderboardByGame.space_shooter,
            neon_pong: byGame.neon_pong ?? state.leaderboardByGame.neon_pong,
            tank_1990: byGame.tank_1990 ?? state.leaderboardByGame.tank_1990,
          },
          activeLeaderboardTab: targetGame,
        }))
      } else {
        set({ activeLeaderboardTab: targetGame })
        await get().refreshLeaderboard()
      }
      const rows = get().leaderboardByGame[targetGame] ?? []
      particleHologram.showLeaderboard(
        formatGameBoardTitle(targetGame),
        rows.map((e) => ({ playerName: e.playerName, score: e.score, wave: e.wave })),
      )
    },

    closeLeaderboard: () => set({ isLeaderboardOpen: false }),

    refreshLeaderboard: async () => {
      try {
        const byGame = await leaderboardApi.getAllByGame()
        set({ leaderboardByGame: byGame })
      } catch {
        // Ignore transient errors
      }
    },
  }
})
