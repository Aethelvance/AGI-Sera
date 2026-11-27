import { DEFAULT_SWARM_CONFIG } from '../../../avatar/domain/SwarmConfig'
import type { CameraBasis } from '../karaoke/ParticleKaraokeEngine'

const PARTICLE_COUNT = DEFAULT_SWARM_CONFIG.particleCount
const SAMPLE_SIDE = 224 // High-res 224x224 source sampling for crisp Sobel edges & importance distribution
const ART_BUDGET = 12200 // 12,200 sculpted particles (leaving 1,800 in Sera's living Party Aurora nebula)
const ART_WORLD_SIZE = 3.78
const MAX_ACTIVE_WAVES = 3

const DEFAULT_BASIS: CameraBasis = {
  rx: 1,
  ry: 0,
  rz: 0,
  ux: 0,
  uy: 1,
  uz: 0,
  fx: 0,
  fy: 0,
  fz: 1,
}

export interface AlbumPalette {
  readonly primary: readonly [number, number, number]
  readonly accent: readonly [number, number, number]
}

const DEFAULT_PALETTE: AlbumPalette = {
  primary: [0.32, 0.86, 1.0],
  accent: [0.95, 0.34, 0.78],
}

interface BeatWave {
  radius: number
  strength: number
  speed: number
  active: boolean
}

