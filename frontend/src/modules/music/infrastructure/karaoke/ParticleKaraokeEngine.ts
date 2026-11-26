import { DEFAULT_SWARM_CONFIG } from '../../../avatar/domain/SwarmConfig'
import type { LyricLine, LyricSyllable, SyncedLyrics } from '../../domain/MusicTypes'

const PARTICLE_COUNT = DEFAULT_SWARM_CONFIG.particleCount
const LYRIC_BUDGET = 9200
const CANVAS_W = 1024
const CANVAS_H = 340
const LINE_PRELEAD_MS = 220

interface SyllableSpan {
  index: number
  row: number
  x0: number
  x1: number
  startMs: number
  endMs: number
}

export interface KaraokePreviewSnapshot {
  readonly activeLine: string
  readonly nextLine: string
  readonly hasActiveLyric: boolean
}

/**
 * Renders syllable-synced 3D particle karaoke directly into the 14,000-particle swarm GPU buffers:
 * - First ~9,200 particles morph smoothly into crisp 1-2 line 3D lyrics with per-syllable glow & Z-pop
 * - Remaining ~4,800 particles form a neon bass-reactive Party Aurora ring around the lyrics
 * - Zero React re-renders per frame; offscreen 2D canvas rasterizes ONLY when the lyric line changes (~1.5ms)
 */
export class ParticleKaraokeEngine {
  private lyrics: SyncedLyrics | null = null
  private activeLineIdx = -2
  private activeLineObj: LyricLine | null = null
  private activeGlyphCount = 0

  private readonly curPos = new Float32Array(PARTICLE_COUNT * 3)
  private readonly targetPos = new Float32Array(LYRIC_BUDGET * 3)
  private readonly particleSylIdx = new Int16Array(LYRIC_BUDGET)
  private readonly particleNormX = new Float32Array(LYRIC_BUDGET)
  private readonly haloPhase = new Float32Array(PARTICLE_COUNT)
  private readonly haloRadius = new Float32Array(PARTICLE_COUNT)
  private readonly haloTilt = new Float32Array(PARTICLE_COUNT)

  private ctx: CanvasRenderingContext2D | null = null
  private visualBlend = 0
  private elapsed = 0
  private preview: KaraokePreviewSnapshot = {
    activeLine: '',
    nextLine: '',
    hasActiveLyric: false,
  }

