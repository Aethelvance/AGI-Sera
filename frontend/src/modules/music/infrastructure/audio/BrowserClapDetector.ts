import { DoubleClapStateMachine } from '../../domain/DoubleClapDetector'
import { readMusicAudioSample, triggerMusicClapPulse } from './musicAudioBridge'

export interface ClapDetectorCallbacks {
  onFirstClap?: () => void
  onDoubleClap: () => void
  onError?: (message: string) => void
}

/**
 * Local browser DSP double-clap listener active during Music Mode.
 * Explicitly sets echoCancellation=true (cancels browser music playback) while keeping
 * noiseSuppression=false & autoGainControl=false so sharp hand-clap transients are never suppressed.
 */
export class BrowserClapDetector {
  private stream: MediaStream | null = null
  private ctx: AudioContext | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private analyser: AnalyserNode | null = null
  private freqBins: Uint8Array<ArrayBuffer> | null = null
  private timerId: number | null = null
  private readonly sm = new DoubleClapStateMachine()
  private running = false

  async start(callbacks: ClapDetectorCallbacks): Promise<boolean> {
    this.stop()
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      callbacks.onError?.('Tu navegador no permite detectar aplausos por micrófono.')
      return false
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
        video: false,
      })

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      const ctx = new AudioCtx()
      if (ctx.state === 'suspended') {
        await ctx.resume()
      }

      const source = ctx.createMediaStreamSource(stream)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 512
      analyser.smoothingTimeConstant = 0.05

      // Connect through a silent gain to keep the graph active without speaker feedback
      const silentGain = ctx.createGain()
      silentGain.gain.value = 0
      source.connect(analyser)
      analyser.connect(silentGain)
      silentGain.connect(ctx.destination)

      const freqBins = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount))
      const binHz = ctx.sampleRate / analyser.fftSize
      const lowStart = Math.max(1, Math.floor(60 / binHz))
      const lowEnd = Math.max(lowStart + 1, Math.ceil(320 / binHz))
      const highStart = Math.max(lowEnd + 1, Math.floor(1000 / binHz))
      const highEnd = Math.min(freqBins.length, Math.ceil(4500 / binHz))

      this.stream = stream
      this.ctx = ctx
      this.source = source
      this.analyser = analyser
      this.freqBins = freqBins
      this.sm.reset()
      this.running = true

      this.timerId = window.setInterval(() => {
        if (!this.running || !this.analyser || !this.freqBins) return
        this.analyser.getByteFrequencyData(this.freqBins)

        const lowBand = this.avgBand(this.freqBins, lowStart, lowEnd)
        const highBand = this.avgBand(this.freqBins, highStart, highEnd)
        const musicRms = readMusicAudioSample().rms

        const ev = this.sm.step(performance.now(), highBand, lowBand, musicRms)
        if (ev === 'first_clap') {
          triggerMusicClapPulse(0.65)
          callbacks.onFirstClap?.()
        } else if (ev === 'double_clap') {
          triggerMusicClapPulse(1.0)
          callbacks.onDoubleClap()
        }
      }, 20)

      return true
    } catch {
      callbacks.onError?.('Activa el micrófono o toca el botón para despertar a Sera en Modo Música.')
      return false
    }
  }

  private avgBand(bins: Uint8Array, start: number, end: number): number {
    if (end <= start) return 0
    let sum = 0
    for (let i = start; i < end; i++) {
      sum += bins[i]
    }
    return sum / ((end - start) * 255)
  }

  stop(): void {
    this.running = false
    if (this.timerId !== null) {
      window.clearInterval(this.timerId)
      this.timerId = null
    }
    if (this.source) {
      this.source.disconnect()
      this.source = null
    }
    if (this.analyser) {
      this.analyser.disconnect()
      this.analyser = null
    }
    if (this.ctx) {
      void this.ctx.close()
      this.ctx = null
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop()
      }
      this.stream = null
    }
    this.freqBins = null
    this.sm.reset()
  }
}
