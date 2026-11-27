import { DEFAULT_SWARM_CONFIG } from '../../../avatar/domain/SwarmConfig'
import type { LyricLine, LyricSyllable, SyncedLyrics } from '../../domain/MusicTypes'

const PARTICLE_COUNT = DEFAULT_SWARM_CONFIG.particleCount
const ACTIVE_BUDGET = 7800
const ASCEND_BUDGET = 1800
const NEXT_BUDGET = 2400
const ASCEND_START_IDX = ACTIVE_BUDGET
const NEXT_START_IDX = ACTIVE_BUDGET + ASCEND_BUDGET
const CANVAS_W = 1440
const CANVAS_H = 420
const LINE_PRELEAD_MS = 240
const NEXT_LINE_HORIZON_MS = 12000
const MORPH_WAVE_DELAY_S = 0.18
const MORPH_ARC_DURATION_S = 0.46
const ASCEND_DURATION_S = 0.88

export interface CameraBasis {
  /** Unit right vector of the camera in swarm-group local space */
  readonly rx: number
  readonly ry: number
  readonly rz: number
  /** Unit up vector of the camera in swarm-group local space */
  readonly ux: number
  readonly uy: number
  readonly uz: number
  /** Unit forward vector pointing FROM origin TOWARD the camera (+Z depth toward viewer) */
  readonly fx: number
  readonly fy: number
  readonly fz: number
}

