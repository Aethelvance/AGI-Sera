import { DEFAULT_SWARM_CONFIG } from '../../avatar/domain/SwarmConfig'
import type { CameraBasis } from '../../music/infrastructure/karaoke/ParticleKaraokeEngine'

const PARTICLE_COUNT = DEFAULT_SWARM_CONFIG.particleCount
const GLYPH_BUDGET = 9200
const CANVAS_W = 1024
const CANVAS_H = 512
const MAX_LABEL_GLYPH_CACHE = 16

// Fixed particle slot layout for ZERO-SHUFFLE real-time Volume Meter (60 FPS smooth while moving hand!)
const BAR_FRAME_COUNT = 720
const BAR_NOTCH_COUNT = 140
const BAR_FILL_COUNT = 2240
const BAR_TOTAL = BAR_FRAME_COUNT + BAR_NOTCH_COUNT + BAR_FILL_COUNT // 3100
const DIGIT_SLOT_SIZE = 540
const DIGIT_SLOTS = 4 // hundreds, tens, ones, '%' -> 2160 particles
const DIGIT_START = BAR_TOTAL // 3100
const LABEL_START = DIGIT_START + DIGIT_SLOT_SIZE * DIGIT_SLOTS // 5260
const LABEL_SIZE = 1540
const VOLUME_TOTAL = LABEL_START + LABEL_SIZE // 6800

// Fixed particle slot layout for ZERO-SHUFFLE 3D Voice Imitation Countdown (7 -> 1 + draining ring + live RMS)
const CD_RING_COUNT = 2600
const CD_DIGIT_COUNT = 1900
const CD_LABEL_START = CD_RING_COUNT + CD_DIGIT_COUNT // 4500
const CD_TOTAL = CD_LABEL_START + LABEL_SIZE // 6040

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

export type HologramMode =
  | 'none'
  | 'volume'
  | 'skip_next'
  | 'skip_prev'
  | 'download'
  | 'leaderboard'
  | 'voice_countdown'

export interface LeaderboardHologramRow {
  readonly playerName: string
  readonly score: number
  readonly wave?: number
}

function hash01(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123
  return x - Math.floor(x)
}

/**
 * Unified 14,000-particle camera-facing holographic UI renderer for Zero-HUD Sera:
 * - Volume Meter + Percentage (8%-200% BOOST): 100% parametric fixed-slot bar + per-digit cached glyphs
 *   so moving your hand rapidly NEVER scrambles particles into a cloud!
 * - Next / Previous Double-Triangle Skip Icons (▶▶ / ◀◀) on ✋ + 🤏 crossfade
 * - Music Download Progress Ring + Percentage while yt-dlp prepares a song
 * - 3D Particle Leaderboard synchronized to Sera's speech (stays until she finishes answering!)
 * - Unused particles stay seamlessly inside Sera's rimless living nebula (meta.y = -1.0).
 */
export class ParticleHologramEngine {
  private mode: HologramMode = 'none'
  private visualBlend = 0
  private elapsed = 0
  private modeAge = 0
  private holdTimer = 0
  private speechSeenDuringLeaderboard = false
  private speechFinishedAt = -1

  private volumePercent = 100
  private smoothVolumePercent = 100
  private countdownDigit = 7
  private countdownProgress = 1
  private countdownMicLevel = 0
  private smoothCountdownMic = 0
  private countdownDigitAge = 0
  private countdownLabel = 'HABLA'
  private labelText = ''
  private lastRenderSignature = ''
  private glyphCount = 0

  private readonly curPos = new Float32Array(PARTICLE_COUNT * 3)
  private readonly targetPos = new Float32Array(GLYPH_BUDGET * 3)
  private readonly targetColor = new Float32Array(GLYPH_BUDGET * 3)

  // Precomputed parametric volume bar local coordinates & normalized fill thresholds [0..1]
  private readonly barLocalPos = new Float32Array(BAR_TOTAL * 3)
  private readonly barFillNorm = new Float32Array(BAR_FILL_COUNT)

  // Precomputed parametric countdown ring angles & radial jitter [0..1]
  private readonly cdRingAngle = new Float32Array(CD_RING_COUNT)
  private readonly cdRingNorm = new Float32Array(CD_RING_COUNT)
  private readonly cdRingBand = new Float32Array(CD_RING_COUNT)

  // Cached single-character glyph local offsets (lazy-initialized once per char: '0'-'9', '%')
  private readonly charGlyphCache = new Map<string, Float32Array>()
  private readonly bigDigitGlyphCache = new Map<string, Float32Array>()
  private readonly labelGlyphCache = new Map<string, Float32Array>()

  private ctx: CanvasRenderingContext2D | null = null
  private charCtx: CanvasRenderingContext2D | null = null

