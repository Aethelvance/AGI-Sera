export type ConversationRole = 'user' | 'assistant'

export interface ConversationMessage {
  readonly role: ConversationRole
  readonly text: string
}

export interface AudioChunkMeta {
  readonly index: number
  readonly chunkIndex: number
  readonly isSentenceStart: boolean
  readonly isSentenceEnd: boolean
  readonly text: string
  readonly synthMs?: number
  readonly voiceId?: string
}

export interface ConversationStreamHandlers {
  onThinking?: () => void
  onSentence?: (index: number, text: string) => void
  onAudio?: (meta: AudioChunkMeta, wavBytes: ArrayBuffer) => void
  onDone?: (fullText: string) => void
  onError?: (message: string) => void
}

export type ProactiveTrigger = 'approach_callout' | 'silent_stare_tease'

export interface ConversationPort {
  ask(
    prompt: string,
    history: readonly ConversationMessage[],
    handlers: ConversationStreamHandlers,
    signal?: AbortSignal,
    proactiveTrigger?: ProactiveTrigger,
  ): Promise<void>
}