const DEFAULT_CAMERA_BASIS: CameraBasis = {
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

interface SyllableSpan {
  index: number
  row: number
  x0: number
  x1: number
}

interface RasterizedGlyphCloud {
  count: number
  localPos: Float32Array
  sylIdx: Int16Array
  sylLocalX: Float32Array
  normX: Float32Array
  isContour: Uint8Array
}

export interface KaraokePreviewSnapshot {
  readonly activeLine: string
  readonly nextLine: string
  readonly hasActiveLyric: boolean
}

export interface WordWrapItem {
  readonly text: string
}

function hash01(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123
  return x - Math.floor(x)
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

function cloneBasis(b: CameraBasis): CameraBasis {
  return {
    rx: b.rx,
    ry: b.ry,
    rz: b.rz,
    ux: b.ux,
    uy: b.uy,
    uz: b.uz,
    fx: b.fx,
    fy: b.fy,
    fz: b.fz,
  }
}

function basisForwardDot(a: CameraBasis, b: CameraBasis): number {
  return a.fx * b.fx + a.fy * b.fy + a.fz * b.fz
}

/**
 * Pure typography balancer: splits lyric words across 1..3 balanced rows so long verses
 * never leave an awkward orphan word hanging alone on the last line.
 */
export function balanceLyricRows<T extends WordWrapItem>(
  words: readonly T[],
  measureWidth: (text: string) => number,
  maxRowWidth: number,
): T[][] {
  if (words.length === 0) return []
  const joinWords = (slice: readonly T[]): string => slice.map((w) => w.text).join(' ')
  const fullWidth = measureWidth(joinWords(words))
  if (fullWidth <= maxRowWidth || words.length === 1) {
    return [[...words]]
  }

  // Try balanced 2-row split first (minimizes max row width + rewards splitting at natural punctuation)
  let bestSplit = -1
  let bestScore = Infinity
  let bestTwoFits = false

  for (let i = 1; i < words.length; i++) {
    const w1 = measureWidth(joinWords(words.slice(0, i)))
    const w2 = measureWidth(joinWords(words.slice(i)))
    const maxW = Math.max(w1, w2)
    const imbalance = Math.abs(w1 - w2)
    const endsWithPause = /[,.;:!?…]$/.test(words[i - 1].text)
    const orphanPenalty = i === words.length - 1 || i === 1 ? maxRowWidth * 0.14 : 0
    const pauseBonus =
      endsWithPause && maxW <= maxRowWidth && Math.min(w1, w2) >= maxW * 0.42
        ? maxRowWidth * 0.16
        : 0
    const score = maxW + imbalance * 0.32 + orphanPenalty - pauseBonus
    if (score < bestScore) {
      bestScore = score
      bestSplit = i
      bestTwoFits = maxW <= maxRowWidth
    }
  }

  if (bestSplit > 0 && (bestTwoFits || words.length <= 3)) {
    return [words.slice(0, bestSplit), words.slice(bestSplit)]
  }

  // Balanced 3-row split for very long verses
  let bestA = 1
  let bestB = Math.max(2, Math.floor((words.length * 2) / 3))
  let bestThreeScore = Infinity

  for (let a = 1; a < words.length - 1; a++) {
    const w1 = measureWidth(joinWords(words.slice(0, a)))
    if (w1 > maxRowWidth * 1.18) break
    for (let b = a + 1; b < words.length; b++) {
      const w2 = measureWidth(joinWords(words.slice(a, b)))
      const w3 = measureWidth(joinWords(words.slice(b)))
      const maxW = Math.max(w1, w2, w3)
      const minW = Math.min(w1, w2, w3)
      const orphanPenalty = b === words.length - 1 ? maxRowWidth * 0.14 : 0
      const score = maxW + (maxW - minW) * 0.35 + orphanPenalty
      if (score < bestThreeScore) {
        bestThreeScore = score
        bestA = a
        bestB = b
      }
    }
  }

  return [words.slice(0, bestA), words.slice(bestA, bestB), words.slice(bestB)]
}

/**
 * Hybrid Liquid-Morph + Apple Music 3D Ascent Particle Karaoke Engine:
 * - Active verse (0..7,799): 7,800 crystal-sharp contour-weighted particles ordered left-to-right
 *   (column-major x, y) with shallow holographic Z relief (0.16). When promoted from the waiting
 *   lower line, particles physically ascend smoothly from the lower line into center stage along
 *   a silky left-to-right liquid morph wave (and fall back to pure in-place liquid morph on jumps).
 * - Ascending Wake (7,800..9,599): 1,800 contour-prioritized particles preserve the finished verse's
 *   luminous neon silhouette, floating gracefully UPWARD and dissolving into stardust over 0.88s
 *   (Apple Music Lyrics 3D upward flow!).
 * - Upcoming verse (9,600..11,999): 2,400 legible ice-violet particles rise smoothly in from below
 *   into the lower preview slot with a soft fade-in.
 * - Remaining particles (12,000..13,999): emit meta.y = -1.0 to remain inside Sera's rimless
 *   Party Aurora 3D nebula.
 */
export class ParticleKaraokeEngine {
  private lyrics: SyncedLyrics | null = null
  private activeLineIdx = -2
  private nextLineIdx = -2
  private activeLineObj: LyricLine | null = null
  private lineAge = 0
  private nextLineAge = 0
  private ascendAge = ASCEND_DURATION_S + 1

  private activeGlyphCount = 0
  private ascendGlyphCount = 0
  private nextGlyphCount = 0

  private activeBasis: CameraBasis = DEFAULT_CAMERA_BASIS
  private ascendBasis: CameraBasis = DEFAULT_CAMERA_BASIS
  private nextBasis: CameraBasis = DEFAULT_CAMERA_BASIS
  private pendingExternalMorph = false

  private readonly curPos = new Float32Array(PARTICLE_COUNT * 3)
  private readonly activeLocalPos = new Float32Array(ACTIVE_BUDGET * 3)
  private readonly activeSylIdx = new Int16Array(ACTIVE_BUDGET)
  private readonly activeSylLocalX = new Float32Array(ACTIVE_BUDGET)
  private readonly activeNormX = new Float32Array(ACTIVE_BUDGET)
  private readonly activeContour = new Uint8Array(ACTIVE_BUDGET)
  private readonly lastActiveCol = new Float32Array(ACTIVE_BUDGET * 3)

  private readonly ascendStartPos = new Float32Array(ASCEND_BUDGET * 3)
  private readonly ascendColor = new Float32Array(ASCEND_BUDGET * 3)
  private readonly ascendDrift = new Float32Array(ASCEND_BUDGET * 3)
  private readonly ascendNormX = new Float32Array(ASCEND_BUDGET)

  private readonly nextLocalPos = new Float32Array(NEXT_BUDGET * 3)
  private readonly nextNormX = new Float32Array(NEXT_BUDGET)
  private readonly nextContour = new Uint8Array(NEXT_BUDGET)

  // Reusable per-frame scratch buffers for syllable sweep (zero GC allocations at 60 FPS)
  private sylProgressBuf = new Float32Array(128)
  private sylActiveFlagBuf = new Uint8Array(128)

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
      const r = 1.6 + hash01(i * 1.37) * 2.2
      this.curPos[i * 3] = Math.cos(a) * r
      this.curPos[i * 3 + 1] = (hash01(i * 2.91) - 0.5) * 2.4
      this.curPos[i * 3 + 2] = (hash01(i * 4.13) - 0.5) * 3.2 - 0.6
    }
    this.activeSylIdx.fill(-1)
  }

  setLyrics(lyrics: SyncedLyrics | null): void {
    this.lyrics = lyrics
    this.activeLineIdx = -2
    this.nextLineIdx = -2
    this.activeLineObj = null
    this.activeGlyphCount = 0
    this.ascendGlyphCount = 0
    this.nextGlyphCount = 0
    this.ascendAge = ASCEND_DURATION_S + 1
    this.lineAge = 0
    this.nextLineAge = 0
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

  hasVisibleGlyphAt(songTimeMs: number): boolean {
    if (!this.lyrics || this.lyrics.lines.length === 0) return false
    const nowMs = songTimeMs + (this.lyrics.offset_ms ?? 0)
    const lineIdx = this.findLineIndex(nowMs)
    if (lineIdx >= 0) return true
    return this.findUpcomingLineIndex(nowMs, lineIdx) >= 0
  }

  /**
   * Returns true during song intros, long instrumental solos/breaks (>= 4.5s without vocals),
   * outros, or tracks without synced lyrics so the 3D Particle Album Art can own the swarm
   * and morph directly into/out of Karaoke with zero flicker.
   */
  shouldShowAlbumArtAt(songTimeMs: number): boolean {
    if (!this.lyrics || this.lyrics.lines.length === 0) {
      return true
    }
    const lines = this.lyrics.lines
    const nowMs = songTimeMs + (this.lyrics.offset_ms ?? 0)
    if (this.findLineIndex(nowMs) >= 0) {
      return false
    }

    // Intro before first vocal line (leave 1.4s lead so Album Art melts straight into verse 1)
    const first = lines[0]
    if (nowMs < first.start_ms - 1400) {
      return true
    }

    let prevEndMs = -1
    let nextStartMs = -1
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i]
      if (ln.end_ms <= nowMs) {
        prevEndMs = Math.max(prevEndMs, ln.end_ms)
      } else if (ln.start_ms > nowMs) {
        nextStartMs = ln.start_ms
        break
      }
    }

    // Song outro after the final vocal line finishes
    if (nextStartMs < 0) {
      return prevEndMs >= 0 && nowMs >= prevEndMs + 900
    }

    // Long instrumental bridge / solo (>= 4.5s silent vocal span)
    const gapMs = nextStartMs - Math.max(0, prevEndMs)
    return gapMs >= 4500 && nowMs >= prevEndMs + 750 && nowMs <= nextStartMs - 1400
  }

  getVisualBlend(): number {
    return this.visualBlend
  }

  getPreview(): KaraokePreviewSnapshot {
    return this.preview
  }

  private updatePreviewIfChanged(activeLine: string, nextLine: string, hasActiveLyric: boolean): void {
    if (
      this.preview.activeLine === activeLine &&
      this.preview.nextLine === nextLine &&
      this.preview.hasActiveLyric === hasActiveLyric
    ) {
      return
    }
    this.preview = { activeLine, nextLine, hasActiveLyric }
  }

  /**
   * Keeps lyric preview metadata synced in the background while a temporary 3D hologram
   * (Volume, Skip ▶▶/◀◀, Download) owns the particles above Karaoke.
   */
  syncBackgroundClock(songTimeMs: number): void {
    if (!this.lyrics || this.lyrics.lines.length === 0) return
    const nowMs = songTimeMs + (this.lyrics.offset_ms ?? 0)
    const lineIdx = this.findLineIndex(nowMs)
    const upcomingIdx = this.findUpcomingLineIndex(nowMs, lineIdx)
    this.updatePreviewIfChanged(
      lineIdx >= 0 ? this.lyrics.lines[lineIdx].text : '',
      upcomingIdx >= 0 ? this.lyrics.lines[upcomingIdx].text : '',
      lineIdx >= 0,
    )
  }

  /**
   * Direct Hologram -> Karaoke morph handoff: adopts the exact visible 3D particle positions
   * of an outgoing hologram (Volume bar/digits, ▶▶ Skip icon, Download ring), sorted left-to-right
   * along the camera's right vector to match Karaoke's column-major slots -> zero cloud bounce!
   */
  adoptExternalPositions(
    livePos: Float32Array,
    liveMeta: Float32Array,
    cameraBasis: CameraBasis = DEFAULT_CAMERA_BASIS,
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

      // Map sorted outgoing hologram particles monotonically into ACTIVE (0..7,799) & NEXT (9,600..11,999)
      for (let i = 0; i < ACTIVE_BUDGET; i++) {
        const srcIdx = valid[order[Math.floor((i * sortedCount) / ACTIVE_BUDGET)]]
        const s3 = srcIdx * 3
        const i3 = i * 3
        this.curPos[i3] = livePos[s3]
        this.curPos[i3 + 1] = livePos[s3 + 1]
        this.curPos[i3 + 2] = livePos[s3 + 2]
      }
      for (let i = 0; i < NEXT_BUDGET; i++) {
        const srcIdx = valid[order[Math.floor((i * sortedCount) / NEXT_BUDGET)]]
        const s3 = srcIdx * 3
        const dst3 = (NEXT_START_IDX + i) * 3
        this.curPos[dst3] = livePos[s3]
        this.curPos[dst3 + 1] = livePos[s3 + 1]
        this.curPos[dst3 + 2] = livePos[s3 + 2]
      }
    }

    this.ascendGlyphCount = 0
    this.ascendAge = ASCEND_DURATION_S + 1
    this.lineAge = 0
    this.nextLineAge = 0
    this.pendingExternalMorph = true
    this.visualBlend = Math.max(this.visualBlend, Math.min(1, startBlend))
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
      if (t < line.start_ms && line.start_ms - t <= 450) {
        return i
      }
    }
    return -1
  }

  private findUpcomingLineIndex(nowMs: number, currentIdx: number): number {
    if (!this.lyrics || this.lyrics.lines.length === 0) return -1
    const lines = this.lyrics.lines
    if (currentIdx >= 0) {
      const candidate = currentIdx + 1
      if (candidate < lines.length && lines[candidate].start_ms - nowMs <= NEXT_LINE_HORIZON_MS) {
        return candidate
      }
      return -1
    }
    for (let i = 0; i < lines.length; i++) {
      const delta = lines[i].start_ms - nowMs
      if (delta > 0 && delta <= NEXT_LINE_HORIZON_MS) {
        return i
      }
    }
    return -1
  }

  private rasterizeLine(
    line: LyricLine,
    budget: number,
    options: {
      scaleX: number
      scaleY: number
      offsetY: number
      baseZ: number
      reliefDepth: number
      curveStrength: number
    },
  ): RasterizedGlyphCloud {
    const empty: RasterizedGlyphCloud = {
      count: 0,
      localPos: new Float32Array(0),
      sylIdx: new Int16Array(0),
      sylLocalX: new Float32Array(0),
      normX: new Float32Array(0),
      isContour: new Uint8Array(0),
    }

    const ctx = this.ensureCanvas()
    if (!ctx) return empty

    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H)
    const rawText = line.text.trim()
    if (!rawText) return empty

    const syls: readonly LyricSyllable[] =
      line.syllables && line.syllables.length > 0
        ? line.syllables
        : [{ text: rawText, start_ms: line.start_ms, end_ms: line.end_ms, is_part_of_word: false }]

    interface WordGroup {
      text: string
      parts: Array<{ text: string; sylIndex: number }>
    }
    const words: WordGroup[] = []
    for (let i = 0; i < syls.length; i++) {
      const piece = syls[i].text.replace(/\s+/g, ' ').trim()
      if (!piece) continue
      const attachToPrev =
        words.length > 0 && (syls[i].is_part_of_word === true || /^[,.;:!?)'"’\]]+$/.test(piece))
      if (attachToPrev) {
        const w = words[words.length - 1]
        w.text += piece
        w.parts.push({ text: piece, sylIndex: i })
      } else {
        words.push({ text: piece, parts: [{ text: piece, sylIndex: i }] })
      }
    }
    if (words.length === 0) return empty

    const fullJoined = words.map((w) => w.text).join(' ')
    const charLen = fullJoined.length
    const fontSize =
      charLen <= 14 ? 112 : charLen <= 24 ? 96 : charLen <= 38 ? 82 : charLen <= 54 ? 70 : 60
    ctx.font = `800 ${fontSize}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`
    if ('letterSpacing' in ctx) {
      ;(ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '2.5px'
    }
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    ctx.fillStyle = '#ffffff'

    const maxRowWidth = CANVAS_W - 140
    const rows = balanceLyricRows(words, (t) => ctx.measureText(t).width, maxRowWidth)

    const lineGap = Math.round(fontSize * 1.28)
    const totalH = (rows.length - 1) * lineGap
    const startY = CANVAS_H * 0.5 - totalH * 0.5

    const spans: SyllableSpan[] = []
    const rowBounds: Array<{ y0: number; y1: number }> = []

    rows.forEach((rowWords, rIdx) => {
      const rowStr = rowWords.map((w) => w.text).join(' ')
      const rowW = ctx.measureText(rowStr).width
      const startX = (CANVAS_W - rowW) * 0.5
      const y = startY + rIdx * lineGap
      rowBounds.push({
        y0: y - lineGap * 0.55,
        y1: y + lineGap * 0.55,
      })

      ctx.fillText(rowStr, startX, y)

      let charCursor = 0
      rowWords.forEach((word, wIdx) => {
        if (wIdx > 0) charCursor += 1
        for (const part of word.parts) {
          const x0 = startX + ctx.measureText(rowStr.slice(0, charCursor)).width
          charCursor += part.text.length
          const x1 = startX + ctx.measureText(rowStr.slice(0, charCursor)).width
          spans.push({ index: part.sylIndex, row: rIdx, x0, x1 })
        }
      })
    })

    const img = ctx.getImageData(0, 0, CANVAS_W, CANVAS_H).data

    interface SampledPixel {
      px: number
      py: number
      sylIdx: number
      sylLocalX: number
      contour: number
    }

    // Column-major scan (left-to-right X slices, top-to-bottom Y) so particle index `i` maps
    // deterministically to horizontal position across ANY two verses -> silky liquid morph!
    const step = budget >= 4000 ? 2 : 3
    const alphaAt = (x: number, y: number): number => {
      if (x < 0 || x >= CANVAS_W || y < 0 || y >= CANVAS_H) return 0
      return img[(y * CANVAS_W + x) * 4 + 3]
    }

    const pixels: SampledPixel[] = []
    let minPx = CANVAS_W
    let maxPx = 0

    for (let px = 0; px < CANVAS_W; px += step) {
      for (let py = 0; py < CANVAS_H; py += step) {
        const alpha = img[(py * CANVAS_W + px) * 4 + 3]
        if (alpha < 115) continue

        const isEdge =
          alphaAt(px - step, py) < 95 ||
          alphaAt(px + step, py) < 95 ||
          alphaAt(px, py - step) < 95 ||
          alphaAt(px, py + step) < 95

        // Contour-weighted sampling: keep 100% of crisp glyph edges + clean checkerboard interior fill
        if (!isEdge && ((px / step + py / step) & 1) === 1) {
          continue
        }

        let rIdx = 0
        for (let r = 0; r < rowBounds.length; r++) {
          if (py >= rowBounds[r].y0 && py <= rowBounds[r].y1) {
            rIdx = r
            break
          }
        }

        let sylIdx = 0
        let sylLocalX = 0.5
        let bestDist = Infinity
        for (let s = 0; s < spans.length; s++) {
          const sp = spans[s]
          if (sp.row !== rIdx) continue
          if (px >= sp.x0 && px <= sp.x1) {
            sylIdx = sp.index
            sylLocalX = clamp01((px - sp.x0) / Math.max(1, sp.x1 - sp.x0))
            bestDist = 0
            break
          }
          const d = px < sp.x0 ? sp.x0 - px : px - sp.x1
          if (d < bestDist) {
            bestDist = d
            sylIdx = sp.index
            sylLocalX = px < sp.x0 ? 0 : 1
          }
        }

        if (px < minPx) minPx = px
        if (px > maxPx) maxPx = px
        pixels.push({
          px,
          py,
          sylIdx,
          sylLocalX,
          contour: isEdge ? 1 : 0,
        })
      }
    }

    const totalLit = pixels.length
    if (totalLit === 0) return empty

    // Always fill the full fixed budget so EVERY particle has a continuous 1-to-1 trajectory
    // with zero popping between verses!
    const count = budget
    const localPos = new Float32Array(count * 3)
    const sylIdx = new Int16Array(count)
    const sylLocalX = new Float32Array(count)
    const normX = new Float32Array(count)
    const isContour = new Uint8Array(count)

    const worldScaleX = options.scaleX / CANVAS_W
    const worldScaleY = options.scaleY / CANVAS_H
    const jitterX = step * 0.24 * worldScaleX
    const jitterY = step * 0.24 * worldScaleY
    const spanPx = Math.max(1, maxPx - minPx)

    for (let i = 0; i < count; i++) {
      const srcIdx = Math.min(totalLit - 1, Math.floor((i * totalLit) / count))
      const p = pixels[srcIdx]
      const jx = (hash01(i * 1.91 + 0.3) - 0.5) * 2 * jitterX
      const jy = (hash01(i * 3.17 + 1.1) - 0.5) * 2 * jitterY

      const lx = (p.px - CANVAS_W * 0.5) * worldScaleX + jx
      const ly = (CANVAS_H * 0.5 - p.py) * worldScaleY + options.offsetY + jy

      // Shallow crystal Z relief (0.16) like the Volume Hologram digits — zero muddy dark back-shadow!
      const curveZ = -lx * lx * options.curveStrength
      const relief = (hash01(i * 5.73 + 2.7) - 0.35) * options.reliefDepth
      const lz = options.baseZ + curveZ + relief + (p.contour ? 0.025 : 0)

      localPos[i * 3] = lx
      localPos[i * 3 + 1] = ly
      localPos[i * 3 + 2] = lz
      sylIdx[i] = p.sylIdx
      sylLocalX[i] = p.sylLocalX
      normX[i] = clamp01((p.px - minPx) / spanPx)
      isContour[i] = p.contour
    }

    return { count, localPos, sylIdx, sylLocalX, normX, isContour }
  }

  /**
   * Apple Music 3D Rising Wake: captures a crisp contour-prioritized silhouette of the outgoing
   * active verse (with its live neon colors!) so it glides gracefully UPWARD and dissolves as
   * stardust while the lower verse rises smoothly into center stage.
   */
  private snapshotActiveIntoAscendingWake(): void {
    if (this.activeGlyphCount <= 0) return

    // Collect contour indices first so the rising silhouette stays legible as it floats upward
    const picked: number[] = []
    for (let i = 0; i < this.activeGlyphCount; i++) {
      if (this.activeContour[i] === 1) picked.push(i)
    }
    const sourceList = picked.length >= ASCEND_BUDGET ? picked : null
    const sourceTotal = sourceList ? sourceList.length : this.activeGlyphCount
    const wakeCount = Math.min(ASCEND_BUDGET, sourceTotal)

    this.ascendBasis = cloneBasis(this.activeBasis)
    this.ascendGlyphCount = wakeCount
    this.ascendAge = 0

    for (let i = 0; i < wakeCount; i++) {
      const samplePos = Math.min(sourceTotal - 1, Math.floor((i * sourceTotal) / wakeCount))
      const srcIdx = sourceList ? sourceList[samplePos] : samplePos
      const src3 = srcIdx * 3
      const i3 = i * 3

      this.ascendStartPos[i3] = this.curPos[src3]
      this.ascendStartPos[i3 + 1] = this.curPos[src3 + 1]
      this.ascendStartPos[i3 + 2] = this.curPos[src3 + 2]

      const cr = this.lastActiveCol[src3]
      const cg = this.lastActiveCol[src3 + 1]
      const cb = this.lastActiveCol[src3 + 2]
      this.ascendColor[i3] = cr > 0.05 ? cr : 0.65
      this.ascendColor[i3 + 1] = cg > 0.05 ? cg : 0.85
      this.ascendColor[i3 + 2] = cb > 0.05 ? cb : 1.18

      this.ascendNormX[i] = this.activeNormX[srcIdx]
      // Gentle upward stardust drift (horizontal softness + upward lift)
      this.ascendDrift[i3] = (hash01(i * 3.13 + 0.5) - 0.5) * 0.34
      this.ascendDrift[i3 + 1] = hash01(i * 5.27 + 1.3) * 0.28
      this.ascendDrift[i3 + 2] = (hash01(i * 7.41 + 2.1) - 0.5) * 0.28
    }
  }

  private seedActiveParticlesFromNextOrRibbon(
    hadMatchingNext: boolean,
    count: number,
    basis: CameraBasis,
  ): void {
    for (let i = 0; i < count; i++) {
      const i3 = i * 3
      if (hadMatchingNext && this.nextGlyphCount > 0) {
        // Monotonic left-to-right handoff from NEXT's column-major slots -> the lower line physically
        // rises UPWARD into center stage and liquid-morphs cleanly with ZERO row scrambling!
        const srcIdx = Math.min(
          this.nextGlyphCount - 1,
          Math.floor((i * this.nextGlyphCount) / count),
        )
        const src = (NEXT_START_IDX + srcIdx) * 3
        this.curPos[i3] = this.curPos[src]
        this.curPos[i3 + 1] = this.curPos[src + 1]
        this.curPos[i3 + 2] = this.curPos[src + 2]
      } else {
        // Condense cleanly from a soft luminous ribbon right below & behind the target letters
        const nx = this.activeNormX[i]
        const lx = (nx - 0.5) * 5.4 + (hash01(i * 2.13) - 0.5) * 0.5
        const ly = -0.75 + (hash01(i * 3.71) - 0.5) * 0.65
        const lz = -0.85 - hash01(i * 6.19) * 0.55
        this.curPos[i3] = lx * basis.rx + ly * basis.ux + lz * basis.fx
        this.curPos[i3 + 1] = lx * basis.ry + ly * basis.uy + lz * basis.fy
        this.curPos[i3 + 2] = lx * basis.rz + ly * basis.uz + lz * basis.fz
      }
    }
  }

  private buildActiveLine(
    line: LyricLine,
    hadExistingActive: boolean,
    promotedFromNext: boolean,
    camBasis: CameraBasis,
  ): void {
    const cloud = this.rasterizeLine(line, ACTIVE_BUDGET, {
      scaleX: 6.45,
      scaleY: 2.38,
      offsetY: 0.24,
      baseZ: 0.44,
      reliefDepth: 0.16,
      curveStrength: 0.042,
    })
    this.activeBasis = cloneBasis(camBasis)
    this.activeLocalPos.set(cloud.localPos, 0)
    this.activeSylIdx.set(cloud.sylIdx, 0)
    this.activeSylLocalX.set(cloud.sylLocalX, 0)
    this.activeNormX.set(cloud.normX, 0)
    this.activeContour.set(cloud.isContour, 0)
    for (let i = cloud.count; i < ACTIVE_BUDGET; i++) {
      this.activeSylIdx[i] = -1
    }
    this.activeGlyphCount = cloud.count
    this.lineAge = 0

    // Hybrid Apple Music 3D + Liquid Morph:
    // - If we just received a direct handoff from Volume/Skip/Download (`pendingExternalMorph`),
    //   KEEP the adopted `curPos` so the outgoing hologram melts straight into the lyric letters!
    // - When the next verse was already waiting cleanly below (promotedFromNext && nextGlyphCount > 0),
    //   hand off NEXT's exact left-to-right particles so the lower line physically RISES UP into
    //   center stage and blooms into crystal letters while the finished line floats upward above!
    // - On seeks / rapid lines without a matching preview, keep curPos in place for pure Liquid Morph!
    if (
      !this.pendingExternalMorph &&
      cloud.count > 0 &&
      ((promotedFromNext && this.nextGlyphCount > 0) || !hadExistingActive)
    ) {
      this.seedActiveParticlesFromNextOrRibbon(promotedFromNext, cloud.count, this.activeBasis)
    }
  }

  private buildNextLine(line: LyricLine | null, camBasis: CameraBasis): void {
    if (!line) {
      this.nextGlyphCount = 0
      return
    }
    const cloud = this.rasterizeLine(line, NEXT_BUDGET, {
      scaleX: 4.85,
      scaleY: 1.72,
      offsetY: -1.18,
      baseZ: -1.25,
      reliefDepth: 0.11,
      curveStrength: 0.032,
    })
    this.nextBasis = cloneBasis(camBasis)
    this.nextLocalPos.set(cloud.localPos, 0)
    this.nextNormX.set(cloud.normX, 0)
    this.nextContour.set(cloud.isContour, 0)
    this.nextGlyphCount = cloud.count
    this.nextLineAge = 0

    // When morphing straight from an outgoing hologram (Volume/Skip/Download), keep adopted curPos
    // so NEXT also unweaves seamlessly out of the hologram instead of teleporting from below!
    if (!this.pendingExternalMorph) {
      const b = this.nextBasis
      for (let i = 0; i < cloud.count; i++) {
        const idx = (NEXT_START_IDX + i) * 3
        const i3 = i * 3
        const lx = cloud.localPos[i3]
        const ly = cloud.localPos[i3 + 1] - 0.56
        const lz = cloud.localPos[i3 + 2] - 0.42
        this.curPos[idx] = lx * b.rx + ly * b.ux + lz * b.fx
        this.curPos[idx + 1] = lx * b.ry + ly * b.uy + lz * b.fy
        this.curPos[idx + 2] = lx * b.rz + ly * b.uz + lz * b.fz
      }
    }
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
    cameraBasis: CameraBasis = DEFAULT_CAMERA_BASIS,
  ): void {
    this.elapsed += dt
    this.lineAge += dt
    this.nextLineAge += dt
    if (this.ascendGlyphCount > 0) {
      this.ascendAge += dt
      if (this.ascendAge >= ASCEND_DURATION_S) {
        this.ascendGlyphCount = 0
      }
    }

    const offsetMs = this.lyrics?.offset_ms ?? 0
    const nowMs = songTimeMs + offsetMs
    const lineIdx = this.findLineIndex(nowMs)
    const upcomingIdx = this.findUpcomingLineIndex(nowMs, lineIdx)

    if (lineIdx !== this.activeLineIdx) {
      // Snapshot outgoing verse into the rising Apple Music 3D stardust wake (skip on external hologram handoff!)
      if (this.activeGlyphCount > 0 && !this.pendingExternalMorph) {
        this.snapshotActiveIntoAscendingWake()
      }
      const hadExistingActive = this.activeGlyphCount > 0 && lineIdx >= 0
      const promotedFromNext = lineIdx >= 0 && lineIdx === this.nextLineIdx
      this.activeLineIdx = lineIdx
      if (lineIdx >= 0 && this.lyrics) {
        const line = this.lyrics.lines[lineIdx]
        this.activeLineObj = line
        this.buildActiveLine(line, hadExistingActive, promotedFromNext, cameraBasis)
      } else {
        this.activeLineObj = null
        this.activeGlyphCount = 0
      }
    } else if (this.pendingExternalMorph && this.activeGlyphCount > 0) {
      // Same verse resumed after temporary Volume/Skip overlay: re-anchor to current camera gaze cleanly
      this.activeBasis = cloneBasis(cameraBasis)
    }

    if (upcomingIdx !== this.nextLineIdx) {
      this.nextLineIdx = upcomingIdx
      const nextLineObj = upcomingIdx >= 0 && this.lyrics ? this.lyrics.lines[upcomingIdx] : null
      this.buildNextLine(nextLineObj, cameraBasis)
    } else if (this.nextGlyphCount > 0 && basisForwardDot(this.nextBasis, cameraBasis) < 0.86) {
      // If user orbited far (>30°), softly re-anchor the upcoming preview behind their new gaze
      this.nextBasis = cloneBasis(cameraBasis)
    }
    this.pendingExternalMorph = false

    const nextText =
      upcomingIdx >= 0 && this.lyrics ? this.lyrics.lines[upcomingIdx].text : ''
    this.updatePreviewIfChanged(
      this.activeLineObj?.text ?? '',
      nextText,
      this.activeLineObj !== null && this.activeGlyphCount > 0,
    )

    const hasAnyGlyph =
      this.activeGlyphCount > 0 || this.ascendGlyphCount > 0 || this.nextGlyphCount > 0
    const wantBlend = hasAnyGlyph ? 1 : 0
    const blendRate = wantBlend > this.visualBlend ? 6.2 : 3.2
    this.visualBlend += (wantBlend - this.visualBlend) * Math.min(1, dt * blendRate)
    if (this.visualBlend < 0.002) {
      this.visualBlend = 0
      return
    }

    const t = this.elapsed
    const line = this.activeLineObj
    const hasSyllables = (line?.syllables?.length ?? 0) > 0
    const lineProgress =
      line && line.end_ms > line.start_ms
        ? clamp01((nowMs - line.start_ms) / (line.end_ms - line.start_ms))
        : 0

    // Continuous 0..1 syllable progress reusing pre-allocated scratch buffers (zero 60 FPS allocations)
    const sylCount = line?.syllables?.length ?? 0
    if (sylCount > this.sylProgressBuf.length) {
      const nextCap = Math.max(sylCount, this.sylProgressBuf.length * 2)
      this.sylProgressBuf = new Float32Array(nextCap)
      this.sylActiveFlagBuf = new Uint8Array(nextCap)
    }
    const sylProgress = this.sylProgressBuf
    const sylActiveFlag = this.sylActiveFlagBuf
    if (hasSyllables && line?.syllables) {
      for (let s = 0; s < sylCount; s++) {
        const syl = line.syllables[s]
        if (nowMs < syl.start_ms - 35) {
          sylProgress[s] = 0
          sylActiveFlag[s] = 0
        } else if (nowMs > syl.end_ms + 75) {
          sylProgress[s] = 1
          sylActiveFlag[s] = 2
        } else {
          const dur = Math.max(45, syl.end_ms - syl.start_ms)
          sylProgress[s] = clamp01((nowMs - syl.start_ms) / dur)
          sylActiveFlag[s] = 1
        }
      }
    }

    // 1. Sculpt ACTIVE Hybrid Liquid-Morph + Ascending 3D lyric particles anchored in `this.activeBasis`
    const ab = this.activeBasis
    const baseSpring = 1 - Math.exp(-18.5 * dt)
    const inMorphWindow = this.lineAge < MORPH_WAVE_DELAY_S + MORPH_ARC_DURATION_S

    for (let i = 0; i < this.activeGlyphCount; i++) {
      const i3 = i * 3
      const i2 = i * 2
      const nx = this.activeNormX[i]
      const isEdge = this.activeContour[i] === 1

      // Left-to-right liquid morph wave: left edge rises & settles first, rolling smoothly across
      // the phrase like liquid light!
      let spring = baseSpring
      let morphArcZ = 0
      let morphFlash = 0
      if (inMorphWindow) {
        const delay = nx * MORPH_WAVE_DELAY_S
        const localAge = this.lineAge - delay
        if (localAge <= 0) {
          spring = 1 - Math.exp(-4.2 * dt)
        } else {
          const waveP = clamp01(localAge / MORPH_ARC_DURATION_S)
          const smooth = waveP * waveP * (3 - 2 * waveP)
          spring = 1 - Math.exp(-(13.5 + smooth * 12.5) * dt)
          const bell = Math.sin(waveP * Math.PI)
          morphArcZ = bell * 0.14
          morphFlash = bell * 0.22
        }
      }

      // Compute continuous karaoke light-wave position on this particle
      let sungFactor = 0 // 0 = unsung, 1 = fully sung
      let crestGlow = 0 // 0..1 bright leading-edge wave crest right where the singer's voice is
      if (hasSyllables) {
        const sIdx = this.activeSylIdx[i]
        if (sIdx >= 0 && sIdx < sylCount) {
          const st = sylActiveFlag[sIdx]
          if (st === 2) {
            sungFactor = 1
          } else if (st === 1) {
            const prog = sylProgress[sIdx]
            const lxSyl = this.activeSylLocalX[i]
            const delta = prog - lxSyl
            if (delta >= 0) {
              sungFactor = 1
            } else if (delta > -0.18) {
              sungFactor = 1 + delta / 0.18
            }
            const distToCrest = Math.abs(delta)
            if (distToCrest < 0.26) {
              const c = 1 - distToCrest / 0.26
              crestGlow = c * c
            }
          }
        }
      } else {
        const delta = lineProgress - nx
        if (delta >= 0) {
          sungFactor = 1
        } else if (delta > -0.08) {
          sungFactor = 1 + delta / 0.08
        }
        const distToCrest = Math.abs(delta)
        if (distToCrest < 0.11) {
          const c = 1 - distToCrest / 0.11
          crestGlow = c * c
        }
      }

      const zPop = crestGlow * (0.24 + bass * 0.12) + sungFactor * 0.06 + morphArcZ
      const yLift =
        crestGlow * (0.036 + treble * 0.022) + Math.sin(t * 1.45 + nx * 3.1) * 0.018

      const lx = this.activeLocalPos[i3]
      const ly = this.activeLocalPos[i3 + 1] + yLift
      const lz = this.activeLocalPos[i3 + 2] + zPop

      const tx = lx * ab.rx + ly * ab.ux + lz * ab.fx
      const ty = lx * ab.ry + ly * ab.uy + lz * ab.fy
      const tz = lx * ab.rz + ly * ab.uz + lz * ab.fz

      this.curPos[i3] += (tx - this.curPos[i3]) * spring
      this.curPos[i3 + 1] += (ty - this.curPos[i3 + 1]) * spring
      this.curPos[i3 + 2] += (tz - this.curPos[i3 + 2]) * spring

      outPos[i3] = this.curPos[i3]
      outPos[i3 + 1] = this.curPos[i3 + 1]
      outPos[i3 + 2] = this.curPos[i3 + 2]

      if (exitProgress > 0.02) {
        const eBoost = 1.05 + exitProgress * 0.42
        outCol[i3] = eBoost
        outCol[i3 + 1] = eBoost
        outCol[i3 + 2] = eBoost
        this.lastActiveCol[i3] = eBoost
        this.lastActiveCol[i3 + 1] = eBoost
        this.lastActiveCol[i3 + 2] = eBoost
        outMeta[i2] = 0.96
        outMeta[i2 + 1] = 0.98
      } else {
        const gradWave = clamp01(nx * 0.85 + 0.075 + Math.sin(t * 1.2 + mid) * 0.08)
        let sungR: number
        let sungG: number
        let sungB: number
        if (gradWave <= 0.5) {
          const k = gradWave * 2
          sungR = 0.28 + k * 0.72
          sungG = 0.96 - k * 0.14
          sungB = 1.28
        } else {
          const k = (gradWave - 0.5) * 2
          sungR = 1.0 + k * 0.28
          sungG = 0.82 - k * 0.42
          sungB = 1.28 - k * 0.16
        }

        const edgeBoost = isEdge ? 1.08 : 0.96
        let r = (0.86 + (sungR - 0.86) * sungFactor) * edgeBoost
        let g = (0.91 + (sungG - 0.91) * sungFactor) * edgeBoost
        let b = (1.1 + (sungB - 1.1) * sungFactor) * edgeBoost

        if (crestGlow > 0.005) {
          r += (1.42 - r) * crestGlow
          g += (1.24 - g) * crestGlow
          b += (0.76 - b) * crestGlow
        }
        if (morphFlash > 0.005) {
          r += morphFlash * 0.42
          g += morphFlash * 0.52
          b += morphFlash * 0.62
        }

        outCol[i3] = r
        outCol[i3 + 1] = g
        outCol[i3 + 2] = b
        this.lastActiveCol[i3] = r
        this.lastActiveCol[i3 + 1] = g
        this.lastActiveCol[i3 + 2] = b
        outMeta[i2] =
          (isEdge ? 0.94 : 0.86) +
          sungFactor * 0.06 +
          crestGlow * (0.18 + treble * 0.16) +
          bass * 0.04
        outMeta[i2 + 1] = Math.min(1.0, 0.84 + sungFactor * 0.12 + crestGlow * 0.12)
      }
    }

    for (let i = this.activeGlyphCount; i < ASCEND_START_IDX; i++) {
      const i2 = i * 2
      outMeta[i2] = 1.0
      outMeta[i2 + 1] = -1.0
    }

    // 2. Render ASCENDING WAKE of the finished verse (Apple Music 3D upward dissolve!)
    if (this.ascendGlyphCount > 0) {
      const eb = this.ascendBasis
      for (let i = 0; i < this.ascendGlyphCount; i++) {
        const pIdx = ASCEND_START_IDX + i
        const p3 = pIdx * 3
        const p2 = pIdx * 2
        const i3 = i * 3

        // Slight left-to-right wave offset so the finished verse lifts off smoothly like silk
        const localP = clamp01((this.ascendAge - this.ascendNormX[i] * 0.12) / (ASCEND_DURATION_S - 0.12))
        const easeOut = 1 - (1 - localP) * (1 - localP) * (1 - localP)
        const fade = Math.pow(1 - localP, 1.75)

        const rise = easeOut * 1.18
        const recede = easeOut * 0.62
        const driftScale = localP * localP

        const ex =
          this.ascendStartPos[i3] +
          eb.ux * rise -
          eb.fx * recede +
          this.ascendDrift[i3] * driftScale
        const ey =
          this.ascendStartPos[i3 + 1] +
          eb.uy * rise -
          eb.fy * recede +
          this.ascendDrift[i3 + 1] * driftScale
        const ez =
          this.ascendStartPos[i3 + 2] +
          eb.uz * rise -
          eb.fz * recede +
          this.ascendDrift[i3 + 2] * driftScale

        this.curPos[p3] = ex
        this.curPos[p3 + 1] = ey
        this.curPos[p3 + 2] = ez
        outPos[p3] = ex
        outPos[p3 + 1] = ey
        outPos[p3 + 2] = ez

        outCol[p3] = this.ascendColor[i3] * (0.45 + 0.55 * fade)
        outCol[p3 + 1] = this.ascendColor[i3 + 1] * (0.45 + 0.55 * fade)
        outCol[p3 + 2] = this.ascendColor[i3 + 2] * (0.55 + 0.45 * fade)
        outMeta[p2] = 0.82 * (0.45 + 0.55 * fade)
        outMeta[p2 + 1] = 0.72 * fade
      }
    }

    for (let i = ASCEND_START_IDX + this.ascendGlyphCount; i < NEXT_START_IDX; i++) {
      const i2 = i * 2
      outMeta[i2] = 1.0
      outMeta[i2 + 1] = -1.0
    }

    // 3. Sculpt UPCOMING line rising gently into the lower stage slot with soft fade-in (`this.nextBasis`)
    const nextSpring = 1 - Math.exp(-(this.nextLineAge < 0.5 ? 11.5 : 8.0) * dt)
    const nextFadeRaw = clamp01(this.nextLineAge / 0.46)
    const nextFadeIn = nextFadeRaw * nextFadeRaw * (3 - 2 * nextFadeRaw)
    const nb = this.nextBasis
    for (let i = 0; i < this.nextGlyphCount; i++) {
      const pIdx = NEXT_START_IDX + i
      const p3 = pIdx * 3
      const p2 = pIdx * 2
      const i3 = i * 3
      const isEdge = this.nextContour[i] === 1

      const lx = this.nextLocalPos[i3]
      const ly = this.nextLocalPos[i3 + 1] + Math.sin(t * 1.1 + this.nextNormX[i] * 2.5) * 0.025
      const lz = this.nextLocalPos[i3 + 2] + bass * 0.06

      const tx = lx * nb.rx + ly * nb.ux + lz * nb.fx
      const ty = lx * nb.ry + ly * nb.uy + lz * nb.fy
      const tz = lx * nb.rz + ly * nb.uz + lz * nb.fz

      this.curPos[p3] += (tx - this.curPos[p3]) * nextSpring
      this.curPos[p3 + 1] += (ty - this.curPos[p3 + 1]) * nextSpring
      this.curPos[p3 + 2] += (tz - this.curPos[p3 + 2]) * nextSpring

      outPos[p3] = this.curPos[p3]
      outPos[p3 + 1] = this.curPos[p3 + 1]
      outPos[p3 + 2] = this.curPos[p3 + 2]

      if (exitProgress > 0.02) {
        outCol[p3] = 0.92
        outCol[p3 + 1] = 0.92
        outCol[p3 + 2] = 0.92
        outMeta[p2] = 0.72
        outMeta[p2 + 1] = 0.45 * nextFadeIn
      } else {
        const edgeBoost = isEdge ? 1.12 : 0.95
        outCol[p3] = 0.62 * edgeBoost
        outCol[p3 + 1] = 0.74 * edgeBoost
        outCol[p3 + 2] = 1.14 * edgeBoost
        outMeta[p2] = (isEdge ? 0.78 : 0.7) * (0.7 + 0.3 * nextFadeIn)
        outMeta[p2 + 1] = (isEdge ? 0.68 : 0.56) * nextFadeIn
      }
    }

    // 4. All remaining particles stay 100% inside Sera's rimless Party Aurora 3D Nebula!
    for (let i = NEXT_START_IDX + this.nextGlyphCount; i < PARTICLE_COUNT; i++) {
      const i2 = i * 2
      outMeta[i2] = 1.0
      outMeta[i2 + 1] = -1.0
    }
  }
}
