import type { MusicPlaybackMode, MusicTrack } from '../../domain/MusicTypes'
import { writeMusicAudioSample } from './musicAudioBridge'

interface Deck {
  audio: HTMLAudioElement
  source: MediaElementAudioSourceNode
  gain: GainNode
}

export interface MusicEngineCallbacks {
  onEnded: () => void
  onPlayStateChange: (playing: boolean) => void
  onMediaSessionAction?: (action: 'play' | 'pause' | 'nexttrack' | 'previoustrack') => void
}

const CROSSFADE_SEC = 2.1

/**
 * Dual-deck Web Audio music engine featuring:
 * - Smooth deck-to-deck crossfading
 * - Auto-ducking + Voice-Pocket EQ (-7.5 dB scoop at 1.4 kHz during speech, preserving warm bass)
 * - 3-band FFT analyser feeding the 3D Synaptic Swarm visualizer at 60 FPS
 * - PWA Media Session integration for native mobile lock-screen controls
 */
export class WebAudioMusicEngine {
  private ctx: AudioContext | null = null
  private decks: [Deck, Deck] | null = null
  private activeDeckIdx: 0 | 1 = 0
  private voicePocketEq: BiquadFilterNode | null = null
  private masterGain: GainNode | null = null
  private softLimiter: DynamicsCompressorNode | null = null
  private analyser: AnalyserNode | null = null
  private freqBins: Uint8Array<ArrayBuffer> | null = null
  private rafId: number | null = null

  private callbacks: MusicEngineCallbacks | null = null
  private mode: MusicPlaybackMode = 'ambient'
  private userVolume = 0.42
  private partyVolume = 1.0
  private ducked = false
  private micOpen = false
  private headphonesMode = false
  private isPlaying = false
  private currentTrack: MusicTrack | null = null

  bindCallbacks(callbacks: MusicEngineCallbacks): void {
    this.callbacks = callbacks
    this.bindMediaSessionHandlers()
  }

