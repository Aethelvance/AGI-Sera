import { IDLE_AUDIO_STREAM_SNAPSHOT } from '../../domain/AudioStreamPort'
import type {
  AudioStreamListener,
  AudioStreamPort,
  AudioStreamSnapshot,
  EnqueueAudioOptions,
} from '../../domain/AudioStreamPort'
import { analyzeVoiceFrame, SILENT_VOICE_SIGNAL } from '../../domain/VoiceSignal'
import type { VoiceSignal } from '../../domain/VoiceSignal'

const FFT_SIZE = 512
const INITIAL_JITTER_BUFFER_SEC = 0.08
const MICRO_FADE_SEC = 0.003

/**
 * Fast synchronous parser for standard 16-bit PCM WAV buffers.
 * Avoids decodeAudioData async latency and codec padding between streaming micro-chunks.
 */
function tryDecodePcm16Wav(
  context: AudioContext,
  wavBytes: ArrayBuffer,
  fadeIn: boolean,
  fadeOut: boolean,
): AudioBuffer | null {
  if (wavBytes.byteLength < 44) return null
  const view = new DataView(wavBytes)

  // Verify "RIFF" and "WAVE"
  if (view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57415645) {
    return null
  }

  let offset = 12
  let audioFormat = 0
  let numChannels = 0
  let sampleRate = 0
  let bitsPerSample = 0
  let dataOffset = -1
  let dataSize = 0

  while (offset + 8 <= wavBytes.byteLength) {
    const chunkId = view.getUint32(offset, false)
    const chunkSize = view.getUint32(offset + 4, true)
    const payloadStart = offset + 8

    if (chunkId === 0x666d7420 && payloadStart + 16 <= wavBytes.byteLength) {
      // "fmt "
      audioFormat = view.getUint16(payloadStart, true)
      numChannels = view.getUint16(payloadStart + 2, true)
      sampleRate = view.getUint32(payloadStart + 4, true)
      bitsPerSample = view.getUint16(payloadStart + 14, true)
    } else if (chunkId === 0x64617461) {
      // "data"
      dataOffset = payloadStart
      dataSize = Math.min(chunkSize, wavBytes.byteLength - payloadStart)
      break
    }

    offset = payloadStart + chunkSize + (chunkSize % 2)
  }

  if (audioFormat !== 1 || bitsPerSample !== 16 || numChannels < 1 || sampleRate <= 0 || dataOffset < 0) {
    return null
  }

  const totalFrames = Math.floor(dataSize / (numChannels * 2))
  if (totalFrames <= 0) return null

  const buffer = context.createBuffer(numChannels, totalFrames, sampleRate)
  const fadeFrames = Math.min(Math.floor(sampleRate * MICRO_FADE_SEC), Math.floor(totalFrames / 2))

  for (let ch = 0; ch < numChannels; ch++) {
    const channelData = buffer.getChannelData(ch)
    for (let i = 0; i < totalFrames; i++) {
      const sampleOffset = dataOffset + (i * numChannels + ch) * 2
      let sample = view.getInt16(sampleOffset, true) / 32768

      if (fadeIn && i < fadeFrames) {
        sample *= i / fadeFrames
      }
      if (fadeOut && i >= totalFrames - fadeFrames) {
        sample *= (totalFrames - 1 - i) / fadeFrames
      }
      channelData[i] = sample
    }
  }

  return buffer
}

export class WebAudioStreamQueueAdapter implements AudioStreamPort {
  private audioContext: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private frequencyBuffer: Uint8Array<ArrayBuffer> | null = null
  private timeDomainBuffer: Uint8Array<ArrayBuffer> | null = null
  private readonly listeners = new Set<AudioStreamListener>()

  private activeSources = new Set<AudioBufferSourceNode>()
  private activeTimers: number[] = []
  private nextStartTime = 0
  private generation = 0
  private decodeChain: Promise<void> = Promise.resolve()
  private snapshot: AudioStreamSnapshot = IDLE_AUDIO_STREAM_SNAPSHOT

  async prepare(): Promise<void> {
    await this.ensureAudioGraph()
  }

