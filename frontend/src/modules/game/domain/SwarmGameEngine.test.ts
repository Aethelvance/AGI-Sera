import { describe, expect, it, vi } from 'vitest'
import { IDLE_DUAL_PINCH, IDLE_PINCH_ANCHOR } from '../../vision/domain/HandGesture'
import { SwarmGameEngine, TOTAL_GAME_PARTICLES } from './SwarmGameEngine'

describe('SwarmGameEngine', () => {
  it('steers both ships independently via dual pinches and escalates waves over time', () => {
    const onWaveUp = vi.fn()
    const engine = new SwarmGameEngine(TOTAL_GAME_PARTICLES)
    engine.setCallbacks({ onWaveUp })
    engine.start('Luis', 500)

    const outPos = new Float32Array(TOTAL_GAME_PARTICLES * 3)
    const outCol = new Float32Array(TOTAL_GAME_PARTICLES * 3)
    const outMeta = new Float32Array(TOTAL_GAME_PARTICLES * 2)

    engine.step(
      0.03,
      {
        dualPinch: {
          left: { active: true, x: 0.2, y: 0.5 },
          right: { active: true, x: 0.8, y: 0.4 },
          activeCount: 2,
        },
        primaryHand: IDLE_PINCH_ANCHOR,
      },
      outPos,
      outCol,
      outMeta,
    )

    const hud = engine.getHudSnapshot()
    expect(hud.gameId).toBe('space_shooter')
    expect(hud.phase).toBe('playing')
    expect(hud.playerName).toBe('Luis')
    expect(hud.leftPinchActive).toBe(true)
    expect(hud.rightPinchActive).toBe(true)

    // Advance 20 seconds -> wave must escalate from 1 to 2
    for (let i = 0; i < 400; i++) {
      engine.step(
        0.05,
        {
          dualPinch: {
            left: { active: true, x: 0.25, y: 0.78 },
            right: { active: true, x: 0.75, y: 0.78 },
            activeCount: 2,
          },
          primaryHand: IDLE_PINCH_ANCHOR,
        },
        outPos,
        outCol,
        outMeta,
      )
    }

    expect(engine.getHudSnapshot().wave).toBeGreaterThanOrEqual(2)
    expect(onWaveUp).toHaveBeenCalled()
  })

  it('forms 3D particle score targets on game over and returns cleanly to Sera cloud', () => {
    const onScoreReveal = vi.fn()
    const onReturnedToCloud = vi.fn()
    const engine = new SwarmGameEngine(TOTAL_GAME_PARTICLES)
    engine.setCallbacks({ onScoreReveal, onReturnedToCloud })
    engine.start('Ana', 100)

    const outPos = new Float32Array(TOTAL_GAME_PARTICLES * 3)
    const outCol = new Float32Array(TOTAL_GAME_PARTICLES * 3)
    const outMeta = new Float32Array(TOTAL_GAME_PARTICLES * 2)
    const idleInput = { dualPinch: IDLE_DUAL_PINCH, primaryHand: IDLE_PINCH_ANCHOR }

    engine.triggerGameOver()
    expect(engine.getPhase()).toBe('score_reveal')
    expect(onScoreReveal).toHaveBeenCalledTimes(1)

    for (let i = 0; i < 100; i++) {
      engine.step(0.05, idleInput, outPos, outCol, outMeta)
    }
    expect(engine.getPhase()).toBe('returning')
    expect(Number.isFinite(outPos[0])).toBe(true)

    for (let i = 0; i < 30; i++) {
      engine.step(0.05, idleInput, outPos, outCol, outMeta)
    }
    expect(engine.getPhase()).toBe('idle')
    expect(onReturnedToCloud).toHaveBeenCalledTimes(1)
  })
})
