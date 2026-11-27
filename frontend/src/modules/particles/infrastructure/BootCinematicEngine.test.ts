import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SWARM_CONFIG } from '../../avatar/domain/SwarmConfig'
import {
  BOOT_ACT1_END,
  BOOT_ACT2_END,
  BOOT_ACT3_END,
  BOOT_TOTAL_DURATION,
  BootCinematicEngine,
} from './BootCinematicEngine'

describe('BootCinematicEngine', () => {
  it('progresses cleanly through all 4 acts, fires timed callbacks once, and produces finite coordinates', () => {
    const engine = new BootCinematicEngine()
    const onCameraWarmup = vi.fn()
    const onPrewarmGreeting = vi.fn()
    const onComplete = vi.fn()

    const count = DEFAULT_SWARM_CONFIG.particleCount
    const pos = new Float32Array(count * 3)
    const col = new Float32Array(count * 3)
    const meta = new Float32Array(count * 2)

    engine.start({ onCameraWarmup, onPrewarmGreeting, onComplete })
    expect(engine.isActive()).toBe(true)

    const dt = 1 / 60
    const totalFrames = Math.ceil((BOOT_TOTAL_DURATION + 0.2) / dt)
    let sawAct1 = false
    let sawAct2 = false
    let sawAct3 = false
    let sawAct4 = false

    for (let f = 0; f < totalFrames; f++) {
      if (!engine.isActive()) break
      engine.step(dt, pos, col, meta)
      const t = engine.getElapsed()
      if (t > 0.5 && t < BOOT_ACT1_END) sawAct1 = true
      if (t > BOOT_ACT1_END + 0.3 && t < BOOT_ACT2_END) sawAct2 = true
      if (t > BOOT_ACT2_END + 0.3 && t < BOOT_ACT3_END) sawAct3 = true
      if (t > BOOT_ACT3_END + 0.1 && t < BOOT_TOTAL_DURATION) sawAct4 = true

      // Sample spot-check for NaN/Infinity across partitions
      for (const idx of [0, 1200, 4500, 9000, count - 1]) {
        expect(Number.isFinite(pos[idx * 3])).toBe(true)
        expect(Number.isFinite(pos[idx * 3 + 1])).toBe(true)
        expect(Number.isFinite(pos[idx * 3 + 2])).toBe(true)
        expect(Number.isFinite(col[idx * 3])).toBe(true)
        expect(Number.isFinite(meta[idx * 2])).toBe(true)
      }
    }

    expect(sawAct1).toBe(true)
    expect(sawAct2).toBe(true)
    expect(sawAct3).toBe(true)
    expect(sawAct4).toBe(true)
    expect(onCameraWarmup).toHaveBeenCalledTimes(1)
    expect(onPrewarmGreeting).toHaveBeenCalledTimes(1)
    expect(onComplete).toHaveBeenCalledTimes(1)
    expect(engine.isActive()).toBe(false)
    expect(engine.getVisualBlend()).toBe(0)
  })

  it('skip() immediately triggers pending warmup/greeting/complete callbacks once', () => {
    const engine = new BootCinematicEngine()
    const onCameraWarmup = vi.fn()
    const onPrewarmGreeting = vi.fn()
    const onComplete = vi.fn()

    engine.start({ onCameraWarmup, onPrewarmGreeting, onComplete })
    engine.skip()
    engine.skip()

    expect(engine.isActive()).toBe(false)
    expect(onCameraWarmup).toHaveBeenCalledTimes(1)
    expect(onPrewarmGreeting).toHaveBeenCalledTimes(1)
    expect(onComplete).toHaveBeenCalledTimes(1)
  })
})
