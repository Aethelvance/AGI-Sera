import type { VoiceSignal } from './VoiceSignal'

export type AudioStreamStatus = 'idle' | 'playing'

export interface AudioStreamSnapshot {
  readonly status: AudioStreamStatus
  readonly currentSentence: string | null
  readonly activeIndex: number
}

export const IDLE_AUDIO_STREAM_SNAPSHOT: AudioStreamSnapshot = {
  status: 'idle',
  currentSentence: null,
  activeIndex: -1,
}

export type AudioStreamListener = (snapshot: AudioStreamSnapshot) => void

export interface EnqueueAudioOptions {
  readonly sentenceText: string
  readonly index: number
  readonly isSentenceStart: boolean
  readonly isSentenceEnd: boolean
  readonly sentenceGapMs: number
}

export interface AudioStreamPort {
  prepare(): Promise<void>
  enqueueWav(wavBytes: ArrayBuffer, options: EnqueueAudioOptions): void
  stop(): void
  sample(): VoiceSignal
  getSnapshot(): AudioStreamSnapshot
  subscribe(listener: AudioStreamListener): () => void
}