  constructor() {
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const a = (i * 2.3999632) % (Math.PI * 2)
      const r = 2.0 + ((i * 17) % 100) * 0.024
      this.haloPhase[i] = a
      this.haloRadius[i] = r
      this.haloTilt[i] = (((i * 31) % 100) / 100 - 0.5) * 1.35
      this.curPos[i * 3] = Math.cos(a) * r
      this.curPos[i * 3 + 1] = Math.sin(a) * r * 0.65
      this.curPos[i * 3 + 2] = -0.8 + this.haloTilt[i] * 0.4
    }
    this.particleSylIdx.fill(-1)
  }

  setLyrics(lyrics: SyncedLyrics | null): void {
    this.lyrics = lyrics
    this.activeLineIdx = -2
    this.activeLineObj = null
    this.activeGlyphCount = 0
    this.preview = {
      activeLine: '',
      nextLine: lyrics?.lines[0]?.text ?? '',
      hasActiveLyric: false,
    }
  }

  /**
   * Seamlessly hot-loads expanded progressive lyrics chunks without flickering or re-scattering
   * the currently active 3D particle lyric line.
   */
  updateLyricsIncremental(lyrics: SyncedLyrics): void {
    if (
      this.lyrics &&
      this.activeLineObj &&
      this.activeLineIdx >= 0 &&
      this.activeLineIdx < lyrics.lines.length
    ) {
      const sameLine = lyrics.lines[this.activeLineIdx]
      if (
        sameLine &&
        sameLine.text === this.activeLineObj.text &&
        Math.abs(sameLine.start_ms - this.activeLineObj.start_ms) < 120
      ) {
        this.lyrics = lyrics
        this.activeLineObj = sameLine
        return
      }
    }
    this.setLyrics(lyrics)
  }

  hasLyrics(): boolean {
    return this.lyrics !== null && this.lyrics.lines.length > 0
  }

  getVisualBlend(): number {
    return this.visualBlend
  }

  getPreview(): KaraokePreviewSnapshot {
    return this.preview
  }

  private ensureCanvas(): CanvasRenderingContext2D | null {
    if (this.ctx) return this.ctx
    if (typeof document === 'undefined') return null
    const c = document.createElement('canvas')
    c.width = CANVAS_W
    c.height = CANVAS_H
    const ctx = c.getContext('2d', { willReadFrequently: true })
    if (!ctx) return null
    this.ctx = ctx
    return ctx
  }

  private findLineIndex(nowMs: number): number {
    if (!this.lyrics || this.lyrics.lines.length === 0) return -1
    const lines = this.lyrics.lines
    const t = nowMs + LINE_PRELEAD_MS

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const nextStart = i + 1 < lines.length ? lines[i + 1].start_ms : line.end_ms + 1800
      const lineHoldEnd = Math.min(line.end_ms + 900, nextStart)
      if (t >= line.start_ms && t <= lineHoldEnd) {
        return i
      }
      // Show upcoming line briefly if it starts within 450ms
      if (t < line.start_ms && line.start_ms - t <= 450) {
        return i
      }
    }
    return -1
  }

  private findNextLineText(nowMs: number, currentIdx: number): string {
    if (!this.lyrics || this.lyrics.lines.length === 0) return ''
    const lines = this.lyrics.lines
    if (currentIdx >= 0 && currentIdx + 1 < lines.length) {
      return lines[currentIdx + 1].text
    }
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].start_ms > nowMs) {
        return lines[i].text
      }
    }
    return ''
  }

  private buildTargetsForLine(line: LyricLine): void {
    const ctx = this.ensureCanvas()
    if (!ctx) {
      this.activeGlyphCount = 0
      return
    }

    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H)
    const rawText = line.text.trim()
    if (!rawText) {
      this.activeGlyphCount = 0
      return
    }

    // Build word-level display chunks tied back to syllable indices
    const syls: readonly LyricSyllable[] =
      line.syllables && line.syllables.length > 0
        ? line.syllables
        : [{ text: rawText, start_ms: line.start_ms, end_ms: line.end_ms, is_part_of_word: false }]

    // Pick crisp bold font size scaled to line length so 1-2 lines always read clearly
    const charLen = rawText.length
    const fontSize = charLen <= 16 ? 88 : charLen <= 28 ? 72 : charLen <= 44 ? 58 : 48
    ctx.font = `800 ${fontSize}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    ctx.fillStyle = '#ffffff'

    const maxRowWidth = CANVAS_W - 110

    // Group syllables into wrapped rows
    interface DrawnToken {
      text: string
      sylIndex: number
      width: number
      spaceBefore: boolean
    }
    const tokens: DrawnToken[] = syls.map((s, idx) => {
      const spaceBefore = idx > 0 && !s.is_part_of_word
      const prefix = spaceBefore ? ' ' : ''
      return {
        text: prefix + s.text,
        sylIndex: idx,
        width: ctx.measureText(prefix + s.text).width,
        spaceBefore,
      }
    })

    const rows: DrawnToken[][] = [[]]
    let curW = 0
    for (const tok of tokens) {
      if (rows[rows.length - 1].length > 0 && curW + tok.width > maxRowWidth && rows.length < 3) {
        const cleanText = tok.text.trimStart()
        const cleanTok: DrawnToken = {
          ...tok,
          text: cleanText,
          width: ctx.measureText(cleanText).width,
          spaceBefore: false,
        }
        rows.push([cleanTok])
        curW = cleanTok.width
      } else {
        rows[rows.length - 1].push(tok)
        curW += tok.width
      }
    }

    const lineGap = Math.round(fontSize * 1.24)
    const totalH = (rows.length - 1) * lineGap
    const startY = CANVAS_H * 0.5 - totalH * 0.5

    const spans: SyllableSpan[] = []
    const rowBounds: Array<{ y0: number; y1: number; xMin: number; xMax: number }> = []

    rows.forEach((rowTokens, rIdx) => {
      const rowW = rowTokens.reduce((acc, item) => acc + item.width, 0)
      let x = (CANVAS_W - rowW) * 0.5
      const y = startY + rIdx * lineGap
      rowBounds.push({
        y0: y - lineGap * 0.52,
        y1: y + lineGap * 0.52,
        xMin: x,
        xMax: x + rowW,
      })
      for (const tok of rowTokens) {
        const x0 = x
        ctx.fillText(tok.text, x, y)
        const x1 = x + tok.width
        const srcSyl = syls[tok.sylIndex]
        spans.push({
          index: tok.sylIndex,
          row: rIdx,
          x0,
          x1,
          startMs: srcSyl.start_ms,
          endMs: srcSyl.end_ms,
        })
        x = x1
      }
    })

    // Sample lit pixels from canvas into 3D world coordinates
    const img = ctx.getImageData(0, 0, CANVAS_W, CANVAS_H).data
    const sampledX: number[] = []
    const sampledY: number[] = []
    const sampledSyl: number[] = []
    const sampledNormX: number[] = []

    const step = charLen > 34 ? 2 : 3
    for (let py = 0; py < CANVAS_H; py += step) {
      // Determine row for this scanline
      let rIdx = 0
      for (let r = 0; r < rowBounds.length; r++) {
        if (py >= rowBounds[r].y0 && py <= rowBounds[r].y1) {
          rIdx = r
          break
        }
      }
      for (let px = 0; px < CANVAS_W; px += step) {
        const alpha = img[(py * CANVAS_W + px) * 4 + 3]
        if (alpha < 110) continue

        let sylIdx = 0
        let bestDist = Infinity
        for (let s = 0; s < spans.length; s++) {
          const sp = spans[s]
          if (sp.row !== rIdx) continue
          if (px >= sp.x0 && px <= sp.x1) {
            sylIdx = sp.index
            bestDist = 0
            break
          }
          const d = px < sp.x0 ? sp.x0 - px : px - sp.x1
          if (d < bestDist) {
            bestDist = d
            sylIdx = sp.index
          }
        }

        sampledX.push(px)
        sampledY.push(py)
        sampledSyl.push(sylIdx)
        sampledNormX.push(px / CANVAS_W)
      }
    }

    const totalLit = sampledX.length
    if (totalLit === 0) {
      this.activeGlyphCount = 0
      return
    }

    const count = Math.min(LYRIC_BUDGET, totalLit)
    const stride = totalLit / count
    const worldScaleX = 6.2 / CANVAS_W
    const worldScaleY = 2.45 / CANVAS_H

    for (let i = 0; i < count; i++) {
      const srcIdx = Math.min(totalLit - 1, Math.floor(i * stride))
      const wx = (sampledX[srcIdx] - CANVAS_W * 0.5) * worldScaleX
      const wy = (CANVAS_H * 0.5 - sampledY[srcIdx]) * worldScaleY + 0.12
      const wz = (((i * 29) % 100) / 100 - 0.5) * 0.08

      this.targetPos[i * 3] = wx
      this.targetPos[i * 3 + 1] = wy
      this.targetPos[i * 3 + 2] = wz
      this.particleSylIdx[i] = sampledSyl[srcIdx]
      this.particleNormX[i] = sampledNormX[srcIdx]
    }
    for (let i = count; i < LYRIC_BUDGET; i++) {
      this.particleSylIdx[i] = -1
    }
    this.activeGlyphCount = count
  }

  step(
    dt: number,
    songTimeMs: number,
    bass: number,
    mid: number,
    treble: number,
    exitProgress: number,
    outPos: Float32Array,
    outCol: Float32Array,
    outMeta: Float32Array,
  ): void {
    this.elapsed += dt
    const offsetMs = this.lyrics?.offset_ms ?? 0
    const nowMs = songTimeMs + offsetMs
    const lineIdx = this.findLineIndex(nowMs)

    if (lineIdx !== this.activeLineIdx) {
      this.activeLineIdx = lineIdx
      if (lineIdx >= 0 && this.lyrics) {
        const line = this.lyrics.lines[lineIdx]
        this.activeLineObj = line
        this.buildTargetsForLine(line)
        this.preview = {
          activeLine: line.text,
          nextLine: this.findNextLineText(nowMs, lineIdx),
          hasActiveLyric: true,
        }
      } else {
        this.activeLineObj = null
        this.activeGlyphCount = 0
        this.preview = {
          activeLine: '',
          nextLine: this.findNextLineText(nowMs, -1),
          hasActiveLyric: false,
        }
      }
    }

    const wantBlend = this.activeLineObj !== null && this.activeGlyphCount > 0 ? 1 : 0
    const blendRate = wantBlend > this.visualBlend ? 5.2 : 3.2
    this.visualBlend += (wantBlend - this.visualBlend) * Math.min(1, dt * blendRate)
    if (this.visualBlend < 0.002) {
      this.visualBlend = 0
      return
    }

    const spring = 1 - Math.exp(-9.2 * dt)
    const t = this.elapsed
    const line = this.activeLineObj
    const hasSyllables = (line?.syllables?.length ?? 0) > 0
    const lineProgress =
      line && line.end_ms > line.start_ms
        ? Math.max(0, Math.min(1, (nowMs - line.start_ms) / (line.end_ms - line.start_ms)))
        : 0

    // Precompute per-syllable state (0=upcoming, 1=active singing now, 2=already sung)
    const sylCount = line?.syllables?.length ?? 0
    const sylStates = new Uint8Array(Math.max(1, sylCount))
    if (hasSyllables && line?.syllables) {
      for (let s = 0; s < sylCount; s++) {
        const syl = line.syllables[s]
        if (nowMs >= syl.start_ms - 40 && nowMs <= syl.end_ms + 80) {
          sylStates[s] = 1
        } else if (nowMs > syl.end_ms + 80) {
          sylStates[s] = 2
        } else {
          sylStates[s] = 0
        }
      }
    }

    // 1. Update glyph particles (0 .. activeGlyphCount - 1)
    for (let i = 0; i < this.activeGlyphCount; i++) {
      const i3 = i * 3
      const i2 = i * 2
      const sylIdx = this.particleSylIdx[i]
      let state = 0
      if (hasSyllables && sylIdx >= 0 && sylIdx < sylCount) {
        state = sylStates[sylIdx]
      } else {
        const nx = this.particleNormX[i]
        state = Math.abs(nx - lineProgress) < 0.09 ? 1 : nx < lineProgress ? 2 : 0
      }

      const zBoost = state === 1 ? 0.34 + bass * 0.16 : state === 2 ? 0.08 : -0.05
      const yRipple = state === 1 ? Math.sin(t * 14 + i * 0.17) * (0.015 + treble * 0.025) : 0
      const tx = this.targetPos[i3]
      const ty = this.targetPos[i3 + 1] + yRipple
      const tz = this.targetPos[i3 + 2] + zBoost

      this.curPos[i3] += (tx - this.curPos[i3]) * spring
      this.curPos[i3 + 1] += (ty - this.curPos[i3 + 1]) * spring
      this.curPos[i3 + 2] += (tz - this.curPos[i3 + 2]) * spring

      outPos[i3] = this.curPos[i3]
      outPos[i3 + 1] = this.curPos[i3 + 1]
      outPos[i3 + 2] = this.curPos[i3 + 2]

      if (exitProgress > 0.02) {
        // Turn incandescent pure white as the user holds two palms up to wake Sera
        outCol[i3] = 1.0 + exitProgress * 0.45
        outCol[i3 + 1] = 1.0 + exitProgress * 0.45
        outCol[i3 + 2] = 1.0 + exitProgress * 0.45
        outMeta[i2] = 0.95
        outMeta[i2 + 1] = 0.95
      } else if (state === 1) {
        // Active syllable: bright neon gold/amber + cyan peak
        const shimmer = 0.5 + 0.5 * Math.sin(t * 8 + this.particleNormX[i] * 6)
        outCol[i3] = 1.25 - shimmer * 0.25
        outCol[i3 + 1] = 0.96 + shimmer * 0.24
        outCol[i3 + 2] = 0.38 + shimmer * 0.85
        outMeta[i2] = 1.12 + treble * 0.28
        outMeta[i2 + 1] = 1.0
      } else if (state === 2) {
        // Sung syllable: vivid party cyan-magenta gradient
        const hueMix = 0.5 + 0.5 * Math.sin(t * 1.4 + this.particleNormX[i] * 4.0)
        outCol[i3] = 0.24 + hueMix * 0.88
        outCol[i3 + 1] = 0.95 - hueMix * 0.45
        outCol[i3 + 2] = 1.15
        outMeta[i2] = 0.88 + bass * 0.14
        outMeta[i2 + 1] = 0.92
      } else {
        // Upcoming syllable: crisp readable cool violet-white
        outCol[i3] = 0.72
        outCol[i3 + 1] = 0.76
        outCol[i3 + 2] = 0.98
        outMeta[i2] = 0.72
        outMeta[i2 + 1] = 0.68
      }
    }

    // 2. Remaining particles form a lush 3D neon Party Aurora halo framing the lyrics
    const pulseScale = 1 + bass * 0.22 - exitProgress * 0.35
    for (let i = this.activeGlyphCount; i < PARTICLE_COUNT; i++) {
      const i3 = i * 3
      const i2 = i * 2
      const angle = this.haloPhase[i] + t * (0.28 + mid * 0.45)
      const radius = this.haloRadius[i] * pulseScale
      const tx = Math.cos(angle) * radius * 1.45
      const ty = Math.sin(angle) * radius * 0.78 + Math.sin(angle * 3 - t * 2) * (0.14 + bass * 0.2)
      const tz = -1.15 + this.haloTilt[i] * 0.75 + Math.cos(angle * 2 + t) * 0.22

      this.curPos[i3] += (tx - this.curPos[i3]) * Math.min(1, dt * 4.5)
      this.curPos[i3 + 1] += (ty - this.curPos[i3 + 1]) * Math.min(1, dt * 4.5)
      this.curPos[i3 + 2] += (tz - this.curPos[i3 + 2]) * Math.min(1, dt * 4.5)

      outPos[i3] = this.curPos[i3]
      outPos[i3 + 1] = this.curPos[i3 + 1]
      outPos[i3 + 2] = this.curPos[i3 + 2]

      // Smooth aurora rainbow palette (cyan / magenta / electric violet / solar gold)
      const p = angle * 0.6 + t * 0.85
      const r = 0.55 + 0.52 * Math.cos(p)
      const g = 0.48 + 0.48 * Math.cos(p + 2.094)
      const b = 0.62 + 0.48 * Math.cos(p + 4.188)

      outCol[i3] = r + exitProgress * (1.1 - r)
      outCol[i3 + 1] = g + exitProgress * (1.1 - g)
      outCol[i3 + 2] = b + exitProgress * (1.1 - b)
      outMeta[i2] = 0.48 + treble * 0.35
      outMeta[i2 + 1] = 0.44 + bass * 0.26
    }
  }
}
