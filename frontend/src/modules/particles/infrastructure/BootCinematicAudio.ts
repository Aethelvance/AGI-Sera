import {
  BOOT_ACT1_END,
  BOOT_ACT2_END,
  BOOT_PINCH_END,
  BOOT_TOTAL_DURATION,
} from './BootCinematicEngine'

/**
 * Procedural Web Audio score synchronized to the 5.55s "AGI SERA" boot cinematic:
 *  - 0.00–1.85s: Deep cosmic sub-bass swell + stereo airy harmonic shimmer
 *  - 1.85–2.06s: Singularity tension sweep
 *  - 2.06s:      Organic heartbeat (lub-dub) + crystalline chime as the 3D iris opens
 *  - 3.12s:      Clean sci-fi sub-drop impact + luminous wide A-add9 chord for "AGI SERA"
 *  - 4.65–5.55s: Silky exponential fade-out leaving dead silence for Sera's real voice
 *
 * Uses zero external assets and disposes its AudioContext cleanly after completion.
 */
export class BootCinematicAudio {
  private ctx: AudioContext | null = null
  private masterGain: GainNode | null = null
  private disposeTimer: number | null = null
  private stopped = false

  start(): void {
    this.stop()
    if (typeof window === 'undefined') return
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return

    this.stopped = false
    try {
      const ctx = new AudioCtx()
      this.ctx = ctx

      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {
          // Autoplay blocked on direct F5 reload without prior user gesture -> stay silently visual
        })
      }

