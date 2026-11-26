import { describe, expect, it, vi } from 'vitest'
import { IDLE_DUAL_PINCH, IDLE_PINCH_ANCHOR } from '../../vision/domain/HandGesture'
import { TOTAL_GAME_PARTICLES } from './SwarmGameEngine'
import { TankSurvivalEngine } from './TankSurvivalEngine'

describe('TankSurvivalEngine', () => {
  it('moves orthogonally via pinch with slower auto-fire, plants immobile on fist for 6-shot burst, and resumes moving on open hand during reload', () => {
    const onShoot = vi.fn()
    const engine = new TankSurvivalEngine(TOTAL_GAME_PARTICLES)
    engine.setCallbacks({ onShoot })
    engine.start('Luis', 300)

    const outPos = new Float32Array(TOTAL_GAME_PARTICLES * 3)
    const outCol = new Float32Array(TOTAL_GAME_PARTICLES * 3)
    const outMeta = new Float32Array(TOTAL_GAME_PARTICLES * 2)

    const startPos = engine.getPlayerPosition()

    // 1. Open aim hand + Pinch move -> moves strictly along grid corridors AND auto-fires steadily (slow)
    for (let i = 0; i < 12; i++) {
      const prev = engine.getPlayerPosition()
      engine.step(
        0.04,
        {
          dualPinch: IDLE_DUAL_PINCH,
          primaryHand: IDLE_PINCH_ANCHOR,
          tankControl: {
            moveActive: true,
            moveX: 0.3,
            moveY: 0.35,
            aimActive: true,
            aimX: 0.7,
            aimY: 0.25,
            burstFist: false,
          },
        },
        outPos,
        outCol,
        outMeta,
      )
      const next = engine.getPlayerPosition()
      const dx = Math.abs(next.x - prev.x)
      const dy = Math.abs(next.y - prev.y)
      expect(dx < 1e-4 || dy < 1e-4).toBe(true)
    }

    expect(onShoot.mock.calls.length).toBeGreaterThanOrEqual(1)
    expect(onShoot.mock.calls.length).toBeLessThanOrEqual(2)
    expect(engine.getPlayerPosition().y).toBeGreaterThan(startPos.y)

    // 2. Close fist -> tank PLANTS immobile (even with pinch active!) and fires rapid 6-shot burst
    onShoot.mockClear()
    const plantedPos = engine.getPlayerPosition()
    for (let i = 0; i < 16; i++) {
      engine.step(
        0.04,
        {
          dualPinch: IDLE_DUAL_PINCH,
          primaryHand: IDLE_PINCH_ANCHOR,
          tankControl: {
            moveActive: true,
            moveX: 0.85,
            moveY: 0.25,
            aimActive: true,
            aimX: 0.75,
            aimY: 0.2,
            burstFist: true,
          },
        },
        outPos,
        outCol,
        outMeta,
      )
    }

    const posAfterFist = engine.getPlayerPosition()
    expect(posAfterFist.x).toBeCloseTo(plantedPos.x, 5)
    expect(posAfterFist.y).toBeCloseTo(plantedPos.y, 5)
    expect(onShoot).toHaveBeenCalledTimes(6)
    expect(engine.getHudSnapshot().reloading).toBe(true)
    expect(engine.getHudSnapshot().ammo).toBe(0)

    // 3. Release fist while reloading -> tank immediately resumes moving across corridors!
    for (let i = 0; i < 12; i++) {
      engine.step(
        0.04,
        {
          dualPinch: IDLE_DUAL_PINCH,
          primaryHand: IDLE_PINCH_ANCHOR,
          tankControl: {
            moveActive: true,
            moveX: 0.85,
            moveY: 0.25,
            aimActive: true,
            aimX: 0.75,
            aimY: 0.2,
            burstFist: false,
          },
        },
        outPos,
        outCol,
        outMeta,
      )
    }
    const posAfterRelease = engine.getPlayerPosition()
    expect(Math.hypot(posAfterRelease.x - plantedPos.x, posAfterRelease.y - plantedPos.y)).toBeGreaterThan(0.1)

    // 4. After reload completes, burst ammo refills to 6/6
    for (let i = 0; i < 45; i++) {
      engine.step(
        0.05,
        {
          dualPinch: IDLE_DUAL_PINCH,
          primaryHand: IDLE_PINCH_ANCHOR,
          tankControl: {
            moveActive: false,
            moveX: 0.5,
            moveY: 0.5,
            aimActive: true,
            aimX: 0.75,
            aimY: 0.2,
            burstFist: false,
          },
        },
        outPos,
        outCol,
        outMeta,
      )
    }
    expect(engine.getHudSnapshot().reloading).toBe(false)
    expect(engine.getHudSnapshot().ammo).toBe(6)
  })
})
