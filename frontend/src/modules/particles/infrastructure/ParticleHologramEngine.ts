import { DEFAULT_SWARM_CONFIG } from '../../avatar/domain/SwarmConfig'

const PARTICLE_COUNT = DEFAULT_SWARM_CONFIG.particleCount
const GLYPH_BUDGET = 9600
const CANVAS_W = 1024
const CANVAS_H = 512

export type HologramMode = 'none' | 'volume' | 'skip_next' | 'skip_prev' | 'download' | 'leaderboard'

export interface LeaderboardHologramRow {
  readonly playerName: string
  readonly score: number
  readonly wave?: number
}

/**
 * Unified 14,000-particle holographic UI renderer for Zero-HUD Sera:
 * - Volume Meter + Percentage (10%-200% BOOST) when using ✋ + ✌️
 * - Next / Previous Double-Triangle Skip Icons (▶▶ / ◀◀) on ✋ + 🤏 crossfade
 * - Music Download Progress Ring + Percentage while yt-dlp prepares a song
 * - 3D Particle Leaderboard synchronized to Sera's speech (stays until she finishes answering!)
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
  private labelText = ''
  private lastRenderSignature = ''
  private glyphCount = 0

  private readonly curPos = new Float32Array(PARTICLE_COUNT * 3)
  private readonly targetPos = new Float32Array(GLYPH_BUDGET * 3)
  private readonly targetColor = new Float32Array(GLYPH_BUDGET * 3)
  private readonly haloAngle = new Float32Array(PARTICLE_COUNT)
  private readonly haloRadius = new Float32Array(PARTICLE_COUNT)
  private readonly haloZ = new Float32Array(PARTICLE_COUNT)

  private ctx: CanvasRenderingContext2D | null = null

  constructor() {
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const a = (i * 2.3999632) % (Math.PI * 2)
      const r = 1.9 + ((i * 19) % 100) * 0.025
      this.haloAngle[i] = a
      this.haloRadius[i] = r
      this.haloZ[i] = -1.1 + (((i * 23) % 100) / 100 - 0.5) * 1.1
      this.curPos[i * 3] = Math.cos(a) * r
      this.curPos[i * 3 + 1] = Math.sin(a) * r * 0.7
      this.curPos[i * 3 + 2] = this.haloZ[i]
    }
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

  showVolume(percent: number): void {
    const pct = Math.max(0, Math.min(200, Math.round(percent)))
    this.mode = 'volume'
    this.volumePercent = pct
    this.holdTimer = 0.85
    const sig = `vol:${pct}`
    if (sig !== this.lastRenderSignature) {
      this.lastRenderSignature = sig
      this.rasterizeVolume(pct)
    }
  }

  showSkip(direction: 'next' | 'prev', trackTitle?: string): void {
    this.mode = direction === 'next' ? 'skip_next' : 'skip_prev'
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
    this.mode = 'leaderboard'
    this.modeAge = 0
    this.speechSeenDuringLeaderboard = false
    this.speechFinishedAt = -1
    this.holdTimer = 20 // safety upper bound; primarily dismissed once Sera finishes speaking!
    const sig = `lb:${gameTitle}:${rows.map((r) => `${r.playerName}:${r.score}`).join('|')}`
    if (sig !== this.lastRenderSignature) {
      this.lastRenderSignature = sig
      this.rasterizeLeaderboard(gameTitle, rows)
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
      this.targetPos[i3 + 2] = (((i * 29) % 100) / 100 - 0.5) * 0.12
      this.targetColor[i3] = rs[s] * 1.15
      this.targetColor[i3 + 1] = gs[s] * 1.15
      this.targetColor[i3 + 2] = bs[s] * 1.15
    }
    this.glyphCount = count
  }

  private rasterizeVolume(pct: number): void {
    const ctx = this.ensureCanvas()
    if (!ctx) return
    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H)
    const isBoost = pct > 100

    // Sleek glowing horizontal volume bar (split at 100% mark)
    const barX = 160
    const barY = 278
    const barW = 704
    const barH = 38
    ctx.strokeStyle = 'rgba(200,220,255,0.65)'
    ctx.lineWidth = 6
    ctx.strokeRect(barX, barY, barW, barH)

    const fillW = Math.max(8, Math.round((pct / 200) * barW))
    const grad = ctx.createLinearGradient(barX, barY, barX + barW, barY)
    grad.addColorStop(0, '#38bdf8')
    grad.addColorStop(0.5, '#f4f6fa')
    grad.addColorStop(0.75, '#f43f5e')
    grad.addColorStop(1, '#fbbf24')
    ctx.fillStyle = grad
    ctx.fillRect(barX + 4, barY + 4, Math.max(4, fillW - 8), barH - 8)

    // 100% notch marker in middle
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(barX + barW * 0.5 - 3, barY - 12, 6, barH + 24)

    // Bold percentage readout above bar
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = '800 116px system-ui, -apple-system, sans-serif'
    ctx.fillStyle = isBoost ? '#fbbf24' : '#ffffff'
    ctx.fillText(`${pct}%`, CANVAS_W * 0.5, 162)

    ctx.font = '700 34px system-ui, -apple-system, sans-serif'
    ctx.fillStyle = isBoost ? '#f472b6' : '#7dd3fc'
    ctx.fillText(isBoost ? 'BOOST FIESTA' : 'VOLUMEN', CANVAS_W * 0.5, 372)

    this.sampleCanvasToParticles(4)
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

    // Double triangle skip icon (▶▶ or ◀◀)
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

    // Background faint ring
    ctx.beginPath()
    ctx.arc(cx, cy, r, 0, Math.PI * 2)
    ctx.strokeStyle = 'rgba(180,200,255,0.35)'
    ctx.lineWidth = 10
    ctx.stroke()

    // Active progress arc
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

    // Subtle divider line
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

  step(
    dt: number,
    seraBusySpeakingOrThinking: boolean,
    bass: number,
    outPos: Float32Array,
    outCol: Float32Array,
    outMeta: Float32Array,
  ): void {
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
        // Hold while Sera thinks/speaks + 1.35s graceful reading tail (min 3.8s total)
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

    const wantBlend = this.mode !== 'none' && this.glyphCount > 0 ? 1 : 0
    const blendRate = wantBlend > this.visualBlend ? 8.5 : 4.2
    this.visualBlend += (wantBlend - this.visualBlend) * Math.min(1, dt * blendRate)
    if (this.visualBlend < 0.002) {
      this.visualBlend = 0
      return
    }

    const spring = 1 - Math.exp(-11.5 * dt)
    const t = this.elapsed
    const boostPulse = this.mode === 'volume' && this.volumePercent > 100 ? 1.18 + bass * 0.25 : 1.0

    for (let i = 0; i < this.glyphCount; i++) {
      const i3 = i * 3
      const i2 = i * 2
      const tx = this.targetPos[i3]
      const ty = this.targetPos[i3 + 1]
      const tz = this.targetPos[i3 + 2] + Math.sin(t * 4.5 + i * 0.05) * 0.03

      this.curPos[i3] += (tx - this.curPos[i3]) * spring
      this.curPos[i3 + 1] += (ty - this.curPos[i3 + 1]) * spring
      this.curPos[i3 + 2] += (tz - this.curPos[i3 + 2]) * spring

      outPos[i3] = this.curPos[i3]
      outPos[i3 + 1] = this.curPos[i3 + 1]
      outPos[i3 + 2] = this.curPos[i3 + 2]
      outCol[i3] = this.targetColor[i3] * boostPulse
      outCol[i3 + 1] = this.targetColor[i3 + 1] * boostPulse
      outCol[i3 + 2] = this.targetColor[i3 + 2] * boostPulse
      outMeta[i2] = 0.94
      outMeta[i2 + 1] = 0.96
    }

    // Subtle luminous framing ring for remaining particles
    for (let i = this.glyphCount; i < PARTICLE_COUNT; i++) {
      const i3 = i * 3
      const i2 = i * 2
      const ang = this.haloAngle[i] + t * (this.mode === 'download' ? 0.95 : 0.24)
      const rad = this.haloRadius[i] * (1.28 + bass * 0.16)
      const tx = Math.cos(ang) * rad * 1.4
      const ty = Math.sin(ang) * rad * 0.85
      const tz = this.haloZ[i]

      this.curPos[i3] += (tx - this.curPos[i3]) * Math.min(1, dt * 5)
      this.curPos[i3 + 1] += (ty - this.curPos[i3 + 1]) * Math.min(1, dt * 5)
      this.curPos[i3 + 2] += (tz - this.curPos[i3 + 2]) * Math.min(1, dt * 5)

      outPos[i3] = this.curPos[i3]
      outPos[i3 + 1] = this.curPos[i3 + 1]
      outPos[i3 + 2] = this.curPos[i3 + 2]

      if (this.mode === 'leaderboard') {
        outCol[i3] = 0.85
        outCol[i3 + 1] = 0.72
        outCol[i3 + 2] = 0.35
      } else {
        const p = ang * 0.7 + t * 0.9
        outCol[i3] = 0.45 + 0.45 * Math.cos(p)
        outCol[i3 + 1] = 0.52 + 0.42 * Math.cos(p + 2.094)
        outCol[i3 + 2] = 0.65 + 0.42 * Math.cos(p + 4.188)
      }
      outMeta[i2] = 0.42
      outMeta[i2 + 1] = 0.34
    }
  }
}

export const particleHologram = new ParticleHologramEngine()