  enqueueWav(wavBytes: ArrayBuffer, options: EnqueueAudioOptions): void {
    const runId = this.generation

    // Strictly serialize scheduling order so every micro-chunk splices cleanly.
    // Always recover errors via .catch() so a single corrupt chunk or suspended AudioContext
    // can NEVER leave decodeChain permanently rejected and mute Sera until page reload.
    this.decodeChain = this.decodeChain
      .then(async () => {
        if (runId !== this.generation) return

        const { context, analyser } = await this.ensureAudioGraph()
        if (runId !== this.generation) return

        const decoded =
          tryDecodePcm16Wav(
            context,
            wavBytes,
            options.isSentenceStart,
            options.isSentenceEnd,
          ) ?? (await context.decodeAudioData(wavBytes.slice(0)))

        if (runId !== this.generation) return

        const now = context.currentTime
        const hasQueuedAhead = this.nextStartTime > now + 0.005
        // Zero gap inside a sentence; natural breath pause only between distinct sentences
        const gapSeconds =
          hasQueuedAhead && options.isSentenceStart
            ? Math.max(0, options.sentenceGapMs) / 1000
            : 0

        const startAt = hasQueuedAhead
          ? this.nextStartTime + gapSeconds
          : now + INITIAL_JITTER_BUFFER_SEC

        const source = context.createBufferSource()
        source.buffer = decoded
        source.connect(analyser)
        this.activeSources.add(source)

        if (options.isSentenceStart || this.snapshot.status !== 'playing') {
          const delayMs = Math.max(0, Math.round((startAt - now) * 1000))
          if (delayMs <= 30) {
            this.updateSnapshot({
              status: 'playing',
              currentSentence: options.sentenceText,
              activeIndex: options.index,
            })
          } else {
            const timerId = window.setTimeout(() => {
              const idx = this.activeTimers.indexOf(timerId)
              if (idx >= 0) this.activeTimers.splice(idx, 1)
              if (runId !== this.generation) return
              this.updateSnapshot({
                status: 'playing',
                currentSentence: options.sentenceText,
                activeIndex: options.index,
              })
            }, delayMs)
            this.activeTimers.push(timerId)
          }
        }

        source.onended = () => {
          this.activeSources.delete(source)
          source.disconnect()
          if (runId !== this.generation) return
          if (this.activeSources.size === 0) {
            this.nextStartTime = 0
            this.updateSnapshot(IDLE_AUDIO_STREAM_SNAPSHOT)
          }
        }

        source.start(startAt)
        this.nextStartTime = startAt + decoded.duration
      })
      .catch((err) => {
        console.warn('[sera-audio] recovered from audio chunk error:', err)
      })
  }

  stop(): void {
    this.generation++
    this.nextStartTime = 0

    for (const timerId of this.activeTimers) {
      window.clearTimeout(timerId)
    }
    this.activeTimers = []

    for (const source of this.activeSources) {
      source.onended = null
      try {
        source.stop()
      } catch {
        // Ignore already-stopped nodes
      }
      source.disconnect()
    }
    this.activeSources.clear()
    this.updateSnapshot(IDLE_AUDIO_STREAM_SNAPSHOT)
  }

  sample(): VoiceSignal {
    if (
      this.snapshot.status !== 'playing' ||
      !this.analyser ||
      !this.audioContext ||
      !this.frequencyBuffer ||
      !this.timeDomainBuffer
    ) {
      return SILENT_VOICE_SIGNAL
    }

    this.analyser.getByteFrequencyData(this.frequencyBuffer)
    this.analyser.getByteTimeDomainData(this.timeDomainBuffer)

    return analyzeVoiceFrame(
      this.frequencyBuffer,
      this.timeDomainBuffer,
      this.audioContext.sampleRate,
      this.analyser.fftSize,
    )
  }

  getSnapshot(): AudioStreamSnapshot {
    return this.snapshot
  }

  subscribe(listener: AudioStreamListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private async ensureAudioGraph(): Promise<{
    context: AudioContext
    analyser: AnalyserNode
  }> {
    if (!this.audioContext || this.audioContext.state === 'closed') {
      const context = new AudioContext()
      const analyser = context.createAnalyser()
      analyser.fftSize = FFT_SIZE
      analyser.smoothingTimeConstant = 0.58
      analyser.minDecibels = -85
      analyser.maxDecibels = -16
      analyser.connect(context.destination)

      this.audioContext = context
      this.analyser = analyser
      this.frequencyBuffer = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount))
      this.timeDomainBuffer = new Uint8Array(new ArrayBuffer(analyser.fftSize))
    }

    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume()
    }

    return {
      context: this.audioContext,
      analyser: this.analyser!,
    }
  }

  private updateSnapshot(next: AudioStreamSnapshot): void {
    this.snapshot = next
    for (const listener of this.listeners) {
      listener(next)
    }
  }
}