function hash01(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123
  return x - Math.floor(x)
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

/**
 * Separable 2-pass box blur over a square Float32Array depth map so luminance-based
 * 3D relief reads as a smooth sculptural bas-relief instead of noisy per-pixel spikes.
 */
export function smoothDepthField(src: Float32Array, side: number, radius = 3): Float32Array {
  const tmp = new Float32Array(side * side)
  const dst = new Float32Array(side * side)

  for (let y = 0; y < side; y++) {
    const row = y * side
    for (let x = 0; x < side; x++) {
      let sum = 0
      let cnt = 0
      const x0 = Math.max(0, x - radius)
      const x1 = Math.min(side - 1, x + radius)
      for (let k = x0; k <= x1; k++) {
        sum += src[row + k]
        cnt++
      }
      tmp[row + x] = sum / cnt
    }
  }

  for (let y = 0; y < side; y++) {
    const y0 = Math.max(0, y - radius)
    const y1 = Math.min(side - 1, y + radius)
    const row = y * side
    for (let x = 0; x < side; x++) {
      let sum = 0
      let cnt = 0
      for (let k = y0; k <= y1; k++) {
        sum += tmp[k * side + x]
        cnt++
      }
      dst[row + x] = sum / cnt
    }
  }

  return dst
}

/**
 * Volumetric 3D Album Artwork particle sculpture for Modo Fiesta intros, instrumental bridges,
 * and lyricless tracks:
 * - Importance-sampled from 224x224 pixels using luminance + Sobel edge detection + saturation so
 *   dark covers (e.g. Avicii - Levels) focus 3x-4x more particles on logos/subjects/edges with
 *   zero mechanical grid pattern.
 * - Adaptive 95th-percentile exposure lift + dynamic point sizing for luminous holographic clarity.
 * - Lazy camera-tracking billboard (`1 - exp(-1.55 * dt)`): orbiting reveals true Z+/Z- relief
 *   while always turning smoothly back to face the viewer.
 * - Beat-dancing groove & multi-wave "pum-pum" engine: detects rhythmic kick transients to launch
 *   up to 3 simultaneous radial waves across the 3D relief while bobbing, tilting left/right, and
 *   flexing with elastic follow-through scaled to track energy (serene on chill, groovy on EDM/perreo).
 */
export class ParticleAlbumArtEngine {
  private trackId: string | null = null
  private loadSeq = 0
  private hasArt = false
  private visualBlend = 0
  private elapsed = 0
  private coverAge = 0
  private basisInitialized = false
  private palette: AlbumPalette = DEFAULT_PALETTE

  // Rhythmic beat-dance state
  private bassAvg = 0.16
  private prevBass = 0
  private beatCooldown = 0
  private beatCount = 0
  private beatPunch = 0
  private grooveRoll = 0
  private grooveRollVel = 0
  private grooveYaw = 0
  private grooveYawVel = 0
  private groovePitch = 0
  private groovePitchVel = 0
  private readonly waves: BeatWave[] = Array.from({ length: MAX_ACTIVE_WAVES }, () => ({
    radius: 3.0,
    strength: 0,
    speed: 1.8,
    active: false,
  }))

  // Lazy camera-following basis (right, up, forward)
  private dispRx = 1
  private dispRy = 0
  private dispRz = 0
  private dispUx = 0
  private dispUy = 1
  private dispUz = 0
  private dispFx = 0
  private dispFy = 0
  private dispFz = 1

  // Live interpolated particle positions & colors
  private readonly curPos = new Float32Array(PARTICLE_COUNT * 3)
  private readonly curCol = new Float32Array(ART_BUDGET * 3)

  // Target album-space local coordinates, RGB colors, normalized radius, luminance, edge strength & point scale
  private readonly localX = new Float32Array(ART_BUDGET)
  private readonly localY = new Float32Array(ART_BUDGET)
  private readonly baseZ = new Float32Array(ART_BUDGET)
  private readonly radialDist = new Float32Array(ART_BUDGET)
  private readonly radialAngle = new Float32Array(ART_BUDGET)
  private readonly lumaArr = new Float32Array(ART_BUDGET)
  private readonly edgeArr = new Float32Array(ART_BUDGET)
  private readonly baseSize = new Float32Array(ART_BUDGET)
  private readonly targetCol = new Float32Array(ART_BUDGET * 3)
  private readonly baseAlpha = new Float32Array(ART_BUDGET)

  private sampleCanvas: HTMLCanvasElement | null = null
  private sampleCtx: CanvasRenderingContext2D | null = null

  constructor() {
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const a = (i * 2.3999632) % (Math.PI * 2)
      const r = 1.6 + hash01(i * 1.93) * 1.8
      this.curPos[i * 3] = Math.cos(a) * r
      this.curPos[i * 3 + 1] = Math.sin(a) * r * 0.8
      this.curPos[i * 3 + 2] = (hash01(i * 3.11) - 0.5) * 1.1
    }
  }

  private ensureCanvas(): CanvasRenderingContext2D | null {
    if (this.sampleCtx) return this.sampleCtx
    if (typeof document === 'undefined') return null
    const c = document.createElement('canvas')
    c.width = SAMPLE_SIDE
    c.height = SAMPLE_SIDE
    this.sampleCanvas = c
    this.sampleCtx = c.getContext('2d', { willReadFrequently: true })
    return this.sampleCtx
  }

  hasArtwork(): boolean {
    return this.hasArt
  }

  getTrackId(): string | null {
    return this.trackId
  }

  getVisualBlend(): number {
    return this.visualBlend
  }

  getPalette(): AlbumPalette {
    return this.palette
  }

  clear(): void {
    this.loadSeq++
    this.trackId = null
    this.hasArt = false
    this.palette = DEFAULT_PALETTE
  }

  resetBlend(): void {
    this.visualBlend = 0
  }

  async loadCoverForTrack(trackId: string): Promise<boolean> {
    if (this.trackId === trackId && this.hasArt) {
      return true
    }
    const seq = ++this.loadSeq
    this.trackId = trackId

    try {
      const resp = await fetch(`/api/v1/music/cover/${encodeURIComponent(trackId)}`)
      if (seq !== this.loadSeq) return false
      if (resp.status === 204 || !resp.ok) {
        this.hasArt = false
        this.palette = DEFAULT_PALETTE
        return false
      }
      const blob = await resp.blob()
      if (seq !== this.loadSeq || blob.size < 32) return false

      const ctx = this.ensureCanvas()
      if (!ctx || !this.sampleCanvas) return false

      if (typeof createImageBitmap === 'function') {
        const bitmap = await createImageBitmap(blob)
        if (seq !== this.loadSeq) {
          bitmap.close()
          return false
        }
        ctx.clearRect(0, 0, SAMPLE_SIDE, SAMPLE_SIDE)
        ctx.drawImage(bitmap, 0, 0, SAMPLE_SIDE, SAMPLE_SIDE)
        bitmap.close()
      } else {
        const url = URL.createObjectURL(blob)
        try {
          const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image()
            el.onload = () => resolve(el)
            el.onerror = () => reject(new Error('cover decode failed'))
            el.src = url
          })
          if (seq !== this.loadSeq) return false
          ctx.clearRect(0, 0, SAMPLE_SIDE, SAMPLE_SIDE)
          ctx.drawImage(img, 0, 0, SAMPLE_SIDE, SAMPLE_SIDE)
        } finally {
          URL.revokeObjectURL(url)
        }
      }

      const rgba = ctx.getImageData(0, 0, SAMPLE_SIDE, SAMPLE_SIDE).data
      this.ingestRgbaPixels(rgba, SAMPLE_SIDE)
      this.hasArt = true
      this.coverAge = 0
      return true
    } catch {
      if (seq === this.loadSeq) {
        this.hasArt = false
        this.palette = DEFAULT_PALETTE
      }
      return false
    }
  }

  /**
   * Importance-samples `ART_BUDGET` particles from an RGBA buffer (default 224x224) using
   * luminance + Sobel edge magnitude + color saturation, eliminating dead grid pixels on dark covers.
   */
  ingestRgbaPixels(rgba: Uint8ClampedArray, side = SAMPLE_SIDE): void {
    const totalPx = side * side
    const lumaGrid = new Float32Array(totalPx)
    const satGrid = new Float32Array(totalPx)
    const rawR = new Float32Array(totalPx)
    const rawG = new Float32Array(totalPx)
    const rawB = new Float32Array(totalPx)
    const rawDepth = new Float32Array(totalPx)

    // 12 hue buckets for dominant album palette extraction
    const bucketWeight = new Float32Array(12)
    const bucketR = new Float32Array(12)
    const bucketG = new Float32Array(12)
    const bucketB = new Float32Array(12)

    // Luma histogram (64 bins) for fast 95th-percentile adaptive exposure normalization
    const lumaHist = new Uint32Array(64)

    for (let i = 0; i < totalPx; i++) {
      const p4 = i * 4
      const r = rgba[p4] / 255
      const g = rgba[p4 + 1] / 255
      const b = rgba[p4 + 2] / 255

      const maxC = Math.max(r, g, b)
      const minC = Math.min(r, g, b)
      const delta = maxC - minC
      const sat = maxC > 1e-4 ? delta / maxC : 0
      const luma = 0.299 * r + 0.587 * g + 0.114 * b

      rawR[i] = r
      rawG[i] = g
      rawB[i] = b
      lumaGrid[i] = luma
      satGrid[i] = sat
      rawDepth[i] = luma * 0.78 + sat * 0.22

      const bin = Math.min(63, Math.floor(luma * 63))
      lumaHist[bin]++

      if (sat > 0.18 && luma > 0.1 && luma < 0.96) {
        let hue = 0
        if (delta > 1e-4) {
          if (maxC === r) hue = ((g - b) / delta + (g < b ? 6 : 0)) / 6
          else if (maxC === g) hue = ((b - r) / delta + 2) / 6
          else hue = ((r - g) / delta + 4) / 6
        }
        const bi = Math.min(11, Math.floor(hue * 12))
        const w = sat * (0.4 + luma)
        bucketWeight[bi] += w
        bucketR[bi] += r * w
        bucketG[bi] += g * w
        bucketB[bi] += b * w
      }
    }

    // Find 95th-percentile luminance so dark moody covers still pop like crisp neon holograms
    const p95Target = Math.floor(totalPx * 0.95)
    let accum = 0
    let p95Luma = 0.85
    for (let b = 0; b < 64; b++) {
      accum += lumaHist[b]
      if (accum >= p95Target) {
        p95Luma = Math.max(0.28, (b + 0.5) / 64)
        break
      }
    }
    const exposureGain = Math.min(2.15, Math.max(1.05, 1.08 / p95Luma))

    // Sobel edge magnitude on luminance grid -> highlights logos, typography, faces & silhouettes
    const edgeGrid = new Float32Array(totalPx)
    for (let y = 1; y < side - 1; y++) {
      const row = y * side
      const rowUp = (y - 1) * side
      const rowDn = (y + 1) * side
      for (let x = 1; x < side - 1; x++) {
        const tl = lumaGrid[rowUp + x - 1]
        const tc = lumaGrid[rowUp + x]
        const tr = lumaGrid[rowUp + x + 1]
        const ml = lumaGrid[row + x - 1]
        const mr = lumaGrid[row + x + 1]
        const bl = lumaGrid[rowDn + x - 1]
        const bc = lumaGrid[rowDn + x]
        const br = lumaGrid[rowDn + x + 1]
        const gx = -tl - 2 * ml - bl + tr + 2 * mr + br
        const gy = -tl - 2 * tc - tr + bl + 2 * bc + br
        edgeGrid[row + x] = clamp01(Math.hypot(gx, gy) * 1.15)
      }
    }

    // Two smooth blur passes produce sculptural 3D depth relief
    const pass1 = smoothDepthField(rawDepth, side, 3)
    const smoothDepth = smoothDepthField(pass1, side, 3)

    // Compute importance weight CDF across all pixels (concentrates particles on visible content & edges!)
    const cdf = new Float32Array(totalPx)
    let totalWeight = 0
    for (let y = 0; y < side; y++) {
      const ny = (y / (side - 1)) * 2 - 1
      const row = y * side
      for (let x = 0; x < side; x++) {
        const nx = (x / (side - 1)) * 2 - 1
        const i = row + x
        const edgeX = Math.max(0, Math.abs(nx) - 0.88) / 0.12
        const edgeY = Math.max(0, Math.abs(ny) - 0.88) / 0.12
        const cornerDist = Math.hypot(edgeX, edgeY)
        const borderMask = clamp01(1 - Math.max(0, cornerDist - 0.35) / 0.72)

        const luma = lumaGrid[i]
        const sat = satGrid[i]
        const edge = edgeGrid[i]
        // Very dark empty background gets minimal density (~0.018), while visible colors & Sobel edges get 15x-45x density!
        const w =
          borderMask *
          (0.018 + Math.pow(luma, 1.08) * 0.62 + edge * 1.55 + sat * Math.sqrt(luma) * 0.42)
        totalWeight += w
        cdf[i] = totalWeight
      }
    }

    // Stratified deterministic importance sampling (low-discrepancy + organic sub-pixel jitter -> ZERO grid lines!)
    const sampledIndices = new Int32Array(ART_BUDGET)
    let depthSampleSum = 0
    let cursor = 0
    for (let k = 0; k < ART_BUDGET; k++) {
      const target = ((k + hash01(k * 2.17) * 0.92) / ART_BUDGET) * totalWeight
      while (cursor < totalPx - 1 && cdf[cursor] < target) {
        cursor++
      }
      sampledIndices[k] = cursor
      depthSampleSum += smoothDepth[cursor]
    }
    const meanDepth = depthSampleSum / ART_BUDGET

    // Sort sampled indices left-to-right by X so morph handoffs to/from Karaoke unweave cleanly left-to-right!
    const sortOrder = Array.from({ length: ART_BUDGET }, (_, k) => k)
    sortOrder.sort((a, b) => (sampledIndices[a] % side) - (sampledIndices[b] % side))

    const halfWorld = ART_WORLD_SIZE * 0.5
    const pxWorld = ART_WORLD_SIZE / (side - 1)

    for (let dstIdx = 0; dstIdx < ART_BUDGET; dstIdx++) {
      const px = sampledIndices[sortOrder[dstIdx]]
      const gx = px % side
      const gy = Math.floor(px / side)

      // Organic stipple jitter (±0.85 pixel) destroys any mechanical raster grid lines
      const jx = (hash01(dstIdx * 1.73 + px * 0.11) - 0.5) * pxWorld * 1.7
      const jy = (hash01(dstIdx * 2.91 + px * 0.17) - 0.5) * pxWorld * 1.7
      const nx = (gx / (side - 1)) * 2 - 1
      const ny = (gy / (side - 1)) * 2 - 1

      this.localX[dstIdx] = nx * halfWorld + jx
      this.localY[dstIdx] = -ny * halfWorld + jy

      const rDist = Math.hypot(nx, ny)
      this.radialDist[dstIdx] = rDist
      this.radialAngle[dstIdx] = Math.atan2(-ny, nx)

      const edgeX = Math.max(0, Math.abs(nx) - 0.87) / 0.13
      const edgeY = Math.max(0, Math.abs(ny) - 0.87) / 0.13
      const cornerDist = Math.hypot(edgeX, edgeY)
      const edgeFade = clamp01(1 - Math.max(0, cornerDist - 0.35) / 0.72)

      const luma = lumaGrid[px]
      const edge = edgeGrid[px]
      const relDepth = smoothDepth[px] - meanDepth
      const domeCurve = (1 - Math.min(1, rDist * rDist) * 0.32) * 0.15

      // Hybrid sculptural relief: smooth volumetric Z + crisp Sobel contour pop (+0.15)
      this.baseZ[dstIdx] =
        Math.max(-0.46, Math.min(0.62, relDepth * 1.48 + edge * 0.16 + domeCurve)) * edgeFade
      this.lumaArr[dstIdx] = luma
      this.edgeArr[dstIdx] = edge

      // Adaptive gamma-lifted vibrance for radiant holographic colors
      const r0 = Math.pow(clamp01(rawR[px] * exposureGain), 0.86)
      const g0 = Math.pow(clamp01(rawG[px] * exposureGain), 0.86)
      const b0 = Math.pow(clamp01(rawB[px] * exposureGain), 0.86)
      const avg = (r0 + g0 + b0) / 3
      const vib = 1.28
      const cr = clamp01(avg + (r0 - avg) * vib)
      const cg = clamp01(avg + (g0 - avg) * vib)
      const cb = clamp01(avg + (b0 - avg) * vib)

      const edgeBoost = 1.0 + edge * 0.28
      const i3 = dstIdx * 3
      this.targetCol[i3] = Math.min(1.42, (cr * 1.08 + 0.04) * edgeBoost * edgeFade)
      this.targetCol[i3 + 1] = Math.min(1.42, (cg * 1.08 + 0.04) * edgeBoost * edgeFade)
      this.targetCol[i3 + 2] = Math.min(1.42, (cb * 1.08 + 0.05) * edgeBoost * edgeFade)

      // Larger velvety dots for smooth color fills, crisp radiant dots on bright Sobel edges
      this.baseSize[dstIdx] = 1.12 + luma * 0.34 + edge * 0.22
      this.baseAlpha[dstIdx] = edgeFade * Math.min(0.98, 0.56 + 0.42 * Math.pow(clamp01(luma * 1.35 + edge * 0.45), 0.52))

      if (!this.hasArt) {
        this.curCol[i3] = this.targetCol[i3]
        this.curCol[i3 + 1] = this.targetCol[i3 + 1]
        this.curCol[i3 + 2] = this.targetCol[i3 + 2]
      }
    }

    // Extract top 2 well-separated dominant colors for Sera's Party Aurora Nebula
    let best1 = -1
    let best1W = 0
    for (let i = 0; i < 12; i++) {
      if (bucketWeight[i] > best1W) {
        best1W = bucketWeight[i]
        best1 = i
      }
    }
    let best2 = -1
    let best2W = 0
    for (let i = 0; i < 12; i++) {
      const dist = best1 >= 0 ? Math.min(Math.abs(i - best1), 12 - Math.abs(i - best1)) : 6
      if (dist >= 2 && bucketWeight[i] > best2W) {
        best2W = bucketWeight[i]
        best2 = i
      }
    }

    if (best1 >= 0 && best1W > 8) {
      const p: [number, number, number] = [
        clamp01((bucketR[best1] / best1W) * 1.15),
        clamp01((bucketG[best1] / best1W) * 1.15),
        clamp01((bucketB[best1] / best1W) * 1.15),
      ]
      const a: [number, number, number] =
        best2 >= 0 && best2W > 4
          ? [
              clamp01((bucketR[best2] / best2W) * 1.15),
              clamp01((bucketG[best2] / best2W) * 1.15),
              clamp01((bucketB[best2] / best2W) * 1.15),
            ]
          : [clamp01(1 - p[0] * 0.42), clamp01(0.45 + p[2] * 0.5), clamp01(0.55 + p[0] * 0.45)]
      this.palette = { primary: p, accent: a }
    } else {
      this.palette = DEFAULT_PALETTE
    }
  }

  /**
   * Adopts live 3D particle coordinates from Karaoke or a Hologram so transitioning into
   * the 3D Album Art melts seamlessly without ever collapsing into the cloud.
   */
  adoptExternalPositions(
    livePos: Float32Array,
    liveMeta: Float32Array,
    camBasis: CameraBasis = DEFAULT_BASIS,
    startBlend = 0.96,
  ): void {
    const valid: number[] = []
    const proj: number[] = []
    const count = Math.min(PARTICLE_COUNT, Math.floor(livePos.length / 3), Math.floor(liveMeta.length / 2))
    const rx = camBasis.rx
    const ry = camBasis.ry
    const rz = camBasis.rz

    for (let i = 0; i < count; i++) {
      if (liveMeta[i * 2 + 1] >= 0) {
        valid.push(i)
        const i3 = i * 3
        proj.push(livePos[i3] * rx + livePos[i3 + 1] * ry + livePos[i3 + 2] * rz)
      }
    }

    if (valid.length > 0) {
      const order = Array.from({ length: valid.length }, (_, k) => k)
      order.sort((a, b) => proj[a] - proj[b])
      const sortedCount = order.length

      // Map outgoing left-to-right particles monotonically onto left-to-right sorted album particles!
      for (let idx = 0; idx < ART_BUDGET; idx++) {
        const srcIdx = valid[order[Math.floor((idx * sortedCount) / ART_BUDGET)]]
        const s3 = srcIdx * 3
        const i3 = idx * 3
        this.curPos[i3] = livePos[s3]
        this.curPos[i3 + 1] = livePos[s3 + 1]
        this.curPos[i3 + 2] = livePos[s3 + 2]
      }
    }

    this.coverAge = 0
    this.snapBasis(camBasis)
    this.visualBlend = Math.max(this.visualBlend, Math.min(1, startBlend))
  }

  private snapBasis(b: CameraBasis): void {
    this.dispRx = b.rx
    this.dispRy = b.ry
    this.dispRz = b.rz
    this.dispUx = b.ux
    this.dispUy = b.uy
    this.dispUz = b.uz
    this.dispFx = b.fx
    this.dispFy = b.fy
    this.dispFz = b.fz
    this.basisInitialized = true
  }

  private updateLazyBillboardBasis(dt: number, cam: CameraBasis): void {
    if (!this.basisInitialized) {
      this.snapBasis(cam)
      return
    }
    const follow = 1 - Math.exp(-1.55 * dt)

    // Scalar-only orthonormal basis update (zero tuple allocations at 60 FPS)
    let fx = this.dispFx + (cam.fx - this.dispFx) * follow
    let fy = this.dispFy + (cam.fy - this.dispFy) * follow
    let fz = this.dispFz + (cam.fz - this.dispFz) * follow
    const fLen = Math.hypot(fx, fy, fz)
    if (fLen < 1e-6) {
      fx = 0
      fy = 0
      fz = 1
    } else {
      fx /= fLen
      fy /= fLen
      fz /= fLen
    }

    const rawUx = this.dispUx + (cam.ux - this.dispUx) * follow
    const rawUy = this.dispUy + (cam.uy - this.dispUy) * follow
    const rawUz = this.dispUz + (cam.uz - this.dispUz) * follow

    let rx = rawUy * fz - rawUz * fy
    let ry = rawUz * fx - rawUx * fz
    let rz = rawUx * fy - rawUy * fx
    const rLen = Math.hypot(rx, ry, rz)
    if (rLen < 1e-6) {
      rx = 1
      ry = 0
      rz = 0
    } else {
      rx /= rLen
      ry /= rLen
      rz /= rLen
    }

    let ux = fy * rz - fz * ry
    let uy = fz * rx - fx * rz
    let uz = fx * ry - fy * rx
    const uLen = Math.hypot(ux, uy, uz)
    if (uLen < 1e-6) {
      ux = 0
      uy = 1
      uz = 0
    } else {
      ux /= uLen
      uy /= uLen
      uz /= uLen
    }

    this.dispRx = rx
    this.dispRy = ry
    this.dispRz = rz
    this.dispUx = ux
    this.dispUy = uy
    this.dispUz = uz
    this.dispFx = fx
    this.dispFy = fy
    this.dispFz = fz
  }

  private spawnBeatWave(strength: number): void {
    // Reuse inactive slot or replace the furthest wave (loop avoids closure allocations)
    let slot = this.waves[0]
    let foundInactive = false
    for (let i = 0; i < MAX_ACTIVE_WAVES; i++) {
      const w = this.waves[i]
      if (!w.active) {
        slot = w
        foundInactive = true
        break
      }
      if (w.radius > slot.radius) {
        slot = w
      }
    }
    if (!foundInactive && slot.radius < 0) {
      slot = this.waves[0]
    }
    slot.radius = 0.02
    slot.strength = Math.min(1.15, strength)
    slot.speed = 1.65 + strength * 0.45
    slot.active = true
  }

  step(
    dt: number,
    activeWanted: boolean,
    bass: number,
    mid: number,
    treble: number,
    exitProgress: number,
    outPos: Float32Array,
    outCol: Float32Array,
    outMeta: Float32Array,
    cameraBasis: CameraBasis = DEFAULT_BASIS,
  ): void {
    this.elapsed += dt
    this.coverAge += dt
    this.beatCooldown = Math.max(0, this.beatCooldown - dt)

    const wantBlend = activeWanted && this.hasArt ? 1 : 0
    const blendRate = wantBlend > this.visualBlend ? 5.6 : 3.8
    this.visualBlend += (wantBlend - this.visualBlend) * Math.min(1, dt * blendRate)
    if (this.visualBlend < 0.002) {
      this.visualBlend = 0
      return
    }

    this.updateLazyBillboardBasis(dt, cameraBasis)

    // Real-time adaptive beat detection ("pum-pum" kick transients!)
    this.bassAvg += (bass - this.bassAvg) * Math.min(1, dt * 2.4)
    const beatThreshold = Math.max(0.24, this.bassAvg * 1.22 + 0.065)
    const bassRise = bass - this.prevBass
    if (bass > beatThreshold && bassRise > 0.045 && this.beatCooldown <= 0) {
      this.beatCooldown = 0.23 // Supports up to ~260 BPM double-kicks without jitter
      this.beatCount++
      const hitPower = Math.min(1.0, (bass - this.bassAvg * 0.55) * 1.45)
      this.beatPunch = Math.min(1.0, Math.max(this.beatPunch, hitPower))

      // Alternating left/right rhythmic dance impulse (head-nod + shoulder-groove sway!)
      const side = this.beatCount % 2 === 0 ? 1 : -1
      this.grooveRollVel += side * (0.68 + hitPower * 0.55)
      this.grooveYawVel += side * (0.95 + hitPower * 0.72)
      this.groovePitchVel -= 0.72 + hitPower * 0.62 // Subtle energetic nod forward on each "pum"
      this.spawnBeatWave(0.75 + hitPower * 0.45)
    }
    this.prevBass = bass
    this.beatPunch *= Math.exp(-5.4 * dt)

    // Spring-damper dance physics (snappy groove bounce, zero dizzying spin)
    const springK = 28.0
    const dampD = 5.8
    this.grooveRollVel += (-springK * this.grooveRoll - dampD * this.grooveRollVel) * dt
    this.grooveRoll = Math.max(-0.18, Math.min(0.18, this.grooveRoll + this.grooveRollVel * dt))

    this.grooveYawVel += (-22.0 * this.grooveYaw - 5.2 * this.grooveYawVel) * dt
    this.grooveYaw = Math.max(-0.28, Math.min(0.28, this.grooveYaw + this.grooveYawVel * dt))

    this.groovePitchVel += (-30.0 * this.groovePitch - 6.4 * this.groovePitchVel) * dt
    this.groovePitch = Math.max(-0.16, Math.min(0.16, this.groovePitch + this.groovePitchVel * dt))

    // Advance active radial beat waves
    let anyWaveActive = false
    for (let w = 0; w < MAX_ACTIVE_WAVES; w++) {
      const wave = this.waves[w]
      if (!wave.active) continue
      wave.radius += dt * wave.speed
      wave.strength *= Math.exp(-1.55 * dt)
      if (wave.radius > 1.75 || wave.strength < 0.015) {
        wave.active = false
        wave.strength = 0
      } else {
        anyWaveActive = true
      }
    }

    const t = this.elapsed
    // Combine organic floating sway + rhythmic dance groove
    const energy = clamp01(this.bassAvg * 1.45 + mid * 0.45)
    const yaw = Math.sin(t * 0.56) * (0.14 + energy * 0.06) + this.grooveYaw
    const pitch = Math.cos(t * 0.43) * (0.055 + energy * 0.025) + this.groovePitch
    const roll = Math.sin(t * 0.78) * (0.025 + energy * 0.02) + this.grooveRoll

    const cosY = Math.cos(yaw)
    const sinY = Math.sin(yaw)
    const cosP = Math.cos(pitch)
    const sinP = Math.sin(pitch)
    const cosR = Math.cos(roll)
    const sinR = Math.sin(roll)

    const rx = this.dispRx
    const ry = this.dispRy
    const rz = this.dispRz
    const ux = this.dispUx
    const uy = this.dispUy
    const uz = this.dispUz
    const fx = this.dispFx
    const fy = this.dispFy
    const fz = this.dispFz

    const basePosSpring = 1 - Math.exp(-14.0 * dt)
    const colSpring = 1 - Math.exp(-8.0 * dt)
    const inMaterialize = this.coverAge < 0.95

    // Elastic squash-and-stretch bounce on each beat ("pum!" expands horizontally & pops slightly up)
    const scaleX = 1.0 + this.beatPunch * 0.068 + bass * 0.022
    const scaleY = 1.0 + this.beatPunch * 0.044 + bass * 0.018
    const depthScale = 1.05 + mid * 0.42 + bass * 0.28 + this.beatPunch * 0.32
    const bounceY = Math.sin(t * 0.9) * 0.06 + this.beatPunch * 0.11

    for (let i = 0; i < ART_BUDGET; i++) {
      const i3 = i * 3
      const i2 = i * 2
      const rDist = this.radialDist[i]
      const luma = this.lumaArr[i]
      const edge = this.edgeArr[i]

      // Accumulate all simultaneous concentric beat waves ("pum-pum" double ripples!)
      let waveHit = 0
      if (anyWaveActive) {
        for (let w = 0; w < MAX_ACTIVE_WAVES; w++) {
          const wave = this.waves[w]
          if (!wave.active) continue
          const d = Math.abs(rDist - wave.radius)
          if (d < 0.25) {
            const bell = 1 - d / 0.25
            waveHit += bell * bell * wave.strength
          }
        }
      }

      // Radial liquid materialization wave when artwork first enters or changes tracks
      let spring = basePosSpring
      let matArcZ = 0
      let matFlash = 0
      if (inMaterialize) {
        const delay = rDist * 0.22
        const localAge = this.coverAge - delay
        if (localAge <= 0) {
          spring = 1 - Math.exp(-4.0 * dt)
        } else {
          const p = clamp01(localAge / 0.55)
          const smooth = p * p * (3 - 2 * p)
          spring = 1 - Math.exp(-(10.0 + smooth * 11.0) * dt)
          const bell = Math.sin(p * Math.PI)
          matArcZ = bell * 0.26
          matFlash = bell * 0.28
        }
      }

      // Elastic outer-edge follow-through makes the 3D sculpture dance like living holographic fabric
      const flexDelay = rDist * rDist
      const flexTwist = this.grooveRoll * flexDelay * 0.14
      const lxRaw = this.localX[i] * scaleX
      const lyRaw = this.localY[i] * scaleY + bounceY - this.beatPunch * flexDelay * 0.05

      // Apply 2D dance roll (with subtle edge follow-through)
      const lxRoll = lxRaw * cosR - lyRaw * sinR + Math.sin(this.radialAngle[i]) * flexTwist
      const lyRoll = lxRaw * sinR + lyRaw * cosR

      const lz0 =
        this.baseZ[i] * depthScale +
        waveHit * 0.34 +
        matArcZ +
        Math.sin(t * 2.1 - rDist * 4.0) * (0.02 + bass * 0.045)

      // Apply 3D yaw + pitch groove tilt before projecting into lazy camera basis
      const lx1 = lxRoll * cosY + lz0 * sinY
      const lz1 = -lxRoll * sinY + lz0 * cosY
      const ly2 = lyRoll * cosP - lz1 * sinP
      const lz2 = lyRoll * sinP + lz1 * cosP + 0.2

      const tx = lx1 * rx + ly2 * ux + lz2 * fx
      const ty = lx1 * ry + ly2 * uy + lz2 * fy
      const tz = lx1 * rz + ly2 * uz + lz2 * fz

      this.curPos[i3] += (tx - this.curPos[i3]) * spring
      this.curPos[i3 + 1] += (ty - this.curPos[i3 + 1]) * spring
      this.curPos[i3 + 2] += (tz - this.curPos[i3 + 2]) * spring

      outPos[i3] = this.curPos[i3]
      outPos[i3 + 1] = this.curPos[i3 + 1]
      outPos[i3 + 2] = this.curPos[i3 + 2]

      this.curCol[i3] += (this.targetCol[i3] - this.curCol[i3]) * colSpring
      this.curCol[i3 + 1] += (this.targetCol[i3 + 1] - this.curCol[i3 + 1]) * colSpring
      this.curCol[i3 + 2] += (this.targetCol[i3 + 2] - this.curCol[i3 + 2]) * colSpring

      if (exitProgress > 0.02) {
        const eBoost = 1.02 + exitProgress * 0.42
        outCol[i3] = eBoost
        outCol[i3 + 1] = eBoost
        outCol[i3 + 2] = eBoost
        outMeta[i2] = 1.05
        outMeta[i2 + 1] = 0.94 * this.baseAlpha[i]
      } else {
        const sparkle =
          (luma > 0.48 || edge > 0.35) && treble > 0.2
            ? Math.max(0, Math.sin(t * 10.5 + i * 0.37)) * treble * 0.44
            : 0
        const glow = 1.0 + waveHit * 0.42 + this.beatPunch * 0.14 + sparkle + matFlash
        outCol[i3] = Math.min(1.55, this.curCol[i3] * glow)
        outCol[i3 + 1] = Math.min(1.55, this.curCol[i3 + 1] * glow)
        outCol[i3 + 2] = Math.min(1.55, this.curCol[i3 + 2] * glow)
        outMeta[i2] = this.baseSize[i] + waveHit * 0.28 + this.beatPunch * 0.12 + sparkle * 0.24
        outMeta[i2 + 1] = Math.min(0.99, this.baseAlpha[i] * (0.96 + waveHit * 0.22 + matFlash * 0.2))
      }
    }

    // Remaining ~1,800 particles stay seamlessly inside Sera's rimless Party Aurora Nebula!
    for (let i = ART_BUDGET; i < PARTICLE_COUNT; i++) {
      const i2 = i * 2
      outMeta[i2] = 1.0
      outMeta[i2 + 1] = -1.0
    }
  }
}
