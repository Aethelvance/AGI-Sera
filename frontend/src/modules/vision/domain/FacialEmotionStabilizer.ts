export type FacialEmotionState =
  | 'alegre'
  | 'concentrado'
  | 'sorprendido'
  | 'desanimado'
  | 'neutro'

export interface FacialExpressionSnapshot {
  readonly state: FacialEmotionState
  readonly confidence: number
  readonly sustainedSec: number
  readonly calibrated: boolean
}

export const NEUTRAL_FACIAL_EXPRESSION: FacialExpressionSnapshot = {
  state: 'neutro',
  confidence: 0,
  sustainedSec: 0,
  calibrated: false,
}

interface SampleFrame {
  readonly timeSec: number
  readonly state: FacialEmotionState
  readonly score: number
}

const CALIBRATION_DURATION_SEC = 2.8
const WINDOW_DURATION_SEC = 2.6
const ENTER_RATIO = 0.65
const EXIT_RATIO = 0.4

const MIN_SUSTAIN_SEC: Record<FacialEmotionState, number> = {
  alegre: 0.8,
  sorprendido: 0.9,
  concentrado: 1.5,
  desanimado: 2.0,
  neutro: 0,
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}

function avg2(map: Record<string, number>, a: string, b: string): number {
  return ((map[a] ?? 0) + (map[b] ?? 0)) * 0.5
}

/**
 * Stabilizes noisy frame-by-frame MediaPipe FaceLandmarker 52-blendshape readings into
 * jitter-free emotional states using:
 * 1. Personal resting-face baseline calibration (first ~2.8s)
 * 2. Active-speech mouth oscillation suppression (prevents talking -> false surprise/frown)
 * 3. Sliding majority window (~2.6s) + enter/exit hysteresis
 */
export class FacialEmotionStabilizer {
  private elapsedSec = 0
  private calibFrames = 0
  private baseSmile = 0
  private baseBrowDown = 0
  private baseBrowUp = 0
  private baseFrown = 0
  private baseEyeWide = 0
  private calibrated = false

  private lastJawOpen = 0
  private jawMotionEma = 0

  private readonly samples: SampleFrame[] = []
  private activeState: FacialEmotionState = 'neutro'
  private activeSinceSec = 0
  private activeConfidence = 0

  reset(): void {
    this.elapsedSec = 0
    this.calibFrames = 0
    this.baseSmile = 0
    this.baseBrowDown = 0
    this.baseBrowUp = 0
    this.baseFrown = 0
    this.baseEyeWide = 0
    this.calibrated = false
    this.lastJawOpen = 0
    this.jawMotionEma = 0
    this.samples.length = 0
    this.activeState = 'neutro'
    this.activeSinceSec = 0
    this.activeConfidence = 0
  }

