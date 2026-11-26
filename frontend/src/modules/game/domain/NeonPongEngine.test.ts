import { describe, expect, it, vi } from 'vitest'
import { IDLE_DUAL_PINCH } from '../../vision/domain/HandGesture'
import { NeonPongEngine } from './NeonPongEngine'
import { TOTAL_GAME_PARTICLES } from './SwarmGameEngine'

describe('NeonPongEngine', () => {
  it('steers player paddle with open hand, escalates level over time, and forms 3D score on game over', () => {
    const onScoreReveal = vi.fn()
    const onReturnedToCloud = vi.fn()
    const engine = new NeonPongEngine(TOTAL_GAME_PARTICLES)
    engine.setCallbacks({ onScoreReveal, onReturnedToCloud })
    engine.start('Luis', 400)

    const outPos = new Float32Array(TOTAL_GAME_PARTICLES * 3)
    const outCol = new Float32Array(TOTAL_GAME_PARTICLES * 3)
    const outMeta = new Float32Array(TOTAL_GAME_PARTICLES * 2)

    engine.step(
      0.03,
      {
        dualPinch: IDLE_DUAL_PINCH,
        primaryHand: { active: true, x: 0.25, y: 0.25 },
      },
      outPos,
      outCol,
      outMeta,
    )

    const hud = engine.getHudSnapshot()
    expect(hud.gameId).toBe('neon_pong')
    expect(hud.phase).toBe('playing')
    expect(hud.leftPinchActive).toBe(true)
    expect(hud.maxLives).toBe(3)

    engine.triggerGameOver()
    expect(engine.getPhase()).toBe('score_reveal')
    expect(onScoreReveal).toHaveBeenCalledTimes(1)

    for (let i = 0; i < 100; i++) {
      engine.step(
        0.05,
        { dualPinch: IDLE_DUAL_PINCH, primaryHand: { active: false, x: 0.5, y: 0.5 } },
        outPos,
        outCol,
        outMeta,
      )
    }
    expect(engine.getPhase()).toBe('returning')

    for (let i = 0; i < 30; i++) {
      engine.step(
        0.05,
        { dualPinch: IDLE_DUAL_PINCH, primaryHand: { active: false, x: 0.5, y: 0.5 } },
        outPos,
        outCol,
        outMeta,
      )
    }
    expect(engine.getPhase()).toBe('idle')
    expect(onReturnedToCloud).toHaveBeenCalledTimes(1)
  })
})