  constructor() {
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const a = (i * 2.3999632) % (Math.PI * 2)
      const r = 1.8 + hash01(i * 1.93) * 2.1
      this.curPos[i * 3] = Math.cos(a) * r
      this.curPos[i * 3 + 1] = Math.sin(a) * r * 0.7
      this.curPos[i * 3 + 2] = (hash01(i * 3.11) - 0.5) * 1.4
    }
    this.initParametricVolumeBar()
    this.initParametricCountdownRing()
  }

  private initParametricCountdownRing(): void {
    for (let i = 0; i < CD_RING_COUNT; i++) {
      const norm = i / CD_RING_COUNT
      // Start at 12 o'clock (PI/2) and sweep clockwise so draining feels intuitive
      this.cdRingNorm[i] = norm
      this.cdRingAngle[i] = Math.PI * 0.5 - norm * Math.PI * 2
      // Volumetric radial thickness (-1..1) across a crisp luminous ring band
      this.cdRingBand[i] = (hash01(i * 3.71) - 0.5) * 2.0
    }
  }

  private initParametricVolumeBar(): void {
    const halfW = 2.18
    const halfH = 0.175
    const barY = -0.22

    // 1. Crisp rectangular frame border (0 .. BAR_FRAME_COUNT - 1)
    const perim = 4 * halfW + 4 * halfH
    for (let i = 0; i < BAR_FRAME_COUNT; i++) {
      const d = (i / BAR_FRAME_COUNT) * perim
      let lx = 0
      let ly = 0
      if (d < 2 * halfW) {
        lx = -halfW + d
        ly = barY + halfH
      } else if (d < 2 * halfW + 2 * halfH) {
        lx = halfW
        ly = barY + halfH - (d - 2 * halfW)
      } else if (d < 4 * halfW + 2 * halfH) {
        lx = halfW - (d - (2 * halfW + 2 * halfH))
        ly = barY - halfH
      } else {
        lx = -halfW
        ly = barY - halfH + (d - (4 * halfW + 2 * halfH))
      }
      const i3 = i * 3
      this.barLocalPos[i3] = lx + (hash01(i * 2.1) - 0.5) * 0.014
      this.barLocalPos[i3 + 1] = ly + (hash01(i * 3.7) - 0.5) * 0.014
      this.barLocalPos[i3 + 2] = 0.02
    }

    // 2. Center 100% notch marker (BAR_FRAME_COUNT .. BAR_FRAME_COUNT + BAR_NOTCH_COUNT - 1)
    for (let i = 0; i < BAR_NOTCH_COUNT; i++) {
      const t = i / Math.max(1, BAR_NOTCH_COUNT - 1)
      const idx = (BAR_FRAME_COUNT + i) * 3
      this.barLocalPos[idx] = (hash01(i * 4.3) - 0.5) * 0.032
      this.barLocalPos[idx + 1] = barY + (t - 0.5) * (halfH * 2.85)
      this.barLocalPos[idx + 2] = 0.08
    }

    // 3. Dense volumetric fill interior (fixed index -> fixed x/y -> ZERO shuffling!)
    const cols = 160
    const rows = Math.ceil(BAR_FILL_COUNT / cols)
    const innerHalfW = halfW - 0.055
    const innerHalfH = halfH - 0.045
    for (let i = 0; i < BAR_FILL_COUNT; i++) {
      const col = i % cols
      const row = Math.floor(i / cols)
      const normX = (col + hash01(i * 1.73) * 0.85) / cols
      const normY = (row + hash01(i * 2.97) * 0.85) / rows
      const idx = (BAR_FRAME_COUNT + BAR_NOTCH_COUNT + i) * 3
      this.barLocalPos[idx] = -innerHalfW + normX * (innerHalfW * 2)
      this.barLocalPos[idx + 1] = barY - innerHalfH + normY * (innerHalfH * 2)
      this.barLocalPos[idx + 2] = (hash01(i * 5.19) - 0.5) * 0.14
      this.barFillNorm[i] = normX
    }
  }

  private ensureCanvas(): CanvasRenderingContext2D | null {
    if (this.ctx) return this.ctx
    if (typeof document === 'undefined') return null
    const c = document.createElement('canvas')
    c.width = CANVAS_W
    c.height = CANVAS_H
    this.ctx = c.getContext('2d', { willReadFrequently: true })
    return this.ctx
  }

  private ensureCharCanvas(): CanvasRenderingContext2D | null {
    if (this.charCtx) return this.charCtx
    if (typeof document === 'undefined') return null
    const c = document.createElement('canvas')
    c.width = 160
    c.height = 192
    this.charCtx = c.getContext('2d', { willReadFrequently: true })
    return this.charCtx
  }

  private getDigitGlyph(ch: string): Float32Array {
    const cached = this.charGlyphCache.get(ch)
    if (cached) return cached

    const out = new Float32Array(DIGIT_SLOT_SIZE * 3)
    const ctx = this.ensureCharCanvas()
    if (!ctx) {
      this.charGlyphCache.set(ch, out)
      return out
    }

    const w = 160
    const h = 192
    ctx.clearRect(0, 0, w, h)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = '800 132px system-ui, -apple-system, "Segoe UI", sans-serif'
    ctx.fillStyle = '#ffffff'
    ctx.fillText(ch, w * 0.5, h * 0.52)

    const img = ctx.getImageData(0, 0, w, h).data
    const xs: number[] = []
    const ys: number[] = []
    for (let py = 0; py < h; py += 2) {
      for (let px = 0; px < w; px += 2) {
        if (img[(py * w + px) * 4 + 3] >= 115) {
          xs.push(px)
          ys.push(py)
        }
      }
    }

    const total = xs.length
    if (total > 0) {
      const scale = 0.0056
      for (let i = 0; i < DIGIT_SLOT_SIZE; i++) {
        const s = Math.min(total - 1, Math.floor((i * total) / DIGIT_SLOT_SIZE))
        const i3 = i * 3
        out[i3] = (xs[s] - w * 0.5 + (hash01(i * 1.9) - 0.5) * 1.4) * scale
        out[i3 + 1] = (h * 0.5 - ys[s] + (hash01(i * 3.1) - 0.5) * 1.4) * scale
        out[i3 + 2] = (hash01(i * 5.3) - 0.35) * 0.18
      }
    }

    this.charGlyphCache.set(ch, out)
    return out
  }

  private getCountdownDigitGlyph(ch: string): Float32Array {
    const cached = this.bigDigitGlyphCache.get(ch)
    if (cached) return cached

    const out = new Float32Array(CD_DIGIT_COUNT * 3)
    const ctx = this.ensureCharCanvas()
    if (!ctx) {
      this.bigDigitGlyphCache.set(ch, out)
      return out
    }

    const w = 160
    const h = 192
    ctx.clearRect(0, 0, w, h)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = '900 154px system-ui, -apple-system, "Segoe UI", sans-serif'
    ctx.fillStyle = '#ffffff'
    ctx.fillText(ch, w * 0.5, h * 0.52)

    const img = ctx.getImageData(0, 0, w, h).data
    const xs: number[] = []
    const ys: number[] = []
    for (let py = 0; py < h; py += 2) {
      for (let px = 0; px < w; px += 2) {
        if (img[(py * w + px) * 4 + 3] >= 110) {
          xs.push(px)
          ys.push(py)
        }
      }
    }

    const total = xs.length
    if (total > 0) {
      const scale = 0.0112
      for (let i = 0; i < CD_DIGIT_COUNT; i++) {
        const s = Math.min(total - 1, Math.floor((i * total) / CD_DIGIT_COUNT))
        const i3 = i * 3
        out[i3] = (xs[s] - w * 0.5 + (hash01(i * 1.9) - 0.5) * 1.5) * scale
        out[i3 + 1] = (h * 0.5 - ys[s] + (hash01(i * 3.1) - 0.5) * 1.5) * scale
        out[i3 + 2] = (hash01(i * 5.3) - 0.35) * 0.24
      }
    }

    this.bigDigitGlyphCache.set(ch, out)
    return out
  }

  private getLabelGlyph(text: string): Float32Array {
    const cached = this.labelGlyphCache.get(text)
    if (cached) {
      // Refresh LRU recency
      this.labelGlyphCache.delete(text)
      this.labelGlyphCache.set(text, cached)
      return cached
    }

    const out = new Float32Array(LABEL_SIZE * 3)
    const ctx = this.ensureCanvas()
    if (!ctx) {
      this.setBoundedLabelGlyph(text, out)
      return out
    }

    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = '700 44px system-ui, -apple-system, "Segoe UI", sans-serif'
    ctx.fillStyle = '#ffffff'
    ctx.fillText(text, CANVAS_W * 0.5, CANVAS_H * 0.5)

    const img = ctx.getImageData(0, 0, CANVAS_W, CANVAS_H).data
    const xs: number[] = []
    const ys: number[] = []
    for (let py = 180; py < 332; py += 2) {
      for (let px = 120; px < CANVAS_W - 120; px += 2) {
        if (img[(py * CANVAS_W + px) * 4 + 3] >= 110) {
          xs.push(px)
          ys.push(py)
        }
      }
    }

    const total = xs.length
    if (total > 0) {
      const scaleX = 5.4 / CANVAS_W
      const scaleY = 2.8 / CANVAS_H
      for (let i = 0; i < LABEL_SIZE; i++) {
        const s = Math.min(total - 1, Math.floor((i * total) / LABEL_SIZE))
        const i3 = i * 3
        out[i3] = (xs[s] - CANVAS_W * 0.5) * scaleX
        out[i3 + 1] = (CANVAS_H * 0.5 - ys[s]) * scaleY - 0.78
        out[i3 + 2] = (hash01(i * 4.7) - 0.5) * 0.08
      }
    }

    this.setBoundedLabelGlyph(text, out)
    return out
  }

  private setBoundedLabelGlyph(text: string, glyph: Float32Array): void {
    if (this.labelGlyphCache.has(text)) {
      this.labelGlyphCache.delete(text)
    } else if (this.labelGlyphCache.size >= MAX_LABEL_GLYPH_CACHE) {
      const oldestKey = this.labelGlyphCache.keys().next().value
      if (oldestKey !== undefined) {
        this.labelGlyphCache.delete(oldestKey)
      }
    }
    this.labelGlyphCache.set(text, glyph)
  }

  getLabelCacheSize(): number {
    return this.labelGlyphCache.size
  }

  isActive(): boolean {
    return this.mode !== 'none' || this.visualBlend > 0.002
  }

  getMode(): HologramMode {
    return this.mode
  }

  getVisualBlend(): number {
    return this.visualBlend
  }

  dismiss(): void {
    this.mode = 'none'
    this.holdTimer = 0
    this.lastRenderSignature = ''
  }

  /**
   * Adopts live 3D particle coordinates from an outgoing stage (Karaoke lyrics, Mini-Game, etc.)
   * sorted left-to-right along the camera's right vector so transitioning into Volume / Skip /
   * Download / Leaderboard morphs directly without ever collapsing back into the cloud.
   */
  adoptExternalPositions(
    livePos: Float32Array,
    liveMeta: Float32Array,
    cameraBasis: CameraBasis = DEFAULT_BASIS,
    startBlend = 1.0,
  ): void {
    const valid: number[] = []
    const proj: number[] = []
    const count = Math.min(PARTICLE_COUNT, Math.floor(livePos.length / 3), Math.floor(liveMeta.length / 2))
    const rx = cameraBasis.rx
    const ry = cameraBasis.ry
    const rz = cameraBasis.rz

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

      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const srcIdx = valid[order[Math.floor((i * sortedCount) / PARTICLE_COUNT)]]
        const s3 = srcIdx * 3
        const i3 = i * 3
        this.curPos[i3] = livePos[s3]
        this.curPos[i3 + 1] = livePos[s3 + 1]
        this.curPos[i3 + 2] = livePos[s3 + 2]
      }
    }

    this.visualBlend = Math.max(this.visualBlend, Math.min(1, startBlend))
  }

  /** Reseed newly activated slots when morphing directly between two hologram modes (e.g. Skip <-> Volume). */
  private bridgeModeCurPos(prevMode: HologramMode): void {
    if (prevMode === 'none') return
    const prevCount =
      prevMode === 'volume'
        ? VOLUME_TOTAL
        : prevMode === 'voice_countdown'
          ? CD_TOTAL
          : this.glyphCount
    if (prevCount <= 0 || prevCount >= GLYPH_BUDGET) return
    for (let i = prevCount; i < GLYPH_BUDGET; i++) {
      const src = Math.floor(((i - prevCount) * prevCount) / Math.max(1, GLYPH_BUDGET - prevCount))
      const s3 = src * 3
      const i3 = i * 3
      this.curPos[i3] = this.curPos[s3]
      this.curPos[i3 + 1] = this.curPos[s3 + 1]
      this.curPos[i3 + 2] = this.curPos[s3 + 2]
    }
  }

  showVoiceCountdown(
    secondsRemaining: number,
    progress01: number,
    personName: string,
    micLevel: number,
  ): void {
    const nextDigit = Math.max(1, Math.min(9, Math.ceil(Math.max(0.01, secondsRemaining))))
    if (this.mode !== 'voice_countdown') {
      this.bridgeModeCurPos(this.mode)
      this.countdownDigit = nextDigit
      this.countdownDigitAge = 0
      this.smoothCountdownMic = 0
    } else if (nextDigit !== this.countdownDigit) {
      this.countdownDigit = nextDigit
      this.countdownDigitAge = 0
    }
    this.mode = 'voice_countdown'
    this.countdownProgress = Math.max(0, Math.min(1, progress01))
    this.countdownMicLevel = Math.max(0, Math.min(1, micLevel))
    const cleanLabel = personName.trim().slice(0, 14).toUpperCase()
    this.countdownLabel = cleanLabel ? `HABLA · ${cleanLabel}` : 'HABLA AHORA'
    this.holdTimer = 0.75
  }

  showVolume(percent: number): void {
    const pct = Math.max(0, Math.min(200, Math.round(percent)))
    if (this.mode !== 'volume') {
      this.bridgeModeCurPos(this.mode)
      this.smoothVolumePercent = pct
    }
    this.mode = 'volume'
    this.volumePercent = pct
    this.holdTimer = 0.95
  }

  showSkip(direction: 'next' | 'prev', trackTitle?: string): void {
    const nextMode: HologramMode = direction === 'next' ? 'skip_next' : 'skip_prev'
    if (this.mode !== nextMode) {
      this.bridgeModeCurPos(this.mode)
    }
    this.mode = nextMode
    this.holdTimer = 1.15
    this.labelText = (trackTitle ?? '').slice(0, 26)
    const sig = `skip:${direction}:${this.labelText}`
    if (sig !== this.lastRenderSignature) {
      this.lastRenderSignature = sig
      this.rasterizeSkip(direction, this.labelText)
    }
  }

  showDownloadProgress(percent: number, title?: string): void {
    const pct = Math.max(0, Math.min(100, Math.round(percent)))
    if (this.mode !== 'download') {
      this.bridgeModeCurPos(this.mode)
    }
    this.mode = 'download'
    this.holdTimer = pct >= 100 ? 0.65 : 3.5
    this.labelText = (title ?? 'PREPARANDO').slice(0, 24)
    const sig = `dl:${Math.floor(pct / 2)}:${this.labelText}`
    if (sig !== this.lastRenderSignature) {
      this.lastRenderSignature = sig
      this.rasterizeDownload(pct, this.labelText)
    }
  }

  showLeaderboard(gameTitle: string, rows: readonly LeaderboardHologramRow[]): void {
    if (this.mode !== 'leaderboard') {
      this.bridgeModeCurPos(this.mode)
    }
    this.mode = 'leaderboard'
    this.modeAge = 0
    this.speechSeenDuringLeaderboard = false
    this.speechFinishedAt = -1
    this.holdTimer = 20
    const sig = `lb:${gameTitle}:${rows.map((r) => `${r.playerName}:${r.score}`).join('|')}`
    if (sig !== this.lastRenderSignature) {
      this.lastRenderSignature = sig
      this.rasterizeLeaderboard(gameTitle, rows)
    }
  }

  private sampleCanvasToParticles(step = 4): void {
    const ctx = this.ctx
    if (!ctx) {
      this.glyphCount = 0
      return
    }
    const img = ctx.getImageData(0, 0, CANVAS_W, CANVAS_H).data
    const xs: number[] = []
    const ys: number[] = []
    const rs: number[] = []
    const gs: number[] = []
    const bs: number[] = []

    for (let py = 0; py < CANVAS_H; py += step) {
      for (let px = 0; px < CANVAS_W; px += step) {
        const idx = (py * CANVAS_W + px) * 4
        const a = img[idx + 3]
        if (a < 100) continue
        xs.push(px)
        ys.push(py)
        rs.push(img[idx] / 255)
        gs.push(img[idx + 1] / 255)
        bs.push(img[idx + 2] / 255)
      }
    }

    const total = xs.length
    if (total === 0) {
      this.glyphCount = 0
      return
    }

    const count = Math.min(GLYPH_BUDGET, total)
    const stride = total / count
    const scaleX = 6.1 / CANVAS_W
    const scaleY = 3.15 / CANVAS_H

    for (let i = 0; i < count; i++) {
      const s = Math.min(total - 1, Math.floor(i * stride))
      const i3 = i * 3
      this.targetPos[i3] = (xs[s] - CANVAS_W * 0.5) * scaleX
      this.targetPos[i3 + 1] = (CANVAS_H * 0.5 - ys[s]) * scaleY
      this.targetPos[i3 + 2] = (hash01(i * 2.9) - 0.5) * 0.16
      this.targetColor[i3] = rs[s] * 1.15
      this.targetColor[i3 + 1] = gs[s] * 1.15
      this.targetColor[i3 + 2] = bs[s] * 1.15
    }
    this.glyphCount = count
  }

  private rasterizeSkip(direction: 'next' | 'prev', title: string): void {
    const ctx = this.ensureCanvas()
    if (!ctx) return
    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H)

    const cx = CANVAS_W * 0.5
    const cy = 215
    const grad = ctx.createLinearGradient(cx - 190, cy, cx + 190, cy)
    if (direction === 'next') {
      grad.addColorStop(0, '#38bdf8')
      grad.addColorStop(1, '#fbbf24')
    } else {
      grad.addColorStop(0, '#f472b6')
      grad.addColorStop(1, '#38bdf8')
    }
    ctx.fillStyle = grad

    const drawTri = (ox: number, dir: number) => {
      ctx.beginPath()
      ctx.moveTo(ox + dir * 82, cy)
      ctx.lineTo(ox - dir * 56, cy - 78)
      ctx.lineTo(ox - dir * 56, cy + 78)
      ctx.closePath()
      ctx.fill()
    }
    if (direction === 'next') {
      drawTri(cx - 64, 1)
      drawTri(cx + 68, 1)
    } else {
      drawTri(cx + 64, -1)
      drawTri(cx - 68, -1)
    }

    if (title) {
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.font = '700 42px system-ui, -apple-system, sans-serif'
      ctx.fillStyle = '#f4f6fa'
      ctx.fillText(title.toUpperCase(), cx, 366)
    }

    this.sampleCanvasToParticles(4)
  }

  private rasterizeDownload(pct: number, title: string): void {
    const ctx = this.ensureCanvas()
    if (!ctx) return
    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H)

    const cx = CANVAS_W * 0.5
    const cy = 220
    const r = 132

    ctx.beginPath()
    ctx.arc(cx, cy, r, 0, Math.PI * 2)
    ctx.strokeStyle = 'rgba(180,200,255,0.35)'
    ctx.lineWidth = 10
    ctx.stroke()

    const startAngle = -Math.PI * 0.5
    const endAngle = startAngle + Math.PI * 2 * Math.max(0.03, pct / 100)
    const grad = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r)
    grad.addColorStop(0, '#ffffff')
    grad.addColorStop(0.5, '#38bdf8')
    grad.addColorStop(1, '#ff1f4b')
    ctx.beginPath()
    ctx.arc(cx, cy, r, startAngle, endAngle)
    ctx.strokeStyle = grad
    ctx.lineWidth = 18
    ctx.lineCap = 'round'
    ctx.stroke()

    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = '800 76px system-ui, -apple-system, sans-serif'
    ctx.fillStyle = '#ffffff'
    ctx.fillText(`${pct}%`, cx, cy)

    ctx.font = '700 34px system-ui, -apple-system, sans-serif'
    ctx.fillStyle = '#7dd3fc'
    ctx.fillText(title.toUpperCase(), cx, 412)

    this.sampleCanvasToParticles(4)
  }

  private rasterizeLeaderboard(gameTitle: string, rows: readonly LeaderboardHologramRow[]): void {
    const ctx = this.ensureCanvas()
    if (!ctx) return
    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H)

    const cx = CANVAS_W * 0.5
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = '800 54px system-ui, -apple-system, sans-serif'
    ctx.fillStyle = '#fbbf24'
    ctx.fillText(gameTitle.toUpperCase(), cx, 78)

    ctx.fillStyle = 'rgba(255,255,255,0.45)'
    ctx.fillRect(210, 118, 604, 4)

    if (rows.length === 0) {
      ctx.font = '700 44px system-ui, -apple-system, sans-serif'
      ctx.fillStyle = '#e2e8f0'
      ctx.fillText('SIN PUNTAJES AUN', cx, 260)
      this.sampleCanvasToParticles(4)
      return
    }

    const shown = rows.slice(0, 4)
    const rowColors = ['#fde047', '#f4f6fa', '#fb923c', '#94a3b8']
    shown.forEach((row, idx) => {
      const y = 185 + idx * 80
      const name = row.playerName.trim().slice(0, 12).toUpperCase()
      const scoreStr = String(row.score)

      ctx.font = '800 48px system-ui, -apple-system, sans-serif'
      ctx.fillStyle = rowColors[idx] ?? '#e2e8f0'
      ctx.textAlign = 'left'
      ctx.fillText(`#${idx + 1}  ${name}`, 155, y)

      ctx.textAlign = 'right'
      ctx.fillStyle = idx === 0 ? '#fde047' : '#7dd3fc'
      ctx.fillText(scoreStr, 868, y)
    })

    this.sampleCanvasToParticles(4)
  }

  private stepParametricVolume(
    dt: number,
    bass: number,
    b: CameraBasis,
    outPos: Float32Array,
    outCol: Float32Array,
    outMeta: Float32Array,
  ): void {
    // Fast smooth volume readout so bar + digits respond instantaneously without jitter
    this.smoothVolumePercent += (this.volumePercent - this.smoothVolumePercent) * Math.min(1, dt * 22)
    const displayPct = Math.max(0, Math.min(200, Math.round(this.smoothVolumePercent)))
    const fillNorm = Math.max(0, Math.min(1, this.smoothVolumePercent / 200))
    const isBoost = displayPct > 100
    const boostGlow = isBoost ? 1.15 + bass * 0.22 : 1.0

    const barSpring = 1 - Math.exp(-18.0 * dt)
    const digitSpring = 1 - Math.exp(-26.0 * dt)

    // 1. Fixed-index Volume Bar (0 .. BAR_TOTAL - 1)
    for (let i = 0; i < BAR_TOTAL; i++) {
      const i3 = i * 3
      const i2 = i * 2
      const lx = this.barLocalPos[i3]
      const ly = this.barLocalPos[i3 + 1]
      let lz = this.barLocalPos[i3 + 2] + 0.35

      let r = 0.78
      let g = 0.88
      let bl = 1.05
      let sz = 0.84
      let al = 0.72

      if (i < BAR_FRAME_COUNT) {
        // Outer bar frame
        r = isBoost ? 1.15 : 0.78
        g = isBoost ? 0.82 : 0.9
        bl = isBoost ? 0.55 : 1.1
        sz = 0.78
        al = 0.72
      } else if (i < BAR_FRAME_COUNT + BAR_NOTCH_COUNT) {
        // 100% center notch
        r = 1.25
        g = 1.25
        bl = 1.25
        sz = 0.95
        al = 0.95
      } else {
        const fillIdx = i - (BAR_FRAME_COUNT + BAR_NOTCH_COUNT)
        const n = this.barFillNorm[fillIdx]
        if (n <= fillNorm) {
          // Lit active volume gradient: electric cyan -> crisp white -> neon magenta -> solar gold BOOST
          if (n <= 0.5) {
            const k = n * 2
            r = (0.24 + k * 0.78) * boostGlow
            g = (0.86 + k * 0.16) * boostGlow
            bl = 1.15 * boostGlow
          } else {
            const k = (n - 0.5) * 2
            r = (1.12 + k * 0.22) * boostGlow
            g = (0.42 + k * 0.54) * boostGlow
            bl = (0.98 - k * 0.68) * boostGlow
          }
          lz += 0.12 + bass * 0.06
          sz = 0.96
          al = 0.98
        } else {
          // Unlit subtle scale track
          r = 0.26
          g = 0.34
          bl = 0.52
          lz -= 0.06
          sz = 0.58
          al = 0.16
        }
      }

      const tx = lx * b.rx + ly * b.ux + lz * b.fx
      const ty = lx * b.ry + ly * b.uy + lz * b.fy
      const tz = lx * b.rz + ly * b.uz + lz * b.fz

      this.curPos[i3] += (tx - this.curPos[i3]) * barSpring
      this.curPos[i3 + 1] += (ty - this.curPos[i3 + 1]) * barSpring
      this.curPos[i3 + 2] += (tz - this.curPos[i3 + 2]) * barSpring

      outPos[i3] = this.curPos[i3]
      outPos[i3 + 1] = this.curPos[i3 + 1]
      outPos[i3 + 2] = this.curPos[i3 + 2]
      outCol[i3] = r
      outCol[i3 + 1] = g
      outCol[i3 + 2] = bl
      outMeta[i2] = sz
      outMeta[i2 + 1] = al
    }

    // 2. Fixed-slot Per-Digit Readout (hundreds, tens, ones, '%') -> ZERO particle scrambling!
    const hundreds = Math.floor(displayPct / 100)
    const tens = Math.floor((displayPct % 100) / 10)
    const ones = displayPct % 10
    const showHundreds = displayPct >= 100
    const showTens = displayPct >= 10

    const slotChars: Array<string | null> = [
      showHundreds ? String(hundreds) : null,
      showTens ? String(tens) : null,
      String(ones),
      '%',
    ]
    const activeSlotsCount = (showHundreds ? 1 : 0) + (showTens ? 1 : 0) + 2
    const charStep = 0.58
    const firstActiveX = -((activeSlotsCount - 1) * charStep) * 0.5
    const digitY = 0.62

    let visibleOrder = 0
    for (let slot = 0; slot < DIGIT_SLOTS; slot++) {
      const ch = slotChars[slot]
      const baseParticle = DIGIT_START + slot * DIGIT_SLOT_SIZE
      if (!ch) {
        for (let k = 0; k < DIGIT_SLOT_SIZE; k++) {
          const idx2 = (baseParticle + k) * 2
          outMeta[idx2] = 1.0
          outMeta[idx2 + 1] = -1.0 // Return unused leading-zero slot cleanly to Sera's nebula
        }
        continue
      }

      const cx = firstActiveX + visibleOrder * charStep
      visibleOrder++
      const glyph = this.getDigitGlyph(ch)
      const isPercentSign = ch === '%'

      for (let k = 0; k < DIGIT_SLOT_SIZE; k++) {
        const pIdx = baseParticle + k
        const p3 = pIdx * 3
        const p2 = pIdx * 2
        const k3 = k * 3

        const lx = cx + glyph[k3]
        const ly = digitY + glyph[k3 + 1]
        const lz = 0.48 + glyph[k3 + 2]

        const tx = lx * b.rx + ly * b.ux + lz * b.fx
        const ty = lx * b.ry + ly * b.uy + lz * b.fy
        const tz = lx * b.rz + ly * b.uz + lz * b.fz

        this.curPos[p3] += (tx - this.curPos[p3]) * digitSpring
        this.curPos[p3 + 1] += (ty - this.curPos[p3 + 1]) * digitSpring
        this.curPos[p3 + 2] += (tz - this.curPos[p3 + 2]) * digitSpring

        outPos[p3] = this.curPos[p3]
        outPos[p3 + 1] = this.curPos[p3 + 1]
        outPos[p3 + 2] = this.curPos[p3 + 2]

        if (isBoost) {
          outCol[p3] = (isPercentSign ? 1.15 : 1.32) * boostGlow
          outCol[p3 + 1] = (isPercentSign ? 0.72 : 1.05) * boostGlow
          outCol[p3 + 2] = (isPercentSign ? 0.88 : 0.36) * boostGlow
        } else {
          outCol[p3] = isPercentSign ? 0.65 : 1.18
          outCol[p3 + 1] = isPercentSign ? 0.98 : 1.22
          outCol[p3 + 2] = 1.28
        }
        outMeta[p2] = 0.96
        outMeta[p2 + 1] = 0.98
      }
    }

    // 3. Cached Stable Bottom Label ('VOLUMEN' vs 'BOOST FIESTA')
    const labelStr = isBoost ? 'BOOST FIESTA' : 'VOLUMEN'
    const labelPts = this.getLabelGlyph(labelStr)
    for (let k = 0; k < LABEL_SIZE; k++) {
      const pIdx = LABEL_START + k
      const p3 = pIdx * 3
      const p2 = pIdx * 2
      const k3 = k * 3

      const lx = labelPts[k3]
      const ly = labelPts[k3 + 1]
      const lz = 0.36 + labelPts[k3 + 2]

      const tx = lx * b.rx + ly * b.ux + lz * b.fx
      const ty = lx * b.ry + ly * b.uy + lz * b.fy
      const tz = lx * b.rz + ly * b.uz + lz * b.fz

      this.curPos[p3] += (tx - this.curPos[p3]) * barSpring
      this.curPos[p3 + 1] += (ty - this.curPos[p3 + 1]) * barSpring
      this.curPos[p3 + 2] += (tz - this.curPos[p3 + 2]) * barSpring

      outPos[p3] = this.curPos[p3]
      outPos[p3 + 1] = this.curPos[p3 + 1]
      outPos[p3 + 2] = this.curPos[p3 + 2]

      outCol[p3] = isBoost ? 1.22 : 0.56
      outCol[p3 + 1] = isBoost ? 0.56 : 0.92
      outCol[p3 + 2] = isBoost ? 0.92 : 1.18
      outMeta[p2] = 0.84
      outMeta[p2 + 1] = 0.88
    }

    // 4. All remaining particles stay cleanly inside Sera's rimless living nebula!
    for (let i = VOLUME_TOTAL; i < PARTICLE_COUNT; i++) {
      const i2 = i * 2
      outMeta[i2] = 1.0
      outMeta[i2 + 1] = -1.0
    }
  }

  private stepParametricVoiceCountdown(
    dt: number,
    b: CameraBasis,
    outPos: Float32Array,
    outCol: Float32Array,
    outMeta: Float32Array,
  ): void {
    this.countdownDigitAge += dt
    this.smoothCountdownMic += (this.countdownMicLevel - this.smoothCountdownMic) * Math.min(1, dt * 16)

    const prog = this.countdownProgress
    const mic = this.smoothCountdownMic
    const t = this.elapsed
    const isFinalStretch = this.countdownDigit <= 2
    const ringSpring = 1 - Math.exp(-16.0 * dt)
    const digitSpring = 1 - Math.exp(-18.5 * dt)

    const ringCenterY = 0.14
    const baseRadius = 1.24
    const ringHalfThick = 0.085 + mic * 0.035

    // 1. Live Draining Circular Ring pulsing with microphone energy (0 .. CD_RING_COUNT - 1)
    for (let i = 0; i < CD_RING_COUNT; i++) {
      const i3 = i * 3
      const i2 = i * 2
      const norm = this.cdRingNorm[i]
      const angle = this.cdRingAngle[i]
      const band = this.cdRingBand[i]
      const isLit = norm <= prog

      const wave = isLit
        ? Math.sin(angle * 18.0 - t * 9.0) * (0.025 + mic * 0.14) +
          Math.cos(angle * 7.0 + t * 5.2) * (0.015 + mic * 0.07)
        : 0
      const rad = baseRadius + band * ringHalfThick + wave
      const lx = Math.cos(angle) * rad
      const ly = ringCenterY + Math.sin(angle) * rad
      let lz = 0.4 + (hash01(i * 4.91) - 0.5) * 0.14

      let r: number
      let g: number
      let bl: number
      let sz: number
      let al: number

      if (isLit) {
        const distToTip = Math.abs(prog - norm)
        const isHotTip = distToTip < 0.028
        const voiceBoost = 1.0 + mic * 0.42
        if (isHotTip) {
          r = 1.38
          g = 1.42
          bl = 1.45
          lz += 0.18
          sz = 1.18
          al = 1.0
        } else if (isFinalStretch) {
          // Warm electric coral-gold urgency on final 2 seconds
          const k = norm / Math.max(0.05, prog)
          r = (1.18 + k * 0.18) * voiceBoost
          g = (0.48 + (1 - k) * 0.48) * voiceBoost
          bl = (0.82 - k * 0.32) * voiceBoost
          lz += 0.08 + mic * 0.08
          sz = 0.94 + mic * 0.18
          al = 0.96
        } else {
          // Luminous emerald -> cyan -> electric sky gradient while recording
          const k = norm / Math.max(0.05, prog)
          r = (0.22 + k * 0.42) * voiceBoost
          g = (1.16 - k * 0.14) * voiceBoost
          bl = (0.86 + k * 0.44) * voiceBoost
          lz += 0.08 + mic * 0.08
          sz = 0.92 + mic * 0.16
          al = 0.96
        }
      } else {
        // Subtle recessed track showing elapsed portion of the 7s circle
        r = 0.24
        g = 0.34
        bl = 0.54
        lz -= 0.08
        sz = 0.56
        al = 0.18
      }

      const tx = lx * b.rx + ly * b.ux + lz * b.fx
      const ty = lx * b.ry + ly * b.uy + lz * b.fy
      const tz = lx * b.rz + ly * b.uz + lz * b.fz

      this.curPos[i3] += (tx - this.curPos[i3]) * ringSpring
      this.curPos[i3 + 1] += (ty - this.curPos[i3 + 1]) * ringSpring
      this.curPos[i3 + 2] += (tz - this.curPos[i3 + 2]) * ringSpring

      outPos[i3] = this.curPos[i3]
      outPos[i3 + 1] = this.curPos[i3 + 1]
      outPos[i3 + 2] = this.curPos[i3 + 2]
      outCol[i3] = r
      outCol[i3 + 1] = g
      outCol[i3 + 2] = bl
      outMeta[i2] = sz
      outMeta[i2 + 1] = al
    }

    // 2. Giant Liquid-Morphing Center Countdown Digit ('7' -> '1') with elastic tick pulse
    const digitGlyph = this.getCountdownDigitGlyph(String(this.countdownDigit))
    const tickPop = 1.0 + 0.15 * Math.exp(-this.countdownDigitAge * 7.5) + mic * 0.08
    for (let k = 0; k < CD_DIGIT_COUNT; k++) {
      const pIdx = CD_RING_COUNT + k
      const p3 = pIdx * 3
      const p2 = pIdx * 2
      const k3 = k * 3

      const lx = digitGlyph[k3] * tickPop
      const ly = ringCenterY + digitGlyph[k3 + 1] * tickPop
      const lz = 0.54 + digitGlyph[k3 + 2] + Math.sin(t * 5.0 + k * 0.03) * 0.02

      const tx = lx * b.rx + ly * b.ux + lz * b.fx
      const ty = lx * b.ry + ly * b.uy + lz * b.fy
      const tz = lx * b.rz + ly * b.uz + lz * b.fz

      this.curPos[p3] += (tx - this.curPos[p3]) * digitSpring
      this.curPos[p3 + 1] += (ty - this.curPos[p3 + 1]) * digitSpring
      this.curPos[p3 + 2] += (tz - this.curPos[p3 + 2]) * digitSpring

      outPos[p3] = this.curPos[p3]
      outPos[p3 + 1] = this.curPos[p3 + 1]
      outPos[p3 + 2] = this.curPos[p3 + 2]

      if (isFinalStretch) {
        outCol[p3] = 1.36
        outCol[p3 + 1] = 0.92 + mic * 0.25
        outCol[p3 + 2] = 0.72
      } else {
        outCol[p3] = 0.96 + mic * 0.22
        outCol[p3 + 1] = 1.32 + mic * 0.12
        outCol[p3 + 2] = 1.24
      }
      outMeta[p2] = 1.02
      outMeta[p2 + 1] = 0.99
    }

    // 3. Bottom Particle Label ('HABLA · CARLOS')
    const labelPts = this.getLabelGlyph(this.countdownLabel)
    for (let k = 0; k < LABEL_SIZE; k++) {
      const pIdx = CD_LABEL_START + k
      const p3 = pIdx * 3
      const p2 = pIdx * 2
      const k3 = k * 3

      const lx = labelPts[k3]
      // getLabelGlyph already has -0.78 Y offset; shift down cleanly below the 1.24-radius ring
      const ly = labelPts[k3 + 1] - 0.72
      const lz = 0.4 + labelPts[k3 + 2]

      const tx = lx * b.rx + ly * b.ux + lz * b.fx
      const ty = lx * b.ry + ly * b.uy + lz * b.fy
      const tz = lx * b.rz + ly * b.uz + lz * b.fz

      this.curPos[p3] += (tx - this.curPos[p3]) * ringSpring
      this.curPos[p3 + 1] += (ty - this.curPos[p3 + 1]) * ringSpring
      this.curPos[p3 + 2] += (tz - this.curPos[p3 + 2]) * ringSpring

      outPos[p3] = this.curPos[p3]
      outPos[p3 + 1] = this.curPos[p3 + 1]
      outPos[p3 + 2] = this.curPos[p3 + 2]

      outCol[p3] = isFinalStretch ? 1.24 : 0.45
      outCol[p3 + 1] = isFinalStretch ? 0.76 : 1.18
      outCol[p3 + 2] = isFinalStretch ? 0.88 : 1.12
      outMeta[p2] = 0.84
      outMeta[p2 + 1] = 0.9
    }

    // 4. All remaining particles stay cleanly inside Sera's rimless living nebula
    for (let i = CD_TOTAL; i < PARTICLE_COUNT; i++) {
      const i2 = i * 2
      outMeta[i2] = 1.0
      outMeta[i2 + 1] = -1.0
    }
  }

  /**
   * Steps the active 3D particle hologram.
   * Returns `true` when the hologram just expired AND `directHandoffToUnderlying` is true so the
   * caller can morph particles directly into the underlying stage (e.g. 3D Karaoke lyrics) on the
   * exact same frame without ever collapsing back into the nebula cloud.
   */
  step(
    dt: number,
    seraBusySpeakingOrThinking: boolean,
    bass: number,
    outPos: Float32Array,
    outCol: Float32Array,
    outMeta: Float32Array,
    cameraBasis: CameraBasis = DEFAULT_BASIS,
    directHandoffToUnderlying = false,
  ): boolean {
    this.elapsed += dt

    if (this.mode !== 'none') {
      this.modeAge += dt
      if (this.mode === 'leaderboard') {
        if (seraBusySpeakingOrThinking) {
          this.speechSeenDuringLeaderboard = true
          this.speechFinishedAt = -1
        } else if (this.speechSeenDuringLeaderboard && this.speechFinishedAt < 0) {
          this.speechFinishedAt = this.modeAge
        }
        const doneAfterSpeech =
          this.speechFinishedAt >= 0 &&
          this.modeAge - this.speechFinishedAt >= 1.35 &&
          this.modeAge >= 3.8
        const fallbackExpired = !this.speechSeenDuringLeaderboard && this.modeAge >= 6.5
        if (doneAfterSpeech || fallbackExpired || this.modeAge >= this.holdTimer) {
          this.mode = 'none'
        }
      } else {
        this.holdTimer -= dt
        if (this.holdTimer <= 0) {
          this.mode = 'none'
        }
      }
    }

    const hasContent =
      this.mode === 'volume' ||
      this.mode === 'voice_countdown' ||
      (this.mode !== 'none' && this.glyphCount > 0)
    if (!hasContent && directHandoffToUnderlying) {
      // Hand off immediately to underlying 3D Karaoke without fading visualBlend down to 0!
      this.visualBlend = 0
      return true
    }

    const wantBlend = hasContent ? 1 : 0
    const blendRate = wantBlend > this.visualBlend ? 9.5 : 4.2
    this.visualBlend += (wantBlend - this.visualBlend) * Math.min(1, dt * blendRate)
    if (this.visualBlend < 0.002) {
      this.visualBlend = 0
      return false
    }

    if (this.mode === 'volume') {
      this.stepParametricVolume(dt, bass, cameraBasis, outPos, outCol, outMeta)
      return false
    }
    if (this.mode === 'voice_countdown') {
      this.stepParametricVoiceCountdown(dt, cameraBasis, outPos, outCol, outMeta)
      return false
    }

    const spring = 1 - Math.exp(-12.5 * dt)
    const t = this.elapsed
    const b = cameraBasis

    for (let i = 0; i < this.glyphCount; i++) {
      const i3 = i * 3
      const i2 = i * 2
      const lx = this.targetPos[i3]
      const ly = this.targetPos[i3 + 1]
      const lz = 0.35 + this.targetPos[i3 + 2] + Math.sin(t * 4.5 + i * 0.05) * 0.025

      const tx = lx * b.rx + ly * b.ux + lz * b.fx
      const ty = lx * b.ry + ly * b.uy + lz * b.fy
      const tz = lx * b.rz + ly * b.uz + lz * b.fz

      this.curPos[i3] += (tx - this.curPos[i3]) * spring
      this.curPos[i3 + 1] += (ty - this.curPos[i3 + 1]) * spring
      this.curPos[i3 + 2] += (tz - this.curPos[i3 + 2]) * spring

      outPos[i3] = this.curPos[i3]
      outPos[i3 + 1] = this.curPos[i3 + 1]
      outPos[i3 + 2] = this.curPos[i3 + 2]
      outCol[i3] = this.targetColor[i3]
      outCol[i3 + 1] = this.targetColor[i3 + 1]
      outCol[i3 + 2] = this.targetColor[i3 + 2]
      outMeta[i2] = 0.94
      outMeta[i2 + 1] = 0.96
    }

    // Remaining particles stay cleanly inside Sera's rimless living nebula (ZERO artificial rings!)
    for (let i = this.glyphCount; i < PARTICLE_COUNT; i++) {
      const i2 = i * 2
      outMeta[i2] = 1.0
      outMeta[i2 + 1] = -1.0
    }
    return false
  }
}

export const particleHologram = new ParticleHologramEngine()
