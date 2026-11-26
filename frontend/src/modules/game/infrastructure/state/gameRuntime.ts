import type { SwarmGameId } from '../../domain/LeaderboardTypes'
import { NeonPongEngine } from '../../domain/NeonPongEngine'
import { SwarmGameEngine, TOTAL_GAME_PARTICLES } from '../../domain/SwarmGameEngine'
import type { FallbackShipTargets, GameEngineCallbacks, SwarmMiniGame } from '../../domain/SwarmMiniGame'
import { TankSurvivalEngine } from '../../domain/TankSurvivalEngine'
import { WebAudioGameSfx } from '../audio/WebAudioGameSfx'

const engines: Record<SwarmGameId, SwarmMiniGame> = {
  space_shooter: new SwarmGameEngine(TOTAL_GAME_PARTICLES),
  neon_pong: new NeonPongEngine(TOTAL_GAME_PARTICLES),
  tank_1990: new TankSurvivalEngine(TOTAL_GAME_PARTICLES),
}

let activeGameId: SwarmGameId = 'space_shooter'
let seedCloudPositions: Float32Array | null = null
let fallbackTargets: FallbackShipTargets = { left: null, right: null }

export const swarmGameSfx = new WebAudioGameSfx()

export function registerGameCallbacks(callbacks: GameEngineCallbacks): void {
  engines.space_shooter.setCallbacks(callbacks)
  engines.neon_pong.setCallbacks(callbacks)
  engines.tank_1990.setCallbacks(callbacks)
}

export function selectActiveGameEngine(gameId: SwarmGameId): SwarmMiniGame {
  activeGameId = gameId in engines ? gameId : 'space_shooter'
  return engines[activeGameId]
}

export function getActiveGameEngine(): SwarmMiniGame {
  return engines[activeGameId]
}

export function registerSwarmSeedPositions(positions: Float32Array): void {
  seedCloudPositions = positions
}

export function getSwarmSeedPositions(): Float32Array | undefined {
  return seedCloudPositions ?? undefined
}

export function setFallbackShipTargets(targets: FallbackShipTargets): void {
  fallbackTargets = targets
}

export function readFallbackShipTargets(): FallbackShipTargets {
  return fallbackTargets
}
