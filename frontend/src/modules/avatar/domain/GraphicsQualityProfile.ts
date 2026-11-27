export type GraphicsTier = 'ultra' | 'high' | 'balanced' | 'low'

export interface GraphicsQualitySpec {
  readonly tier: GraphicsTier
  /** Uniform fraction [0..1] of the 14,000 core interactive particles drawn (no clipped shapes). */
  readonly coreDensity: number
  /** Extra 100% GPU-only ambient synaptic particles (0 CPU per-frame cost). */
  readonly ambientGpuParticles: number
  readonly maxDpr: number
  readonly bloomEnabled: boolean
  readonly bloomScale: number
  readonly bloomResolutionScale: number
  /** Built-in fragment shader halo boost compensating when post-processing Bloom is disabled. */
  readonly shaderHaloBoost: number
  readonly pointSizeBoost: number
}

export interface HardwareSignals {
  readonly renderer: string
  readonly isMobile: boolean
  readonly hardwareConcurrency: number
  readonly deviceMemoryGb: number
  readonly viewportMinPx: number
}

export const GRAPHICS_SPECS: Record<GraphicsTier, GraphicsQualitySpec> = {
  ultra: {
    tier: 'ultra',
    coreDensity: 1.0,
    ambientGpuParticles: 12_000, // 26,000 total glowing 3D particles
    maxDpr: 1.75,
    bloomEnabled: true,
    bloomScale: 0.72, // Finer, crisper glow (less muddy bloom)
    bloomResolutionScale: 0.65,
    shaderHaloBoost: 1.04,
    pointSizeBoost: 1.0,
  },
  high: {
    tier: 'high',
    coreDensity: 1.0,
    ambientGpuParticles: 6_000, // 20,000 total particles
    maxDpr: 1.5,
    bloomEnabled: true,
    bloomScale: 0.56,
    bloomResolutionScale: 0.5,
    shaderHaloBoost: 1.12,
    pointSizeBoost: 1.04,
  },
  balanced: {
    tier: 'balanced',
    coreDensity: 1.0, // Full 14,000 core particles (e.g. Galaxy S22, Intel Iris/UHD, Vega)
    ambientGpuParticles: 0,
    maxDpr: 1.25,
    bloomEnabled: false,
    bloomScale: 0,
    bloomResolutionScale: 0.5,
    shaderHaloBoost: 1.34,
    pointSizeBoost: 1.12,
  },
  low: {
    tier: 'low',
    coreDensity: 0.72, // ~10,080 uniformly sampled particles (zero clipped letters/games)
    ambientGpuParticles: 0,
    maxDpr: 1.0,
    bloomEnabled: false,
    bloomScale: 0,
    bloomResolutionScale: 0.5,
    shaderHaloBoost: 1.38,
    pointSizeBoost: 1.2,
  },
}

const ULTRA_GPU_RE =
  /rtx\s*(20[6-9]|30[6-9]|40[6-9]|50[6-9])|rx\s*(6[7-9]|7[7-9]|90)|radeon\s*pro|geforce\s*rtx|apple\s*m[2-9]\s*(pro|max|ultra)/i
const DEDICATED_GPU_RE =
  /nvidia|geforce|gtx|rtx|radeon\s*rx|arc\s*a\d|apple\s*m[1-9]|adreno\s*(7[3-9]\d|8\d\d)|apple\s*a1[6-9]/i
const WEAK_GPU_RE =
  /swiftshader|llvmpipe|software|microsoft\s*basic|intel.*(hd|uhd|gma)|mali-g5|mali-g6|adreno\s*[56]\d\d/i

export function classifyGraphicsTier(signals: HardwareSignals): GraphicsTier {
  const r = signals.renderer.trim()

  if (signals.isMobile) {
    // Flagship mobile GPUs (e.g. Galaxy S22 Adreno 730, iPhone 15+/A17+) run all 14k cleanly without Bloom
    if (
      /adreno\s*(7[3-9]\d|8\d\d)|xclipse\s*9[2-9]\d|apple\s*gpu|immortalis|mali-g7[1-9]\d/i.test(r) ||
      (signals.deviceMemoryGb >= 6 && signals.hardwareConcurrency >= 8 && !WEAK_GPU_RE.test(r))
    ) {
      return 'balanced'
    }
    return 'low'
  }

  if (ULTRA_GPU_RE.test(r)) {
    return 'ultra'
  }
  if (WEAK_GPU_RE.test(r)) {
    // Modern Intel Iris / higher-core integrated laptops run balanced (14k no-bloom) smoothly;
    // very low-core or software renderers drop to low.
    if (/swiftshader|llvmpipe|software|microsoft\s*basic/i.test(r) || signals.hardwareConcurrency <= 4) {
      return 'low'
    }
    return 'balanced'
  }
  if (DEDICATED_GPU_RE.test(r)) {
    return 'high'
  }
  if (signals.hardwareConcurrency >= 8 && signals.deviceMemoryGb >= 8) {
    return 'high'
  }
  if (signals.hardwareConcurrency <= 4 || (signals.deviceMemoryGb > 0 && signals.deviceMemoryGb <= 4)) {
    return 'low'
  }
  return 'balanced'
}

export function stepDownGraphicsTier(current: GraphicsTier): GraphicsTier {
  switch (current) {
    case 'ultra':
      return 'high'
    case 'high':
      return 'balanced'
    case 'balanced':
      return 'low'
    case 'low':
      return 'low'
  }
}

/**
 * Computes the camera distance multiplier that keeps wide 3D stages ("AGI SERA" title,
 * 3D Karaoke, 3D Album Art, and Arcade games) cleanly inside the viewport on any aspect ratio:
 *  - 16:9 / 16:10 / ultrawide (aspect >= 1.48): 1.00x (original framing unchanged)
 *  - 4:3 institute projectors (aspect ~1.33): ~1.11x
 *  - Portrait smartphones (aspect ~0.46): ~2.75x (fits full 6.3-unit AGI SERA with clean side margins)
 */
export function computeResponsiveCameraScale(aspect: number): number {
  if (!Number.isFinite(aspect) || aspect <= 0) return 1.0
  if (aspect >= 1.48) return 1.0
  const safeAspect = Math.max(0.42, aspect)
  return Math.min(2.75, Math.max(1.0, 1.48 / safeAspect))
}
