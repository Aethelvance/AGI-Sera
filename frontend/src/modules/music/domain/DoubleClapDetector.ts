export type ClapEvent = 'none' | 'first_clap' | 'double_clap'

export interface DoubleClapConfig {
  /** Minimum ms between clap 1 and clap 2 (rejects room echo of a single clap). */
  minIntervalMs: number
  /** Maximum ms between clap 1 and clap 2. */
  maxIntervalMs: number
  /** Short quiet confirmation tail after clap 2 to reject continuous 3+ drum beats or concert applause. */
  confirmHoldMs: number
  /** Minimum high-mid energy (1.0–4.5 kHz) above absolute floor. */
  minHighEnergy: number
  /** Required multiple over EMA noise floor. */
  onsetRatio: number
  /** Required high-mid / low-band ratio (rejects bass drums and desk thumps). */
  minSpectralRatio: number
  /** Sidechain threshold boost proportional to currently playing music RMS. */
  musicSidechainWeight: number
  /** Cooldown after a periodic beat burst or successful trigger. */
  cooldownMs: number
}

export const DEFAULT_CLAP_CONFIG: DoubleClapConfig = {
  minIntervalMs: 145,
  maxIntervalMs: 650,
  confirmHoldMs: 170,
  minHighEnergy: 0.16,
  onsetRatio: 2.65,
  minSpectralRatio: 1.35,
  musicSidechainWeight: 0.22,
  cooldownMs: 750,
}

/**
 * Pure domain DSP state machine detecting an intentional double clap ("👏 👏")
 * while rejecting single-clap room echoes, bass/snare beats, and sustained voices.
 */
export class DoubleClapStateMachine {
  private readonly cfg: DoubleClapConfig
  private emaFloor = 0.04
  private prevHigh = 0
  private lastImpulseAt = -10_000
  private firstClapAt: number | null = null
  private pendingConfirmAt: number | null = null
  private cooldownUntil = 0

  constructor(config: Partial<DoubleClapConfig> = {}) {
    this.cfg = { ...DEFAULT_CLAP_CONFIG, ...config }
  }

  reset(): void {
    this.emaFloor = 0.04
    this.prevHigh = 0
    this.lastImpulseAt = -10_000
    this.firstClapAt = null
    this.pendingConfirmAt = null
    this.cooldownUntil = 0
  }

  step(nowMs: number, highBandEnergy: number, lowBandEnergy: number, musicRms: number): ClapEvent {
    const high = Math.max(0, highBandEnergy)
    const low = Math.max(0, lowBandEnergy)
    const music = Math.max(0, Math.min(1, musicRms))

    // Confirm a pending double clap once the brief anti-beat hold passes without a 3rd hit
    if (this.pendingConfirmAt !== null && nowMs >= this.pendingConfirmAt) {
      this.pendingConfirmAt = null
      this.firstClapAt = null
      this.cooldownUntil = nowMs + this.cfg.cooldownMs
      this.prevHigh = high
      return 'double_clap'
    }

    // Expire lone first clap if second clap doesn't arrive in window
    if (this.firstClapAt !== null && nowMs - this.firstClapAt > this.cfg.maxIntervalMs) {
      this.firstClapAt = null
    }

    const dynamicThreshold = Math.max(
      this.cfg.minHighEnergy + music * this.cfg.musicSidechainWeight,
      this.emaFloor * this.cfg.onsetRatio + music * this.cfg.musicSidechainWeight * 0.5,
    )

    const sharpRise = high > this.prevHigh * 1.45 || high - this.prevHigh > 0.1
    const spectralRatio = high / (low + 0.025)
    const isClapTransient =
      nowMs >= this.cooldownUntil &&
      high >= dynamicThreshold &&
      sharpRise &&
      spectralRatio >= this.cfg.minSpectralRatio

    // Update rolling floor slowly so a sharp clap doesn't poison its own baseline
    const alpha = high > this.emaFloor * 2 ? 0.015 : 0.09
    this.emaFloor = this.emaFloor + (high - this.emaFloor) * alpha
    this.prevHigh = high

    if (!isClapTransient) {
      return 'none'
    }

    const sinceLast = nowMs - this.lastImpulseAt
    if (sinceLast < this.cfg.minIntervalMs) {
      // Same clap decay or room echo
      return 'none'
    }
    this.lastImpulseAt = nowMs

    // A 3rd impulse during the confirm hold indicates a periodic drum beat or applause burst -> reject!
    if (this.pendingConfirmAt !== null) {
      this.pendingConfirmAt = null
      this.firstClapAt = null
      this.cooldownUntil = nowMs + 480
      return 'none'
    }

    if (this.firstClapAt === null) {
      this.firstClapAt = nowMs
      return 'first_clap'
    }

    const pairDelta = nowMs - this.firstClapAt
    if (pairDelta >= this.cfg.minIntervalMs && pairDelta <= this.cfg.maxIntervalMs) {
      this.pendingConfirmAt = nowMs + this.cfg.confirmHoldMs
      return 'none'
    }

    this.firstClapAt = nowMs
    return 'first_clap'
  }
}
