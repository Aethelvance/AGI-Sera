import { DEFAULT_SWARM_CONFIG } from '../../avatar/domain/SwarmConfig'
import type { CameraBasis } from '../../music/infrastructure/karaoke/ParticleKaraokeEngine'

const PARTICLE_COUNT = DEFAULT_SWARM_CONFIG.particleCount
const CANVAS_W = 1024
const CANVAS_H = 512

// Fixed particle partitions for zero-shuffle, zero-allocation 60 FPS cinematic choreography
const TITLE_BUDGET = 10400 // AGI + SERA + crimson hairline accent
const IRIS_RIM_COUNT = 2400
const IRIS_FIBER_COUNT = 6400
const IRIS_PUPIL_COUNT = 1600
const IRIS_TOTAL = IRIS_RIM_COUNT + IRIS_FIBER_COUNT + IRIS_PUPIL_COUNT // 10400

// Exact act timestamps (seconds) matching BootCinematicAudio & boot_greeting pre-warm
export const BOOT_ACT1_END = 1.85 // Twin Galaxy Spirals converge
export const BOOT_PINCH_END = 2.06 // Magnetic singularity compression
export const BOOT_ACT2_END = 3.12 // Awakening 3D Iris looking at the user
export const BOOT_CAMERA_WARMUP_AT = 2.55 // Silently enable camera so Sera can perceive user before greeting
export const BOOT_PREWARM_GREETING_AT = 4.25 // Pre-trigger boot_greeting (~1.3s before dissolve)
export const BOOT_ACT3_END = 4.95 // Volumetric 3D title "AGI SERA" + anamorphic sweep
export const BOOT_TOTAL_DURATION = 5.55 // Smooth swirl dissolution into electric-white Thinking cloud

export interface BootCinematicCallbacks {
  onCameraWarmup?: () => void
  onPrewarmGreeting?: () => void
  onComplete?: () => void
}

export interface BootCameraPose {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly bloomBoost: number
  readonly letterbox01: number
}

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

