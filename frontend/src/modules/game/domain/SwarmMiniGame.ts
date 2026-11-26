import type { DualPinchSnapshot, PinchAnchor, TankControlSnapshot } from '../../vision/domain/HandGesture'
import type { GameHudSnapshot, GameOverSummary, GamePhase, SwarmGameId } from './LeaderboardTypes'

export interface GameEngineCallbacks {
  onShoot?: () => void
  onEnemyHit?: () => void
  onEnemyDestroyed?: (heavy: boolean) => void
  onPlayerHit?: () => void
  onWaveUp?: (wave: number) => void
  onScoreReveal?: (summary: GameOverSummary) => void
  onReturnedToCloud?: (summary: GameOverSummary | null) => void
}

export interface FallbackShipTargets {
  readonly left?: { x: number; y: number } | null
  readonly right?: { x: number; y: number } | null
  readonly burst?: boolean
}

export interface GameFrameInput {
  readonly dualPinch: DualPinchSnapshot
  readonly primaryHand: PinchAnchor
  readonly tankControl?: TankControlSnapshot
  readonly fallback?: FallbackShipTargets
}

/**
 * Common domain contract shared by all 14,000-particle 3D mini-games hosted inside Sera.
 */
export interface SwarmMiniGame {
  readonly gameId: SwarmGameId
  setCallbacks(callbacks: GameEngineCallbacks): void
  getPhase(): GamePhase
  isActive(): boolean
  getVisualBlend(): number
  getHudSnapshot(): GameHudSnapshot
  start(
    playerName: string,
    currentTopScore?: number,
    seedPositions?: Float32Array,
    difficultyBoost?: number,
  ): void
  abortToCloud(): void
  triggerGameOver(): void
  step(
    dt: number,
    input: GameFrameInput,
    outPos?: Float32Array,
    outCol?: Float32Array,
    outMeta?: Float32Array,
  ): void
}
