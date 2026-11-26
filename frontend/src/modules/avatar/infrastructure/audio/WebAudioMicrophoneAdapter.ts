import type { AudioInputPort, MicrophoneStatus } from '../../domain/AudioInputPort'
import { analyzeVoiceFrame, SILENT_VOICE_SIGNAL } from '../../domain/VoiceSignal'
import type { VoiceSignal } from '../../domain/VoiceSignal'

const FFT_SIZE = 512

export class WebAudioMicrophoneAdapter implements AudioInputPort {
  private status: MicrophoneStatus = 'idle'
  private audioContext: AudioContext | null = null
  private mediaStream: MediaStream | null = null
  private sourceNode: MediaStreamAudioSourceNode | null = null
  private analyser: AnalyserNode | null = null
  private frequencyBuffer: Uint8Array<ArrayBuffer> | null = null
  private timeDomainBuffer: Uint8Array<ArrayBuffer> | null = null

  async start(): Promise<void> {
    if (this.status === 'active') {
      return
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      this.status = 'unsupported'
      throw new Error('Tu navegador no soporta acceso al micrófono.')
    }

    this.status = 'requesting'

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      })

      const context = new AudioContext()
      if (context.state === 'suspended') {
        await context.resume()
      }

      const source = context.createMediaStreamSource(stream)
      const analyser = context.createAnalyser()
      analyser.fftSize = FFT_SIZE
      analyser.smoothingTimeConstant = 0.62
      analyser.minDecibels = -85
      analyser.maxDecibels = -18

      // Connect only to the analyser (never to destination) to prevent speaker feedback
      source.connect(analyser)

      this.mediaStream = stream
      this.audioContext = context
      this.sourceNode = source
      this.analyser = analyser
      this.frequencyBuffer = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount))
      this.timeDomainBuffer = new Uint8Array(new ArrayBuffer(analyser.fftSize))
      this.status = 'active'
    } catch (error) {
      this.cleanup()

      if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError')) {
        this.status = 'denied'
        throw new Error('Permiso de micrófono denegado. Habilítalo en el navegador para hablar.')
      }

      if (error instanceof DOMException && error.name === 'NotFoundError') {
        this.status = 'error'
        throw new Error('No se detectó ningún micrófono disponible.')
      }

      this.status = 'error'
      throw error instanceof Error ? error : new Error('No se pudo iniciar el micrófono.')
    }
  }

  stop(): void {
    this.cleanup()
    this.status = 'idle'
  }

  sample(): VoiceSignal {
    if (
      this.status !== 'active' ||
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

  getStatus(): MicrophoneStatus {
    return this.status
  }

  private cleanup(): void {
    if (this.sourceNode) {
      this.sourceNode.disconnect()
      this.sourceNode = null
    }

    if (this.analyser) {
      this.analyser.disconnect()
      this.analyser = null
    }

    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        track.stop()
      }
      this.mediaStream = null
    }

    if (this.audioContext) {
      void this.audioContext.close()
      this.audioContext = null
    }

    this.frequencyBuffer = null
    this.timeDomainBuffer = null
  }
}
