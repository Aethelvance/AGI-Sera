import { describe, expect, it } from 'vitest'
import { DEFAULT_SWARM_CONFIG } from '../../../avatar/domain/SwarmConfig'
import { ParticleHologramEngine } from '../../../particles/infrastructure/ParticleHologramEngine'
import { balanceLyricRows, ParticleKaraokeEngine } from './ParticleKaraokeEngine'

describe('balanceLyricRows', () => {
  const charMeasure = (text: string) => text.length * 10

  it('keeps short verses on a single centered row', () => {
    const words = ['Para', 'siempre,', 'bebé'].map((text) => ({ text }))
    const rows = balanceLyricRows(words, charMeasure, 300)
    expect(rows).toHaveLength(1)
    expect(rows[0].map((w) => w.text).join(' ')).toBe('Para siempre, bebé')
  })

  it('avoids orphan last words by balancing two rows near punctuation', () => {
    const words = ['Arrebatao', 'es', 'otra', 'vuelta,', 'es', 'otra', 'vuelta'].map((text) => ({
      text,
    }))
    // Greedy wrapping at maxWidth=350 would fit 6 words on row 1 and leave "vuelta" alone on row 2
    const rows = balanceLyricRows(words, charMeasure, 350)
    expect(rows).toHaveLength(2)
    expect(rows[0].map((w) => w.text).join(' ')).toBe('Arrebatao es otra vuelta,')
    expect(rows[1].map((w) => w.text).join(' ')).toBe('es otra vuelta')
  })

  it('splits very long verses evenly across 3 rows without a single-word orphan', () => {
    const words = [
      'Esta',
      'noche',
      'nos',
      'vamos',
      'sin',
      'mirar',
      'el',
      'reloj',
      'hasta',
      'que',
      'salga',
      'el',
      'sol',
    ].map((text) => ({ text }))
    const rows = balanceLyricRows(words, charMeasure, 240)
    expect(rows).toHaveLength(3)
    expect(rows[2].length).toBeGreaterThanOrEqual(2)
  })
})

describe('Direct Hologram <-> Karaoke particle handoff', () => {
  it('hands off Volume directly to Karaoke without decaying visualBlend to cloud', () => {
    const holo = new ParticleHologramEngine()
    const karaoke = new ParticleKaraokeEngine()
    const count = DEFAULT_SWARM_CONFIG.particleCount
    const pos = new Float32Array(count * 3)
    const col = new Float32Array(count * 3)
    const meta = new Float32Array(count * 2)

    holo.showVolume(125)
    // Step during active hold window -> hologram owns stage
    const stillActive = holo.step(0.1, false, 0.2, pos, col, meta, undefined, true)
    expect(stillActive).toBe(false)
    expect(holo.getVisualBlend()).toBeGreaterThan(0.5)

    // Advance past 0.95s holdTimer with directHandoffToUnderlying=true -> hands off immediately!
    const handedOff = holo.step(1.0, false, 0.2, pos, col, meta, undefined, true)
    expect(handedOff).toBe(true)
    expect(holo.isActive()).toBe(false)

    // Karaoke adopts the exact Volume particle coordinates and locks visualBlend at 1.0
    karaoke.adoptExternalPositions(pos, meta, undefined, 1.0)
    expect(karaoke.getVisualBlend()).toBe(1)
  })
})
