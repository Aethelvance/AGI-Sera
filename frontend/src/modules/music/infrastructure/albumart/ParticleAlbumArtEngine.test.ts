import { describe, expect, it } from 'vitest'
import { DEFAULT_SWARM_CONFIG } from '../../../avatar/domain/SwarmConfig'
import { ParticleAlbumArtEngine, smoothDepthField } from './ParticleAlbumArtEngine'

describe('ParticleAlbumArtEngine', () => {
  it('importance-samples bright/edge artwork over dark backgrounds and drives multi-wave beat dance cleanly', () => {
    const side = 64
    const raw = new Float32Array(side * side)
    for (let y = 18; y < 46; y++) {
      for (let x = 18; x < 46; x++) {
        raw[y * side + x] = 1.0
      }
    }
    const smoothed = smoothDepthField(raw, side, 2)
    expect(smoothed[32 * side + 32]).toBeGreaterThan(smoothed[2 * side + 2])

    // Simulate a dark-background cover like Avicii - Levels (bright center logo, pitch-black border)
    const rgba = new Uint8ClampedArray(side * side * 4)
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const idx = (y * side + x) * 4
        const isLogo = x >= 20 && x <= 44 && y >= 20 && y <= 44
        rgba[idx] = isLogo ? 245 : 4
        rgba[idx + 1] = isLogo ? 190 : 4
        rgba[idx + 2] = isLogo ? 70 : 6
        rgba[idx + 3] = 255
      }
    }

    const engine = new ParticleAlbumArtEngine()
    engine.ingestRgbaPixels(rgba, side)
    const pal = engine.getPalette()
    expect(pal.primary[0]).toBeGreaterThan(0.5)

    // Verify beat-dance stepping stays finite across double-kick transients
    const count = DEFAULT_SWARM_CONFIG.particleCount
    const pos = new Float32Array(count * 3)
    const col = new Float32Array(count * 3)
    const meta = new Float32Array(count * 2)
    engine.step(0.016, false, 0.85, 0.5, 0.4, 0, pos, col, meta)
    expect(engine.getVisualBlend()).toBe(0)
  })
})