  private ensureGraph(): boolean {
    if (typeof window === 'undefined') return false
    if (this.ctx && this.decks) return true

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return false

    const ctx = new AudioCtx()
    const voicePocketEq = ctx.createBiquadFilter()
    voicePocketEq.type = 'peaking'
    voicePocketEq.frequency.value = 1400
    voicePocketEq.Q.value = 0.9
    voicePocketEq.gain.value = 0

    const masterGain = ctx.createGain()
    masterGain.gain.value = this.computeTargetGain()

    // Transparent Soft Limiter prevents digital clipping when Party Mode boosts volume up to 200% (+6 dB)
    const softLimiter = ctx.createDynamicsCompressor()
    softLimiter.threshold.value = -2
    softLimiter.knee.value = 6
    softLimiter.ratio.value = 12
    softLimiter.attack.value = 0.003
    softLimiter.release.value = 0.12

    const analyser = ctx.createAnalyser()
    analyser.fftSize = 256
    analyser.smoothingTimeConstant = 0.78

    voicePocketEq.connect(masterGain)
    masterGain.connect(softLimiter)
    softLimiter.connect(analyser)
    analyser.connect(ctx.destination)

    const createDeck = (idx: 0 | 1): Deck => {
      const audio = new Audio()
      audio.crossOrigin = 'anonymous'
      audio.preload = 'auto'
      audio.addEventListener('ended', () => {
        if (this.activeDeckIdx === idx) {
          this.isPlaying = false
          this.callbacks?.onPlayStateChange(false)
          this.callbacks?.onEnded()
        }
      })
      const source = ctx.createMediaElementSource(audio)
      const gain = ctx.createGain()
      gain.gain.value = 0
      source.connect(gain)
      gain.connect(voicePocketEq)
      return { audio, source, gain }
    }

    this.ctx = ctx
    this.voicePocketEq = voicePocketEq
    this.masterGain = masterGain
    this.softLimiter = softLimiter
    this.analyser = analyser
    this.freqBins = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount))
    this.decks = [createDeck(0), createDeck(1)]
    this.startAnalyserLoop()
    return true
  }

  private startAnalyserLoop(): void {
    if (this.rafId !== null) return
    const tick = () => {
      if (this.analyser && this.freqBins && this.isPlaying) {
        this.analyser.getByteFrequencyData(this.freqBins)
        const len = this.freqBins.length
        // Bin width at 48kHz / 256 FFT ≈ 187.5 Hz
        const bass = this.avgBand(this.freqBins, 0, Math.min(3, len))
        const mid = this.avgBand(this.freqBins, Math.min(3, len), Math.min(14, len))
        const treble = this.avgBand(this.freqBins, Math.min(14, len), Math.min(48, len))
        const rms = bass * 0.45 + mid * 0.38 + treble * 0.17
        writeMusicAudioSample(bass, mid, treble, rms, true, this.mode === 'music_mode')
      } else {
        writeMusicAudioSample(0, 0, 0, 0, false, this.mode === 'music_mode')
      }
      this.rafId = window.requestAnimationFrame(tick)
    }
    this.rafId = window.requestAnimationFrame(tick)
  }

  private avgBand(bins: Uint8Array, start: number, end: number): number {
    if (end <= start) return 0
    let sum = 0
    for (let i = start; i < end; i++) {
      sum += bins[i]
    }
    return sum / ((end - start) * 255)
  }

  private computeTargetGain(): number {
    if (this.mode === 'music_mode') {
      const baseParty = Math.max(0.1, Math.min(2.0, this.partyVolume))
      return this.ducked ? Math.max(0.14, baseParty * 0.25) : baseParty
    }
    const ambientCap = this.micOpen && !this.headphonesMode ? 0.34 : 0.85
    const effective = Math.min(this.userVolume, ambientCap)
    return this.ducked ? Math.max(0.06, effective * 0.27) : effective
  }

  /** Returns live deck playback timestamp in milliseconds for 60 FPS syllable karaoke sync. */
  getPlaybackTimeMs(): number {
    if (!this.decks) return 0
    const audio = this.decks[this.activeDeckIdx].audio
    if (!audio || Number.isNaN(audio.currentTime)) return 0
    return Math.round(audio.currentTime * 1000)
  }

  private applyAcousticMix(fast = false): void {
    if (!this.ctx || !this.masterGain || !this.voicePocketEq) return
    const now = this.ctx.currentTime
    const targetGain = this.computeTargetGain()
    const targetEqDb = this.ducked ? -7.5 : 0
    const rampSec = fast ? 0.16 : this.ducked ? 0.18 : 0.85

    this.masterGain.gain.cancelScheduledValues(now)
    this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now)
    this.masterGain.gain.linearRampToValueAtTime(targetGain, now + rampSec)

    this.voicePocketEq.gain.cancelScheduledValues(now)
    this.voicePocketEq.gain.setValueAtTime(this.voicePocketEq.gain.value, now)
    this.voicePocketEq.gain.linearRampToValueAtTime(targetEqDb, now + rampSec)
  }

  setAcousticState(opts: {
    mode?: MusicPlaybackMode
    userVolume?: number
    partyVolume?: number
    ducked?: boolean
    micOpen?: boolean
    headphonesMode?: boolean
  }): void {
    if (opts.mode !== undefined) this.mode = opts.mode
    if (opts.userVolume !== undefined) {
      this.userVolume = Math.max(0.05, Math.min(1.0, opts.userVolume))
    }
    if (opts.partyVolume !== undefined) {
      this.partyVolume = Math.max(0.1, Math.min(2.0, opts.partyVolume))
    }
    if (opts.ducked !== undefined) this.ducked = opts.ducked
    if (opts.micOpen !== undefined) this.micOpen = opts.micOpen
    if (opts.headphonesMode !== undefined) this.headphonesMode = opts.headphonesMode
    this.applyAcousticMix(
      opts.userVolume !== undefined || opts.partyVolume !== undefined || opts.mode !== undefined,
    )
  }

  async playTrack(track: MusicTrack, url: string, crossfade = true): Promise<boolean> {
    if (!this.ensureGraph() || !this.ctx || !this.decks) return false
    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume()
      } catch {
        return false
      }
    }

    const prevDeck = this.decks[this.activeDeckIdx]
    const nextIdx: 0 | 1 = this.activeDeckIdx === 0 ? 1 : 0
    const nextDeck = this.decks[nextIdx]

    const now = this.ctx.currentTime
    const fadeSec = crossfade && this.isPlaying ? CROSSFADE_SEC : 1.1

    nextDeck.audio.src = url
    nextDeck.audio.currentTime = 0
    nextDeck.gain.gain.cancelScheduledValues(now)
    nextDeck.gain.gain.setValueAtTime(0.0001, now)

    try {
      await nextDeck.audio.play()
    } catch {
      return false
    }

    // Smooth crossfade out old deck & fade in new deck
    nextDeck.gain.gain.linearRampToValueAtTime(1.0, now + fadeSec)
    if (!prevDeck.audio.paused) {
      prevDeck.gain.gain.cancelScheduledValues(now)
      prevDeck.gain.gain.setValueAtTime(prevDeck.gain.gain.value, now)
      prevDeck.gain.gain.linearRampToValueAtTime(0.0001, now + fadeSec)
      const oldAudio = prevDeck.audio
      window.setTimeout(() => {
        if (this.decks && this.decks[this.activeDeckIdx].audio !== oldAudio) {
          oldAudio.pause()
        }
      }, Math.round(fadeSec * 1000) + 120)
    }

    this.activeDeckIdx = nextIdx
    this.currentTrack = track
    this.isPlaying = true
    this.applyAcousticMix(true)
    this.updateMediaSessionMetadata(track, 'playing')
    this.callbacks?.onPlayStateChange(true)
    return true
  }

  async resume(): Promise<boolean> {
    if (!this.ensureGraph() || !this.ctx || !this.decks) return false
    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume()
      } catch {
        return false
      }
    }
    const deck = this.decks[this.activeDeckIdx]
    if (!deck.audio.src) return false

    const now = this.ctx.currentTime
    deck.gain.gain.cancelScheduledValues(now)
    deck.gain.gain.setValueAtTime(0.0001, now)
    try {
      await deck.audio.play()
    } catch {
      return false
    }
    deck.gain.gain.linearRampToValueAtTime(1.0, now + 0.65)
    this.isPlaying = true
    this.applyAcousticMix(true)
    this.updateMediaSessionMetadata(this.currentTrack, 'playing')
    this.callbacks?.onPlayStateChange(true)
    return true
  }

  pause(fadeMs = 320): void {
    if (!this.ctx || !this.decks) return
    const deck = this.decks[this.activeDeckIdx]
    const now = this.ctx.currentTime
    const fadeSec = Math.max(0.05, fadeMs / 1000)
    deck.gain.gain.cancelScheduledValues(now)
    deck.gain.gain.setValueAtTime(deck.gain.gain.value, now)
    deck.gain.gain.linearRampToValueAtTime(0.0001, now + fadeSec)

    const targetAudio = deck.audio
    this.isPlaying = false
    this.updateMediaSessionMetadata(this.currentTrack, 'paused')
    this.callbacks?.onPlayStateChange(false)
    window.setTimeout(() => {
      if (!this.isPlaying) {
        targetAudio.pause()
      }
    }, fadeMs + 40)
  }

  stop(): void {
    this.pause(240)
    if (this.decks) {
      const a0 = this.decks[0].audio
      const a1 = this.decks[1].audio
      window.setTimeout(() => {
        if (!this.isPlaying) {
          a0.currentTime = 0
          a1.currentTime = 0
        }
      }, 300)
    }
  }

  /** Crystalline ascending 2-tone glass chime when 2 claps wake Sera out of Music Mode. */
  playWakeChime(): void {
    if (!this.ensureGraph() || !this.ctx) return
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume()
    }
    const now = this.ctx.currentTime
    const freqs = [880, 1318.51] // A5 -> E6
    freqs.forEach((freq, idx) => {
      if (!this.ctx) return
      const osc = this.ctx.createOscillator()
      const gain = this.ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, now + idx * 0.085)

      gain.gain.setValueAtTime(0.0001, now + idx * 0.085)
      gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.085 + 0.018)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.085 + 0.24)

      osc.connect(gain)
      gain.connect(this.ctx.destination)
      osc.start(now + idx * 0.085)
      osc.stop(now + idx * 0.085 + 0.26)
    })
  }

  /** Crisp soft mic-open ping when Sera finishes asking in DJ Booth and starts listening directly. */
  playBoothReadyChime(): void {
    if (!this.ensureGraph() || !this.ctx) return
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume()
    }
    const now = this.ctx.currentTime
    const freqs = [739.99, 1108.73] // F#5 -> C#6
    freqs.forEach((freq, idx) => {
      if (!this.ctx) return
      const osc = this.ctx.createOscillator()
      const gain = this.ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, now + idx * 0.065)

      gain.gain.setValueAtTime(0.0001, now + idx * 0.065)
      gain.gain.exponentialRampToValueAtTime(0.11, now + idx * 0.065 + 0.015)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.065 + 0.16)

      osc.connect(gain)
      gain.connect(this.ctx.destination)
      osc.start(now + idx * 0.065)
      osc.stop(now + idx * 0.065 + 0.18)
    })
  }

  private bindMediaSessionHandlers(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return
    const ms = navigator.mediaSession
    try {
      ms.setActionHandler('play', () => this.callbacks?.onMediaSessionAction?.('play'))
      ms.setActionHandler('pause', () => this.callbacks?.onMediaSessionAction?.('pause'))
      ms.setActionHandler('nexttrack', () => this.callbacks?.onMediaSessionAction?.('nexttrack'))
      ms.setActionHandler('previoustrack', () => this.callbacks?.onMediaSessionAction?.('previoustrack'))
    } catch {
      // Some browsers restrict unsupported Media Session actions
    }
  }

  private updateMediaSessionMetadata(
    track: MusicTrack | null,
    playbackState: 'playing' | 'paused' | 'none',
  ): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return
    try {
      navigator.mediaSession.playbackState = playbackState
      if (track && typeof MediaMetadata !== 'undefined') {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: track.title,
          artist: track.artist || 'AGI-Sera',
          album: this.mode === 'music_mode' ? 'AGI-Sera · Modo Música' : 'AGI-Sera · Ambiente',
          artwork: [
            { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          ],
        })
      }
    } catch {
      // Ignore unsupported MediaSession environments
    }
  }

  dispose(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    if (this.decks) {
      this.decks[0].audio.pause()
      this.decks[1].audio.pause()
      this.decks = null
    }
    if (this.softLimiter) {
      this.softLimiter.disconnect()
      this.softLimiter = null
    }
    if (this.ctx) {
      void this.ctx.close()
      this.ctx = null
    }
    writeMusicAudioSample(0, 0, 0, 0, false, false)
  }
}