function hash01(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123
  return x - Math.floor(x)
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

function easeOutCubic(x: number): number {
  const t = clamp01(x)
  return 1 - (1 - t) * (1 - t) * (1 - t)
}

function easeInOutCubic(x: number): number {
  const t = clamp01(x)
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
}

/**
 * AAA video-game-style 14,000-particle boot cinematic presenting "AGI SERA":
 *  - Act 1 (0.00–1.85s): Twin logarithmic 3D galaxy spirals (starlight white + crimson ruby)
 *  - Act 2 (1.85–3.12s): Singularity pinch -> Awakening 3D luminous Iris with counter-rotating fibers
 *  - Act 3 (3.12–4.95s): Radial shockwave -> Volumetric 3D "AGI SERA" title + anamorphic crimson sweep
 *  - Act 4 (4.95–5.55s): Spiral dissolution directly into Sera's brief electric-white Thinking river
 *
 * Strictly zero heap allocations inside step() to hold rock-solid 60 FPS on desktop & mobile.
 */
export class BootCinematicEngine {
  private active = false
  private elapsed = 0
  private visualBlend = 0
  private cameraWarmupFired = false
  private prewarmGreetingFired = false
  private completeFired = false
  private callbacks: BootCinematicCallbacks = {}

  private titleReady = false
  private titleCount = 0

  // Pre-allocated zero-GC state buffers
  private readonly curPos = new Float32Array(PARTICLE_COUNT * 3)
  private readonly titlePos = new Float32Array(TITLE_BUDGET * 3)
  private readonly titleKind = new Uint8Array(TITLE_BUDGET) // 0=AGI, 1=SERA, 2=accent bar

  // Deterministic per-particle seeds for spirals, iris, shockwave, and stardust
  private readonly seedA = new Float32Array(PARTICLE_COUNT)
  private readonly seedB = new Float32Array(PARTICLE_COUNT)
  private readonly seedC = new Float32Array(PARTICLE_COUNT)
  private readonly seedD = new Float32Array(PARTICLE_COUNT)

  // Reusable camera pose output (zero per-frame allocation)
  private readonly cameraPose = {
    x: 0,
    y: 0.25,
    z: 6.2,
    bloomBoost: 0,
    letterbox01: 0,
  }

  constructor() {
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      this.seedA[i] = hash01(i * 1.13 + 0.17)
      this.seedB[i] = hash01(i * 2.37 + 1.41)
      this.seedC[i] = hash01(i * 3.91 + 2.83)
      this.seedD[i] = hash01(i * 5.29 + 0.73)
    }
  }

  start(callbacks: BootCinematicCallbacks = {}): void {
    this.ensureTitleGlyphs()
    this.active = true
    this.elapsed = 0
    this.visualBlend = 1
    this.cameraWarmupFired = false
    this.prewarmGreetingFired = false
    this.completeFired = false
    this.callbacks = callbacks

    // Seed initial particle positions along the outer twin spiral arms so frame 0 has zero pop
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const i3 = i * 3
      const arm = i & 1
      const sA = this.seedA[i]
      const sB = this.seedB[i]
      const sC = this.seedC[i]
      const baseAngle = arm * Math.PI + sA * Math.PI * 2.6
      const r = 2.8 + sA * 4.2 + (sB - 0.5) * 0.65
      this.curPos[i3] = Math.cos(baseAngle) * r
      this.curPos[i3 + 1] = Math.sin(baseAngle) * r * 0.72 + (sC - 0.5) * 0.55
      this.curPos[i3 + 2] = -2.4 + sA * 4.8
    }
  }

  skip(): void {
    if (!this.active) return
    if (!this.cameraWarmupFired) {
      this.cameraWarmupFired = true
      this.callbacks.onCameraWarmup?.()
    }
    if (!this.prewarmGreetingFired) {
      this.prewarmGreetingFired = true
      this.callbacks.onPrewarmGreeting?.()
    }
    this.active = false
    this.visualBlend = 0
    this.cameraPose.x = 0
    this.cameraPose.y = 0.25
    this.cameraPose.z = 6.2
    this.cameraPose.bloomBoost = 0
    this.cameraPose.letterbox01 = 0
    if (!this.completeFired) {
      this.completeFired = true
      this.callbacks.onComplete?.()
    }
  }

  isActive(): boolean {
    return this.active || this.visualBlend > 0.002
  }

  getElapsed(): number {
    return this.elapsed
  }

  getVisualBlend(): number {
    return this.visualBlend
  }

  getCameraPose(): BootCameraPose {
    return this.cameraPose
  }

  /**
   * Lazily rasterizes "AGI" (wide-tracked sleek subtitle) + "SERA" (architectural bold 3D hero)
   * + a razor-thin crimson underline accent into fixed particle targets.
   */
  private ensureTitleGlyphs(): void {
    if (this.titleReady) return
    this.titleReady = true
    if (typeof document === 'undefined') {
      // Headless / Vitest fallback: distribute cleanly in a horizontal title band
      this.titleCount = TITLE_BUDGET
      for (let i = 0; i < TITLE_BUDGET; i++) {
        const i3 = i * 3
        this.titlePos[i3] = (this.seedA[i] - 0.5) * 4.2
        this.titlePos[i3 + 1] = (this.seedB[i] - 0.5) * 1.1
        this.titlePos[i3 + 2] = (this.seedC[i] - 0.5) * 0.24
        this.titleKind[i] = i < 2000 ? 0 : 1
      }
      return
    }

    const canvas = document.createElement('canvas')
    canvas.width = CANVAS_W
    canvas.height = CANVAS_H
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return

    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'

    // Channel-encoded rendering:
    //   Red channel (> 140, Green < 80)  -> crimson hairline accent (kind 2)
    //   Green channel (> 140, Blue < 80) -> "AGI" top subtitle (kind 0)
    //   Blue channel (> 140)             -> "SERA" hero title (kind 1)

    // 1. Sleek wide-tracked "A  G  I" above
    ctx.fillStyle = 'rgb(0, 255, 0)'
    ctx.font = '600 54px "Inter", "Segoe UI", system-ui, sans-serif'
    const agiChars = ['A', 'G', 'I']
    const agiSpacing = 74
    const agiStartX = CANVAS_W * 0.5 - ((agiChars.length - 1) * agiSpacing) * 0.5
    for (let c = 0; c < agiChars.length; c++) {
      ctx.fillText(agiChars[c], agiStartX + c * agiSpacing, CANVAS_H * 0.31)
    }

    // 2. Hero architectural "S E R A"
    ctx.fillStyle = 'rgb(0, 0, 255)'
    ctx.font = '800 182px "Inter", "Segoe UI", system-ui, sans-serif'
    const seraChars = ['S', 'E', 'R', 'A']
    const seraSpacing = 178
    const seraStartX = CANVAS_W * 0.5 - ((seraChars.length - 1) * seraSpacing) * 0.5
    for (let c = 0; c < seraChars.length; c++) {
      ctx.fillText(seraChars[c], seraStartX + c * seraSpacing, CANVAS_H * 0.57)
    }

    // 3. Razor-thin crimson horizon bar beneath SERA
    ctx.fillStyle = 'rgb(255, 0, 0)'
    ctx.fillRect(CANVAS_W * 0.5 - 245, CANVAS_H * 0.77, 490, 5)

    const img = ctx.getImageData(0, 0, CANVAS_W, CANVAS_H).data

    const agiPts: number[] = []
    const seraPts: number[] = []
    const barPts: number[] = []

    // Sample pixels with slight organic stride
    for (let y = 0; y < CANVAS_H; y += 2) {
      for (let x = 0; x < CANVAS_W; x += 2) {
        const idx = (y * CANVAS_W + x) * 4
        if (img[idx + 3] < 90) continue
        const r = img[idx]
        const g = img[idx + 1]
        const b = img[idx + 2]
        const wx = ((x / CANVAS_W) - 0.5) * 6.3
        const wy = (0.5 - (y / CANVAS_H)) * 3.15
        if (b > 130) {
          seraPts.push(wx, wy)
        } else if (g > 130) {
          agiPts.push(wx, wy)
        } else if (r > 130) {
          barPts.push(wx, wy)
        }
      }
    }

    const agiTarget = 1850
    const barTarget = 650
    const seraTarget = TITLE_BUDGET - agiTarget - barTarget // 7900
    let writeIdx = 0

    const packGroup = (src: number[], count: number, kind: number, zDepth: number) => {
      const avail = src.length >> 1
      if (avail === 0) return
      for (let i = 0; i < count && writeIdx < TITLE_BUDGET; i++) {
        // Golden-ratio quasi-random sampling for razor-sharp uniform density
        const pick = Math.floor(((i * 0.61803398875) % 1) * avail)
        const sx = src[pick * 2]
        const sy = src[pick * 2 + 1]
        const w3 = writeIdx * 3
        this.titlePos[w3] = sx + (this.seedA[writeIdx] - 0.5) * 0.022
        this.titlePos[w3 + 1] = sy + (this.seedB[writeIdx] - 0.5) * 0.022
        // Volumetric 3D relief extrusion along Z so gentle camera sweep reveals real depth
        this.titlePos[w3 + 2] = (this.seedC[writeIdx] - 0.5) * zDepth
        this.titleKind[writeIdx] = kind
        writeIdx++
      }
    }

    packGroup(agiPts, agiTarget, 0, 0.14)
    packGroup(seraPts, seraTarget, 1, 0.28)
    packGroup(barPts, barTarget, 2, 0.08)
    this.titleCount = writeIdx
  }

  step(
    dt: number,
    outPos: Float32Array,
    outCol: Float32Array,
    outMeta: Float32Array,
    cameraBasis: CameraBasis = DEFAULT_BASIS,
  ): void {
    if (!this.active && this.visualBlend <= 0.002) {
      this.visualBlend = 0
      return
    }

    if (this.active) {
      this.elapsed += dt

      if (!this.cameraWarmupFired && this.elapsed >= BOOT_CAMERA_WARMUP_AT) {
        this.cameraWarmupFired = true
        this.callbacks.onCameraWarmup?.()
      }
      if (!this.prewarmGreetingFired && this.elapsed >= BOOT_PREWARM_GREETING_AT) {
        this.prewarmGreetingFired = true
        this.callbacks.onPrewarmGreeting?.()
      }
      if (this.elapsed >= BOOT_TOTAL_DURATION) {
        this.active = false
        this.visualBlend = 0
        this.cameraPose.x = 0
        this.cameraPose.y = 0.25
        this.cameraPose.z = 6.2
        this.cameraPose.bloomBoost = 0
        this.cameraPose.letterbox01 = 0
        if (!this.completeFired) {
          this.completeFired = true
          this.callbacks.onComplete?.()
        }
        return
      }
    }

    const t = this.elapsed
    const b = cameraBasis

    // Smooth visual blend: solid 1.0 during Acts 1-3, then silky cubic dissolution during Act 4
    if (t < BOOT_ACT3_END) {
      this.visualBlend = 1.0
    } else {
      const dissolve = smoothstep(BOOT_ACT3_END, BOOT_TOTAL_DURATION, t)
      this.visualBlend = 1.0 - dissolve
    }

    this.updateCameraPose(t)

    // Spring stiffness tuned per act (fluid spirals -> tight iris snap -> magnetic title lock -> soft swirl release)
    let springRate = 7.5
    if (t >= BOOT_ACT1_END && t < BOOT_ACT2_END) {
      springRate = t < BOOT_PINCH_END ? 15.0 : 10.5
    } else if (t >= BOOT_ACT2_END && t < BOOT_ACT3_END) {
      springRate = 11.5
    } else if (t >= BOOT_ACT3_END) {
      springRate = 4.2
    }
    const spring = 1 - Math.exp(-springRate * dt)

    if (t < BOOT_ACT1_END) {
      this.stepTwinSpirals(t, spring, b, outPos, outCol, outMeta)
    } else if (t < BOOT_ACT2_END) {
      this.stepAwakeningIris(t, spring, b, outPos, outCol, outMeta)
    } else {
      this.stepTitleAndDissolve(t, spring, b, outPos, outCol, outMeta)
    }
  }

  private updateCameraPose(t: number): void {
    // Letterbox bars open cleanly during Act 4 dissolution
    const letterIn = smoothstep(0.0, 0.35, t)
    const letterOut = 1.0 - smoothstep(BOOT_ACT3_END - 0.1, BOOT_TOTAL_DURATION, t)
    this.cameraPose.letterbox01 = letterIn * letterOut

    if (t < BOOT_ACT1_END) {
      const p = easeInOutCubic(t / BOOT_ACT1_END)
      this.cameraPose.x = -0.85 * (1 - p)
      this.cameraPose.y = 0.55 - p * 0.32
      this.cameraPose.z = 8.4 - p * 2.05
      this.cameraPose.bloomBoost = 0.18 + p * 0.22
    } else if (t < BOOT_ACT2_END) {
      const p = easeInOutCubic((t - BOOT_ACT1_END) / (BOOT_ACT2_END - BOOT_ACT1_END))
      const openFlash = Math.exp(-Math.pow((t - BOOT_PINCH_END - 0.08) / 0.16, 2))
      this.cameraPose.x = Math.sin(p * Math.PI) * 0.22
      this.cameraPose.y = 0.23 - p * 0.12
      this.cameraPose.z = 6.35 - p * 0.72
      this.cameraPose.bloomBoost = 0.24 + openFlash * 0.42
    } else if (t < BOOT_ACT3_END) {
      const p = easeOutCubic((t - BOOT_ACT2_END) / (BOOT_ACT3_END - BOOT_ACT2_END))
      const shockFlash = Math.exp(-Math.pow((t - BOOT_ACT2_END - 0.06) / 0.18, 2))
      const sweepFlash = Math.exp(-Math.pow((t - 3.95) / 0.38, 2))
      this.cameraPose.x = Math.sin(p * Math.PI) * -0.18
      this.cameraPose.y = 0.11 + p * 0.14
      this.cameraPose.z = 5.63 + p * 0.57 // lands right at initialPosition z = 6.20
      this.cameraPose.bloomBoost = 0.16 + shockFlash * 0.38 + sweepFlash * 0.18
    } else {
      const p = smoothstep(BOOT_ACT3_END, BOOT_TOTAL_DURATION, t)
      this.cameraPose.x *= 1 - p
      this.cameraPose.y = 0.25
      this.cameraPose.z = 6.2
      this.cameraPose.bloomBoost = (1 - p) * 0.14
    }
  }

  /**
   * Act 1 (0.00–1.85s): Twin 3D galaxy spirals — Starlight White vs Crimson Ruby —
   * weaving inward around the camera toward collision at the origin.
   */
  private stepTwinSpirals(
    t: number,
    spring: number,
    b: CameraBasis,
    outPos: Float32Array,
    outCol: Float32Array,
    outMeta: Float32Array,
  ): void {
    const p = clamp01(t / BOOT_ACT1_END)
    const converge = easeInOutCubic(p)
    const spin = t * (2.15 + converge * 2.4)
    const fadeIn = smoothstep(0.0, 0.32, t)

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const i3 = i * 3
      const i2 = i * 2
      const arm = i & 1 // 0 = Starlight White, 1 = Crimson Ruby
      const sA = this.seedA[i]
      const sB = this.seedB[i]
      const sC = this.seedC[i]
      const sD = this.seedD[i]

      // Inner core particles arrive faster; outer stardust trails behind as cosmic ribbon
      const radiusSpan = (1.0 - converge * 0.86) * (0.45 + sA * 4.4)
      const ribbonSpread = (sB - 0.5) * (0.62 - converge * 0.36)
      const angle = arm * Math.PI + sA * Math.PI * 2.85 - spin + ribbonSpread * 0.45

      const lx = Math.cos(angle) * (radiusSpan + ribbonSpread * 0.35)
      const ly = Math.sin(angle) * (radiusSpan * 0.72 + ribbonSpread * 0.28) + (sC - 0.5) * 0.22
      // Spirals sweep from behind/front of camera into Z = 0 plane as they collide
      const zTravel = (arm === 0 ? 1 : -1) * (1 - converge) * (sA * 3.1 - 0.6)
      const lz = zTravel + Math.sin(angle * 2.0) * (1 - converge) * 0.45 + (sD - 0.5) * 0.28

      const tx = lx * b.rx + ly * b.ux + lz * b.fx
      const ty = lx * b.ry + ly * b.uy + lz * b.fy
      const tz = lx * b.rz + ly * b.uz + lz * b.fz

      this.curPos[i3] += (tx - this.curPos[i3]) * spring
      this.curPos[i3 + 1] += (ty - this.curPos[i3 + 1]) * spring
      this.curPos[i3 + 2] += (tz - this.curPos[i3 + 2]) * spring

      outPos[i3] = this.curPos[i3]
      outPos[i3 + 1] = this.curPos[i3 + 1]
      outPos[i3 + 2] = this.curPos[i3 + 2]

      const headBoost = (1 - sA) * (0.35 + converge * 0.45)
      if (arm === 0) {
        // Ice-white / silver starlight arm
        outCol[i3] = (0.94 + headBoost * 0.5) * fadeIn
        outCol[i3 + 1] = (0.98 + headBoost * 0.52) * fadeIn
        outCol[i3 + 2] = (1.14 + headBoost * 0.45) * fadeIn
      } else {
        // Sera crimson-ruby arm with hot white core tips
        outCol[i3] = (1.28 + headBoost * 0.42) * fadeIn
        outCol[i3 + 1] = (0.14 + headBoost * 0.48) * fadeIn
        outCol[i3 + 2] = (0.34 + headBoost * 0.42) * fadeIn
      }

      outMeta[i2] = 0.72 + (1 - sA) * 0.52
      outMeta[i2 + 1] = 0.72 + headBoost * 0.4
    }
  }

  /**
   * Act 2 (1.85–3.12s): Singularity pinch -> Awakening 3D Luminous Iris.
   * Almond aperture smoothly opens like an eye waking up, with counter-rotating crimson
   * radial fibers, silver limbus ring, dark pupil, and specular starlight catchlight.
   */
  private stepAwakeningIris(
    t: number,
    spring: number,
    b: CameraBasis,
    outPos: Float32Array,
    outCol: Float32Array,
    outMeta: Float32Array,
  ): void {
    const isPinch = t < BOOT_PINCH_END
    const openT = isPinch ? 0 : clamp01((t - BOOT_PINCH_END) / (BOOT_ACT2_END - BOOT_PINCH_END))
    const openEase = easeOutCubic(openT)
    // Eyelid vertical aperture opens briskly from 0.04 -> 1.0
    const eyelid = 0.05 + 0.95 * easeOutCubic(clamp01(openT * 2.15))
    // Subtle living pupil dilation pulse
    const pupilPulse = 1.0 + Math.sin(openT * Math.PI * 2.2) * 0.08
    const outerR = 1.44 * (0.28 + 0.72 * openEase)
    const innerR = 0.44 * (0.25 + 0.75 * openEase) * pupilPulse

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const i3 = i * 3
      const i2 = i * 2
      const sA = this.seedA[i]
      const sB = this.seedB[i]
      const sC = this.seedC[i]
      const sD = this.seedD[i]

      let lx = 0
      let ly = 0
      let lz = 0
      let r = 1
      let g = 1
      let bl = 1
      let size = 0.92
      let alpha = 0.92

      if (isPinch) {
        // Tight glowing singularity compression right before the eye opens
        const pinchP = (t - BOOT_ACT1_END) / (BOOT_PINCH_END - BOOT_ACT1_END)
        const rad = (1.0 - pinchP * 0.85) * (0.12 + sA * 0.65)
        const theta = sB * Math.PI * 2 + t * 7.5
        const phi = Math.acos(2 * sC - 1)
        lx = rad * Math.sin(phi) * Math.cos(theta)
        ly = rad * Math.sin(phi) * Math.sin(theta)
        lz = rad * Math.cos(phi)
        const hot = 0.8 + pinchP * 0.75
        r = 1.35 * hot
        g = ((i & 1) === 0 ? 1.15 : 0.42) * hot
        bl = ((i & 1) === 0 ? 1.25 : 0.58) * hot
        size = 0.85 + pinchP * 0.35
        alpha = 0.95
      } else if (i < IRIS_RIM_COUNT) {
        // 1. Almond eye contour + outer silver-white orbital limbus ring
        const isAlmondLid = i < 1100
        if (isAlmondLid) {
          const u = (i / 1100) * 2 - 1 // -1..1 horizontal eye span
          const side = (i & 1) === 0 ? 1 : -1
          const arch = Math.cos(u * Math.PI * 0.5)
          lx = u * 2.15 * (0.45 + 0.55 * openEase)
          ly = side * arch * 1.18 * eyelid + (sB - 0.5) * 0.045
          lz = 0.14 + (1 - Math.abs(u)) * 0.16 + (sC - 0.5) * 0.05
          r = 1.12
          g = 1.16
          bl = 1.32
          size = 0.82 + arch * 0.28
          alpha = 0.78 * openEase
        } else {
          // Circular luminous limbus framing the iris
          const ang = sA * Math.PI * 2 + openT * 0.45
          const rad = outerR + (sB - 0.5) * 0.1
          lx = Math.cos(ang) * rad
          ly = Math.sin(ang) * rad * eyelid
          lz = 0.08 + (sC - 0.5) * 0.12
          r = 1.18
          g = 1.18
          bl = 1.28
          size = 0.94
          alpha = 0.92
        }
      } else if (i < IRIS_RIM_COUNT + IRIS_FIBER_COUNT) {
        // 2. Counter-rotating volumetric crimson-ruby iris fibers (36 organic filaments)
        const k = i - IRIS_RIM_COUNT
        const layer = k & 1 // 0 = clockwise outer, 1 = counter-clockwise inner
        const spoke = Math.floor(sA * 36)
        const baseAng = (spoke / 36) * Math.PI * 2
        const radial = sB // 0 (pupil edge) -> 1 (outer limbus)
        const swirl = (layer === 0 ? 1 : -1) * (openT * 0.95 + radial * 0.35)
        const jitter = (sC - 0.5) * 0.085
        const ang = baseAng + swirl + jitter
        const rad = innerR + radial * (outerR - innerR)

        lx = Math.cos(ang) * rad
        ly = Math.sin(ang) * rad * eyelid
        // Shallow concave 3D iris dish
        lz = 0.04 + Math.sin(radial * Math.PI) * 0.22 + (sD - 0.5) * 0.09

        // Molten hot pink-white near pupil collarette -> deep crimson ruby outward
        const nearCore = 1 - radial
        r = 1.15 + nearCore * 0.48
        g = 0.12 + nearCore * nearCore * 0.72
        bl = 0.28 + nearCore * nearCore * 0.64
        size = 0.78 + nearCore * 0.38
        alpha = 0.72 + nearCore * 0.26
      } else if (i < IRIS_TOTAL) {
        // 3. Electric pupil rim + starlight diagonal specular catchlight
        const k = i - (IRIS_RIM_COUNT + IRIS_FIBER_COUNT)
        if (k < 1200) {
          const ang = (k / 1200) * Math.PI * 2 - openT * 1.4
          const rad = innerR + (sB - 0.5) * 0.06
          lx = Math.cos(ang) * rad
          ly = Math.sin(ang) * rad * eyelid
          lz = 0.2 + (sC - 0.5) * 0.05
          r = 1.48
          g = 0.85
          bl = 0.96
          size = 1.05
          alpha = 0.98
        } else {
          // Crisp starlight catchlight reflection in upper-right quadrant of the eye
          const ang = sA * Math.PI * 2
          const rad = Math.sqrt(sB) * 0.16 * openEase
          lx = 0.34 * openEase + Math.cos(ang) * rad
          ly = 0.26 * eyelid + Math.sin(ang) * rad
          lz = 0.36 + (sC - 0.5) * 0.04
          r = 1.55
          g = 1.55
          bl = 1.65
          size = 1.15
          alpha = 0.98
        }
      } else {
        // 4. Deep-space ambient parallax stardust framing the awakening iris
        const ang = sA * Math.PI * 2 + openT * 0.12
        const rad = 2.0 + sB * 3.6
        lx = Math.cos(ang) * rad
        ly = Math.sin(ang) * rad * 0.68
        lz = -1.6 + sC * 2.8
        const isWarm = (i & 3) === 0
        r = isWarm ? 0.95 : 0.72
        g = isWarm ? 0.28 : 0.78
        bl = isWarm ? 0.42 : 0.92
        size = 0.58 + sD * 0.42
        alpha = 0.36 + sD * 0.28
      }

      const tx = lx * b.rx + ly * b.ux + lz * b.fx
      const ty = lx * b.ry + ly * b.uy + lz * b.fy
      const tz = lx * b.rz + ly * b.uz + lz * b.fz

      this.curPos[i3] += (tx - this.curPos[i3]) * spring
      this.curPos[i3 + 1] += (ty - this.curPos[i3 + 1]) * spring
      this.curPos[i3 + 2] += (tz - this.curPos[i3 + 2]) * spring

      outPos[i3] = this.curPos[i3]
      outPos[i3 + 1] = this.curPos[i3 + 1]
      outPos[i3 + 2] = this.curPos[i3 + 2]
      outCol[i3] = r
      outCol[i3 + 1] = g
      outCol[i3 + 2] = bl
      outMeta[i2] = size
      outMeta[i2 + 1] = alpha
    }
  }

  /**
   * Act 3 (3.12–4.95s): Radial Shockwave + Volumetric 3D "AGI SERA" + Anamorphic Sweep
   * Act 4 (4.95–5.55s): Graceful spiral dissolution directly into Sera's Thinking cloud.
   */
  private stepTitleAndDissolve(
    t: number,
    spring: number,
    b: CameraBasis,
    outPos: Float32Array,
    outCol: Float32Array,
    outMeta: Float32Array,
  ): void {
    const act3T = clamp01((t - BOOT_ACT2_END) / (BOOT_ACT3_END - BOOT_ACT2_END))
    const dissolveT = t > BOOT_ACT3_END ? smoothstep(BOOT_ACT3_END, BOOT_TOTAL_DURATION, t) : 0

    // Anamorphic light sweep travels from x = -3.6 -> +3.6 across "AGI SERA" between 3.45s and 4.55s
    const sweepP = clamp01((t - 3.45) / 1.1)
    const sweepX = -3.8 + sweepP * 7.6
    const sweepActive = t >= 3.42 && t <= 4.68 ? Math.sin(sweepP * Math.PI) : 0

    // Expanding shockwave ring during early Act 3 (3.12s -> 3.92s)
    const waveP = clamp01((t - BOOT_ACT2_END) / 0.82)
    const waveR = 0.45 + easeOutCubic(waveP) * 6.2
    const waveAlpha = (1 - waveP) * (1 - waveP)

    const count = Math.min(this.titleCount, TITLE_BUDGET)

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const i3 = i * 3
      const i2 = i * 2
      const sA = this.seedA[i]
      const sB = this.seedB[i]
      const sC = this.seedC[i]
      const sD = this.seedD[i]

      if (i < count) {
        let lx = this.titlePos[i3]
        let ly = this.titlePos[i3 + 1]
        let lz = 0.25 + this.titlePos[i3 + 2] + Math.sin(t * 2.8 + sA * 6.28) * 0.018

        // Act 4: Spiral wind gently unspools the letters straight into the synaptic cloud
        if (dissolveT > 0) {
          const swirl = dissolveT * (1.2 + sB * 1.6)
          const cosS = Math.cos(swirl)
          const sinS = Math.sin(swirl)
          const rx = lx * cosS - ly * sinS
          const ry = lx * sinS + ly * cosS
          const pull = 1 - dissolveT * 0.35
          lx = rx * pull + (sC - 0.5) * dissolveT * 1.4
          ly = ry * pull + (sD - 0.5) * dissolveT * 1.1
          lz += (sA - 0.5) * dissolveT * 2.2
        }

        const tx = lx * b.rx + ly * b.ux + lz * b.fx
        const ty = lx * b.ry + ly * b.uy + lz * b.fy
        const tz = lx * b.rz + ly * b.uz + lz * b.fz

        this.curPos[i3] += (tx - this.curPos[i3]) * spring
        this.curPos[i3 + 1] += (ty - this.curPos[i3 + 1]) * spring
        this.curPos[i3 + 2] += (tz - this.curPos[i3 + 2]) * spring

        outPos[i3] = this.curPos[i3]
        outPos[i3 + 1] = this.curPos[i3 + 1]
        outPos[i3 + 2] = this.curPos[i3 + 2]

        // Anamorphic specular sweep highlight across title glyphs
        const distSweep = Math.abs(lx - sweepX)
        const sweepHit = sweepActive * Math.exp(-(distSweep * distSweep) / 0.24)
        const kind = this.titleKind[i]

        if (kind === 2) {
          // Razor crimson horizon bar
          outCol[i3] = 1.42 + sweepHit * 0.3
          outCol[i3 + 1] = 0.16 + sweepHit * 0.65
          outCol[i3 + 2] = 0.36 + sweepHit * 0.55
          outMeta[i2] = 0.92 + sweepHit * 0.25
          outMeta[i2 + 1] = (0.95 - dissolveT * 0.75)
        } else if (kind === 0) {
          // "A G I" sleek metallic silver-white
          outCol[i3] = 0.92 + sweepHit * 0.55
          outCol[i3 + 1] = 0.96 + sweepHit * 0.45
          outCol[i3 + 2] = 1.14 + sweepHit * 0.42
          outMeta[i2] = 0.86 + sweepHit * 0.22
          outMeta[i2 + 1] = 0.88 - dissolveT * 0.7
        } else {
          // Hero "S E R A" radiant pure white with crimson-ruby sweep glint
          outCol[i3] = 1.14 + sweepHit * 0.48
          outCol[i3 + 1] = 1.16 + sweepHit * 0.18
          outCol[i3 + 2] = 1.24 + sweepHit * 0.28
          outMeta[i2] = 0.98 + sweepHit * 0.32
          outMeta[i2 + 1] = 0.96 - dissolveT * 0.65
        }
      } else {
        // Shockwave ring transitioning into deep-space floating embers around AGI SERA
        const k = i - count
        const isWaveParticle = k < 1700 && waveP < 0.98
        let lx = 0
        let ly = 0
        let lz = 0

        if (isWaveParticle) {
          const ang = (k / 1700) * Math.PI * 2 + sA * 0.18
          const rad = waveR + (sB - 0.5) * 0.28
          lx = Math.cos(ang) * rad
          ly = Math.sin(ang) * rad
          lz = (sC - 0.5) * 0.35 + (1 - waveP) * 0.4
          outCol[i3] = 1.42
          outCol[i3 + 1] = (k & 1) === 0 ? 0.92 : 0.22
          outCol[i3 + 2] = (k & 1) === 0 ? 1.05 : 0.44
          outMeta[i2] = 0.88 + (1 - waveP) * 0.45
          outMeta[i2 + 1] = waveAlpha * 0.95
        } else {
          // Parallax stardust embers drifting smoothly in the background
          const ang = sA * Math.PI * 2 + act3T * 0.22
          const rad = 1.9 + sB * 3.8
          lx = Math.cos(ang) * rad
          ly = Math.sin(ang) * rad * 0.66 + act3T * 0.16 * (sC - 0.5)
          lz = -1.8 + sC * 3.1
          const isCrimson = (i & 3) === 0
          outCol[i3] = isCrimson ? 1.12 : 0.82
          outCol[i3 + 1] = isCrimson ? 0.2 : 0.86
          outCol[i3 + 2] = isCrimson ? 0.38 : 1.02
          outMeta[i2] = 0.56 + sD * 0.42
          outMeta[i2 + 1] = (0.38 + sD * 0.26) * (1 - dissolveT * 0.8)
        }

        const tx = lx * b.rx + ly * b.ux + lz * b.fx
        const ty = lx * b.ry + ly * b.uy + lz * b.fy
        const tz = lx * b.rz + ly * b.uz + lz * b.fz

        this.curPos[i3] += (tx - this.curPos[i3]) * spring
        this.curPos[i3 + 1] += (ty - this.curPos[i3 + 1]) * spring
        this.curPos[i3 + 2] += (tz - this.curPos[i3 + 2]) * spring

        outPos[i3] = this.curPos[i3]
        outPos[i3 + 1] = this.curPos[i3 + 1]
        outPos[i3 + 2] = this.curPos[i3 + 2]
      }
    }
  }
}

export const bootCinematic = new BootCinematicEngine()