      const master = ctx.createGain()
      master.gain.setValueAtTime(0.0001, ctx.currentTime)
      master.gain.exponentialRampToValueAtTime(0.42, ctx.currentTime + 0.35)
      master.gain.setValueAtTime(0.42, ctx.currentTime + 4.55)
      master.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + BOOT_TOTAL_DURATION)
      master.connect(ctx.destination)
      this.masterGain = master

      const t0 = ctx.currentTime
      this.scheduleSpiralSwell(ctx, master, t0)
      this.scheduleIrisAwakening(ctx, master, t0)
      this.scheduleTitleReveal(ctx, master, t0)

      this.disposeTimer = window.setTimeout(() => {
        this.disposeTimer = null
        this.stop()
      }, Math.round((BOOT_TOTAL_DURATION + 0.25) * 1000))
    } catch {
      this.stop()
    }
  }

  private scheduleSpiralSwell(ctx: AudioContext, dest: AudioNode, t0: number): void {
    // Sub-bass drone gliding up slightly as twin spirals accelerate
    const sub = ctx.createOscillator()
    const subGain = ctx.createGain()
    sub.type = 'sine'
    sub.frequency.setValueAtTime(48, t0)
    sub.frequency.exponentialRampToValueAtTime(73.42, t0 + BOOT_ACT1_END) // -> D2
    sub.frequency.exponentialRampToValueAtTime(110, t0 + BOOT_PINCH_END) // magnetic pinch rise

    subGain.gain.setValueAtTime(0.0001, t0)
    subGain.gain.exponentialRampToValueAtTime(0.28, t0 + 1.35)
    subGain.gain.exponentialRampToValueAtTime(0.36, t0 + BOOT_PINCH_END - 0.04)
    subGain.gain.exponentialRampToValueAtTime(0.0001, t0 + BOOT_PINCH_END + 0.05)

    sub.connect(subGain)
    subGain.connect(dest)
    sub.start(t0)
    sub.stop(t0 + BOOT_PINCH_END + 0.08)

    // Ethereal shimmer pair (detuned triangles through sweeping lowpass)
    const filter = ctx.createBiquadFilter()
    filter.type = 'lowpass'
    filter.Q.value = 3.2
    filter.frequency.setValueAtTime(240, t0)
    filter.frequency.exponentialRampToValueAtTime(1450, t0 + BOOT_PINCH_END)

    const padGain = ctx.createGain()
    padGain.gain.setValueAtTime(0.0001, t0)
    padGain.gain.exponentialRampToValueAtTime(0.085, t0 + 1.4)
    padGain.gain.exponentialRampToValueAtTime(0.0001, t0 + BOOT_PINCH_END + 0.08)

    filter.connect(padGain)
    padGain.connect(dest)

    for (const freq of [220, 329.63, 440.9]) {
      const osc = ctx.createOscillator()
      osc.type = 'triangle'
      osc.frequency.setValueAtTime(freq, t0)
      osc.connect(filter)
      osc.start(t0)
      osc.stop(t0 + BOOT_PINCH_END + 0.1)
    }
  }

  private scheduleIrisAwakening(ctx: AudioContext, dest: AudioNode, t0: number): void {
    // Organic double heartbeat ("lub-dub") as the 3D iris opens
    const beats: Array<{ at: number; startHz: number; endHz: number; peak: number }> = [
      { at: BOOT_PINCH_END + 0.02, startHz: 86, endHz: 34, peak: 0.48 },
      { at: BOOT_PINCH_END + 0.34, startHz: 72, endHz: 32, peak: 0.3 },
    ]
    for (const beat of beats) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(beat.startHz, t0 + beat.at)
      osc.frequency.exponentialRampToValueAtTime(beat.endHz, t0 + beat.at + 0.26)
      gain.gain.setValueAtTime(0.0001, t0 + beat.at)
      gain.gain.exponentialRampToValueAtTime(beat.peak, t0 + beat.at + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + beat.at + 0.32)
      osc.connect(gain)
      gain.connect(dest)
      osc.start(t0 + beat.at)
      osc.stop(t0 + beat.at + 0.35)
    }

    // Crystalline high chime as eye catchlight ignites
    const chimeAt = BOOT_PINCH_END + 0.06
    for (const [freq, peak] of [
      [880, 0.09],
      [1318.51, 0.065],
    ] as const) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, t0 + chimeAt)
      gain.gain.setValueAtTime(0.0001, t0 + chimeAt)
      gain.gain.exponentialRampToValueAtTime(peak, t0 + chimeAt + 0.03)
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + chimeAt + 1.05)
      osc.connect(gain)
      gain.connect(dest)
      osc.start(t0 + chimeAt)
      osc.stop(t0 + chimeAt + 1.1)
    }
  }

  private scheduleTitleReveal(ctx: AudioContext, dest: AudioNode, t0: number): void {
    const hitAt = BOOT_ACT2_END

    // Clean AAA sci-fi sub-drop impact
    const drop = ctx.createOscillator()
    const dropGain = ctx.createGain()
    drop.type = 'sine'
    drop.frequency.setValueAtTime(118, t0 + hitAt)
    drop.frequency.exponentialRampToValueAtTime(34, t0 + hitAt + 0.65)
    dropGain.gain.setValueAtTime(0.0001, t0 + hitAt)
    dropGain.gain.exponentialRampToValueAtTime(0.55, t0 + hitAt + 0.018)
    dropGain.gain.exponentialRampToValueAtTime(0.0001, t0 + hitAt + 1.15)
    drop.connect(dropGain)
    dropGain.connect(dest)
    drop.start(t0 + hitAt)
    drop.stop(t0 + hitAt + 1.2)

    // Wide luminous A-add9 cinematic chord holding "AGI SERA"
    const chordFilter = ctx.createBiquadFilter()
    chordFilter.type = 'lowpass'
    chordFilter.frequency.setValueAtTime(2600, t0 + hitAt)
    chordFilter.frequency.exponentialRampToValueAtTime(620, t0 + BOOT_TOTAL_DURATION)

    const chordGain = ctx.createGain()
    chordGain.gain.setValueAtTime(0.0001, t0 + hitAt)
    chordGain.gain.exponentialRampToValueAtTime(0.11, t0 + hitAt + 0.14)
    chordGain.gain.exponentialRampToValueAtTime(0.0001, t0 + BOOT_TOTAL_DURATION - 0.1)

    chordFilter.connect(chordGain)
    chordGain.connect(dest)

    // A2, E3, B3, C#4, E4 (luminous, spacious sci-fi signature)
    for (const freq of [110, 164.81, 246.94, 277.18, 329.63]) {
      const osc = ctx.createOscillator()
      osc.type = 'triangle'
      osc.frequency.setValueAtTime(freq, t0 + hitAt)
      osc.connect(chordFilter)
      osc.start(t0 + hitAt)
      osc.stop(t0 + BOOT_TOTAL_DURATION)
    }

    // Subtle anamorphic light-sweep whoosh at t = 3.55s
    const sweepAt = hitAt + 0.42
    const sweepOsc = ctx.createOscillator()
    const sweepGain = ctx.createGain()
    sweepOsc.type = 'sine'
    sweepOsc.frequency.setValueAtTime(523.25, t0 + sweepAt)
    sweepOsc.frequency.exponentialRampToValueAtTime(1046.5, t0 + sweepAt + 0.65)
    sweepGain.gain.setValueAtTime(0.0001, t0 + sweepAt)
    sweepGain.gain.exponentialRampToValueAtTime(0.055, t0 + sweepAt + 0.28)
    sweepGain.gain.exponentialRampToValueAtTime(0.0001, t0 + sweepAt + 0.85)
    sweepOsc.connect(sweepGain)
    sweepGain.connect(dest)
    sweepOsc.start(t0 + sweepAt)
    sweepOsc.stop(t0 + sweepAt + 0.9)
  }

  stop(): void {
    if (this.stopped && !this.ctx) return
    this.stopped = true
    if (this.disposeTimer !== null) {
      window.clearTimeout(this.disposeTimer)
      this.disposeTimer = null
    }
    const ctx = this.ctx
    const gain = this.masterGain
    this.ctx = null
    this.masterGain = null

    if (ctx && gain) {
      try {
        const now = ctx.currentTime
        gain.gain.cancelScheduledValues(now)
        gain.gain.setTargetAtTime(0.0001, now, 0.04)
      } catch {
        // Ignore if context already closed
      }
      window.setTimeout(() => {
        void ctx.close().catch(() => {})
      }, 140)
    } else if (ctx) {
      void ctx.close().catch(() => {})
    }
  }
}
