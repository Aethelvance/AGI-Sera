import { describe, expect, it } from 'vitest'
import { DEFAULT_SWARM_CONFIG } from '../../avatar/domain/SwarmConfig'
import { ParticleHologramEngine } from './ParticleHologramEngine'

describe('ParticleHologramEngine voice_countdown mode', () => {
  it('renders draining countdown ring and digits cleanly and dismisses back to idle', () => {
    const engine = new ParticleHologramEngine()
    const count = DEFAULT_SWARM_CONFIG.particleCount
    const pos = new Float32Array(count * 3)
    const col = new Float32Array(count * 3)
    const meta = new Float32Array(count * 2)

    engine.showVoiceCountdown(6.8, 6.8 / 7, 'Carlos', 0.45)
    expect(engine.getMode()).toBe('voice_countdown')
    expect(engine.isActive()).toBe(true)

    engine.step(0.016, false, 0, pos, col, meta)
    expect(engine.getVisualBlend()).toBeGreaterThan(0)
    // First 2600 ring particles should be visible (meta alpha > 0) and finite
    expect(meta[1]).toBeGreaterThan(0)
    expect(Number.isFinite(pos[0])).toBe(true)
    expect(Number.isFinite(pos[1])).toBe(true)
    expect(Number.isFinite(pos[2])).toBe(true)

    // Transition to final stretch (2s) & verify no NaN
    engine.showVoiceCountdown(1.5, 1.5 / 7, 'Carlos', 0.8)
    engine.step(0.016, false, 0, pos, col, meta)
    expect(Number.isFinite(col[0])).toBe(true)

    // Dismiss smoothly transitions out of voice_countdown
    engine.dismiss()
    expect(engine.getMode()).toBe('none')
  })

  it('bounds labelGlyphCache via LRU eviction to at most 16 unique labels', () => {
    const engine = new ParticleHologramEngine()
    const count = DEFAULT_SWARM_CONFIG.particleCount
    const pos = new Float32Array(count * 3)
    const col = new Float32Array(count * 3)
    const meta = new Float32Array(count * 2)

    for (let i = 0; i < 30; i++) {
      engine.showVoiceCountdown(6.5, 0.9, `Persona_${i}`, 0.3)
      engine.step(0.016, false, 0, pos, col, meta)
    }

    expect(engine.getLabelCacheSize()).toBeLessThanOrEqual(16)
    expect(engine.getLabelCacheSize()).toBeGreaterThan(0)
  })
})