  update(blendshapes: Record<string, number>, dtSec: number): FacialExpressionSnapshot {
    const dt = Math.max(0.01, Math.min(0.4, dtSec))
    this.elapsedSec += dt

    const smile = avg2(blendshapes, 'mouthSmileLeft', 'mouthSmileRight')
    const cheek = avg2(blendshapes, 'cheekSquintLeft', 'cheekSquintRight')
    const browDown = avg2(blendshapes, 'browDownLeft', 'browDownRight')
    const browInnerUp = blendshapes.browInnerUp ?? 0
    const browOuterUp = avg2(blendshapes, 'browOuterUpLeft', 'browOuterUpRight')
    const browUp = Math.max(browInnerUp, browOuterUp * 0.85)
    const frown = avg2(blendshapes, 'mouthFrownLeft', 'mouthFrownRight')
    const eyeWide = avg2(blendshapes, 'eyeWideLeft', 'eyeWideRight')
    const jawOpen = blendshapes.jawOpen ?? 0

    // Track rapid jaw oscillation to detect active speaking and suppress mouth-driven false triggers
    const jawDelta = Math.abs(jawOpen - this.lastJawOpen)
    this.lastJawOpen = jawOpen
    this.jawMotionEma = this.jawMotionEma * 0.72 + jawDelta * 0.28
    const isTalkingMouth = this.jawMotionEma > 0.032

    // 1. Personal resting-face baseline calibration (only accumulate calm frames)
    if (!this.calibrated) {
      const calmFrame = smile < 0.38 && jawOpen < 0.22 && browUp < 0.35
      if (calmFrame || this.calibFrames < 4) {
        this.calibFrames++
        const k = 1 / this.calibFrames
        this.baseSmile += (smile - this.baseSmile) * k
        this.baseBrowDown += (browDown - this.baseBrowDown) * k
        this.baseBrowUp += (browUp - this.baseBrowUp) * k
        this.baseFrown += (frown - this.baseFrown) * k
        this.baseEyeWide += (eyeWide - this.baseEyeWide) * k
      }
      if (this.elapsedSec >= CALIBRATION_DURATION_SEC && this.calibFrames >= 4) {
        this.calibrated = true
      }
    }

    // 2. Baseline-adjusted blendshape scores
    const dSmile = Math.max(0, smile - this.baseSmile * 0.8) + cheek * 0.32
    const dBrowDown = Math.max(0, browDown - this.baseBrowDown * 0.85)
    const dBrowUp = Math.max(0, browUp - this.baseBrowUp * 0.85)
    const dFrown = Math.max(0, frown - this.baseFrown * 0.85)
    const dEyeWide = Math.max(0, eyeWide - this.baseEyeWide * 0.85)

    const joyScore = clamp01(dSmile * 1.45)
    const surpriseScore = isTalkingMouth
      ? 0
      : clamp01(dBrowUp * 0.75 + dEyeWide * 0.75 + Math.max(0, jawOpen - 0.14) * 0.8)
    const downScore = isTalkingMouth
      ? 0
      : clamp01(dFrown * 1.15 + Math.max(0, browInnerUp - this.baseBrowUp * 0.7) * 0.85)
    const focusedScore =
      dBrowDown >= 0.22 && joyScore < 0.32 && downScore < 0.35
        ? clamp01(dBrowDown * 1.3)
        : 0

    let frameState: FacialEmotionState = 'neutro'
    let frameScore = 0.25

    if (joyScore >= 0.42 && joyScore >= surpriseScore && joyScore >= downScore) {
      frameState = 'alegre'
      frameScore = joyScore
    } else if (surpriseScore >= 0.48 && surpriseScore >= downScore) {
      frameState = 'sorprendido'
      frameScore = surpriseScore
    } else if (downScore >= 0.46) {
      frameState = 'desanimado'
      frameScore = downScore
    } else if (focusedScore >= 0.38) {
      frameState = 'concentrado'
      frameScore = focusedScore
    }

    // 3. Sliding temporal window (2.6s)
    this.samples.push({ timeSec: this.elapsedSec, state: frameState, score: frameScore })
    const cutoff = this.elapsedSec - WINDOW_DURATION_SEC
    while (this.samples.length > 0 && this.samples[0].timeSec < cutoff) {
      this.samples.shift()
    }

    const total = this.samples.length
    const counts: Record<FacialEmotionState, number> = {
      alegre: 0,
      concentrado: 0,
      sorprendido: 0,
      desanimado: 0,
      neutro: 0,
    }
    const scoreSums: Record<FacialEmotionState, number> = {
      alegre: 0,
      concentrado: 0,
      sorprendido: 0,
      desanimado: 0,
      neutro: 0,
    }
    for (const s of this.samples) {
      counts[s.state]++
      scoreSums[s.state] += s.score
    }

    // Find dominant non-neutral candidate
    let bestState: FacialEmotionState = 'neutro'
    let bestRatio = 0
    for (const st of ['alegre', 'sorprendido', 'desanimado', 'concentrado'] as const) {
      const ratio = counts[st] / Math.max(1, total)
      if (ratio > bestRatio) {
        bestRatio = ratio
        bestState = st
      }
    }

    const windowSpan =
      this.samples.length >= 2
        ? this.samples[this.samples.length - 1].timeSec - this.samples[0].timeSec
        : 0

    // 4. Hysteresis transition rules
    if (this.activeState !== 'neutro') {
      const curRatio = counts[this.activeState] / Math.max(1, total)
      if (curRatio >= EXIT_RATIO) {
        const avgScore = scoreSums[this.activeState] / Math.max(1, counts[this.activeState])
        this.activeConfidence = clamp01(curRatio * 0.45 + avgScore * 0.55)
      } else if (
        bestState !== 'neutro' &&
        bestRatio >= ENTER_RATIO &&
        windowSpan >= MIN_SUSTAIN_SEC[bestState]
      ) {
        this.activeState = bestState
        this.activeSinceSec = this.elapsedSec - windowSpan * bestRatio
        const avgScore = scoreSums[bestState] / Math.max(1, counts[bestState])
        this.activeConfidence = clamp01(bestRatio * 0.45 + avgScore * 0.55)
      } else {
        this.activeState = 'neutro'
        this.activeSinceSec = this.elapsedSec
        this.activeConfidence = 0
      }
    } else if (
      bestState !== 'neutro' &&
      bestRatio >= ENTER_RATIO &&
      windowSpan >= MIN_SUSTAIN_SEC[bestState]
    ) {
      this.activeState = bestState
      this.activeSinceSec = this.elapsedSec - windowSpan * bestRatio
      const avgScore = scoreSums[bestState] / Math.max(1, counts[bestState])
      this.activeConfidence = clamp01(bestRatio * 0.45 + avgScore * 0.55)
    }

    return {
      state: this.activeState,
      confidence: Math.round(this.activeConfidence * 100) / 100,
      sustainedSec:
        this.activeState === 'neutro'
          ? 0
          : Math.round(Math.max(0, this.elapsedSec - this.activeSinceSec) * 10) / 10,
      calibrated: this.calibrated,
    }
  }
}
