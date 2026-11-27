import { describe, expect, it } from 'vitest'
import {
  GRAPHICS_SPECS,
  classifyGraphicsTier,
  computeResponsiveCameraScale,
  stepDownGraphicsTier,
} from './GraphicsQualityProfile'

describe('GraphicsQualityProfile', () => {
  it('classifies dedicated RTX desktop, laptop/flagship mobile, integrated institute PC, and low-end devices', () => {
    expect(
      classifyGraphicsTier({
        renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11)',
        isMobile: false,
        hardwareConcurrency: 16,
        deviceMemoryGb: 32,
        viewportMinPx: 1080,
      }),
    ).toBe('ultra')

    expect(
      classifyGraphicsTier({
        renderer: 'Adreno (TM) 730',
        isMobile: true,
        hardwareConcurrency: 8,
        deviceMemoryGb: 8,
        viewportMinPx: 360,
      }),
    ).toBe('balanced')

    expect(
      classifyGraphicsTier({
        renderer: 'Intel(R) UHD Graphics 630',
        isMobile: false,
        hardwareConcurrency: 8,
        deviceMemoryGb: 8,
        viewportMinPx: 768,
      }),
    ).toBe('balanced')

    expect(
      classifyGraphicsTier({
        renderer: 'Google SwiftShader',
        isMobile: false,
        hardwareConcurrency: 4,
        deviceMemoryGb: 4,
        viewportMinPx: 768,
      }),
    ).toBe('low')
  })

  it('steps down quality tiers gracefully without throwing', () => {
    expect(stepDownGraphicsTier('ultra')).toBe('high')
    expect(stepDownGraphicsTier('high')).toBe('balanced')
    expect(stepDownGraphicsTier('balanced')).toBe('low')
    expect(stepDownGraphicsTier('low')).toBe('low')
    expect(GRAPHICS_SPECS.ultra.ambientGpuParticles).toBe(12_000)
    expect(GRAPHICS_SPECS.balanced.bloomEnabled).toBe(false)
  })

  it('computes responsive camera distance scale for 16:9, 4:3 projector, and portrait mobile', () => {
    expect(computeResponsiveCameraScale(16 / 9)).toBe(1.0)
    expect(computeResponsiveCameraScale(4 / 3)).toBeGreaterThan(1.08)
    expect(computeResponsiveCameraScale(4 / 3)).toBeLessThan(1.16)
    expect(computeResponsiveCameraScale(360 / 780)).toBeGreaterThanOrEqual(2.5)
    expect(computeResponsiveCameraScale(360 / 780)).toBeLessThanOrEqual(2.75)
  })
})
