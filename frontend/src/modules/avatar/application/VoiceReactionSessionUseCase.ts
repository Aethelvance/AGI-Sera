import type { AudioInputPort, MicrophoneStatus } from '../domain/AudioInputPort'
import { SILENT_VOICE_SIGNAL } from '../domain/VoiceSignal'
import type { VoiceSignal } from '../domain/VoiceSignal'

export interface VoiceSessionResult {
  readonly status: MicrophoneStatus
  readonly errorMessage: string | null
}

export class VoiceReactionSessionUseCase {
  private readonly audioInput: AudioInputPort

  constructor(audioInput: AudioInputPort) {
    this.audioInput = audioInput
  }

  async start(): Promise<VoiceSessionResult> {
    try {
      await this.audioInput.start()
      return {
        status: this.audioInput.getStatus(),
        errorMessage: null,
      }
    } catch (error) {
      const status = this.audioInput.getStatus()
      const message =
        error instanceof Error ? error.message : 'No se pudo acceder al micrófono.'
      return {
        status: status === 'idle' ? 'error' : status,
        errorMessage: message,
      }
    }
  }

  stop(): VoiceSessionResult {
    this.audioInput.stop()
    return {
      status: this.audioInput.getStatus(),
      errorMessage: null,
    }
  }

  sample(): VoiceSignal {
    if (this.audioInput.getStatus() !== 'active') {
      return SILENT_VOICE_SIGNAL
    }
    return this.audioInput.sample()
  }

  getStatus(): MicrophoneStatus {
    return this.audioInput.getStatus()
  }
}
