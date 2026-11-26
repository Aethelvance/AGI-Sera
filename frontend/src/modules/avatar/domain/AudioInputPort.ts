import type { VoiceSignal } from './VoiceSignal'

export type MicrophoneStatus =
  | 'idle'
  | 'requesting'
  | 'active'
  | 'denied'
  | 'unsupported'
  | 'error'

export interface AudioInputPort {
  start(): Promise<void>
  stop(): void
  sample(): VoiceSignal
  getStatus(): MicrophoneStatus
}
