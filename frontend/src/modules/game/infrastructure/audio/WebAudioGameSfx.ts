/**
 * Zero-asset procedural Web Audio synthesizer for crisp, non-intrusive arcade feedback.
 */
export class WebAudioGameSfx {
  private ctx: AudioContext | null = null
  private lastShootMs = 0

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null
    if (!this.ctx) {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!AudioCtor) return null
      this.ctx = new AudioCtor()
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {})
    }
    return this.ctx
  }

  playGameStart(): void {
    const ctx = this.ensureContext()
    if (!ctx) return
    const now = ctx.currentTime
    const notes = [330, 440, 587.3, 880]
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'triangle'
      osc.frequency.setValueAtTime(freq, now + idx * 0.065)
      gain.gain.setValueAtTime(0.001, now + idx * 0.065)
      gain.gain.exponentialRampToValueAtTime(0.065, now + idx * 0.065 + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.065 + 0.24)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + idx * 0.065)
      osc.stop(now + idx * 0.065 + 0.26)
    })
  }

  playShoot(): void {
    const nowMs = performance.now()
    if (nowMs - this.lastShootMs < 85) return
    this.lastShootMs = nowMs

    const ctx = this.ensureContext()
    if (!ctx) return
    const now = ctx.currentTime
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(920, now)
    osc.frequency.exponentialRampToValueAtTime(360, now + 0.055)
    gain.gain.setValueAtTime(0.018, now)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.06)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(now)
    osc.stop(now + 0.065)
  }

  playEnemyHit(): void {
    const ctx = this.ensureContext()
    if (!ctx) return
    const now = ctx.currentTime
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'square'
    osc.frequency.setValueAtTime(540, now)
    osc.frequency.exponentialRampToValueAtTime(240, now + 0.045)
    gain.gain.setValueAtTime(0.024, now)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.05)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(now)
    osc.stop(now + 0.055)
  }

  playEnemyDestroyed(heavy: boolean): void {
    const ctx = this.ensureContext()
    if (!ctx) return
    const now = ctx.currentTime

    // Low resonant punch
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sawtooth'
    osc.frequency.setValueAtTime(heavy ? 180 : 280, now)
    osc.frequency.exponentialRampToValueAtTime(42, now + (heavy ? 0.28 : 0.16))
    gain.gain.setValueAtTime(heavy ? 0.08 : 0.05, now)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + (heavy ? 0.3 : 0.18))
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(now)
    osc.stop(now + (heavy ? 0.32 : 0.2))

    // Sparkling high shimmer
    const ping = ctx.createOscillator()
    const pingGain = ctx.createGain()
    ping.type = 'sine'
    ping.frequency.setValueAtTime(heavy ? 1040 : 780, now)
    ping.frequency.exponentialRampToValueAtTime(1480, now + 0.11)
    pingGain.gain.setValueAtTime(0.025, now)
    pingGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12)
    ping.connect(pingGain)
    pingGain.connect(ctx.destination)
    ping.start(now)
    ping.stop(now + 0.13)
  }

  playPlayerHit(): void {
    const ctx = this.ensureContext()
    if (!ctx) return
    const now = ctx.currentTime
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sawtooth'
    osc.frequency.setValueAtTime(190, now)
    osc.frequency.linearRampToValueAtTime(68, now + 0.26)
    gain.gain.setValueAtTime(0.095, now)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(now)
    osc.stop(now + 0.3)
  }

  playWaveUp(): void {
    const ctx = this.ensureContext()
    if (!ctx) return
    const now = ctx.currentTime
    const chord = [523.25, 659.25, 783.99, 1046.5]
    chord.forEach((freq, idx) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'triangle'
      osc.frequency.setValueAtTime(freq, now + idx * 0.055)
      gain.gain.setValueAtTime(0.001, now + idx * 0.055)
      gain.gain.exponentialRampToValueAtTime(0.05, now + idx * 0.055 + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.055 + 0.28)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + idx * 0.055)
      osc.stop(now + idx * 0.055 + 0.3)
    })
  }

  playScoreReveal(isNewHighScore: boolean): void {
    const ctx = this.ensureContext()
    if (!ctx) return
    const now = ctx.currentTime
    const notes = isNewHighScore
      ? [440, 554.37, 659.25, 880, 1108.73]
      : [392, 493.88, 587.33, 783.99]
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, now + idx * 0.085)
      gain.gain.setValueAtTime(0.001, now + idx * 0.085)
      gain.gain.exponentialRampToValueAtTime(0.06, now + idx * 0.085 + 0.04)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.085 + 0.7)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + idx * 0.085)
      osc.stop(now + idx * 0.085 + 0.72)
    })
  }
}
