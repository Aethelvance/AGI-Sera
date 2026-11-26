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

export interface ClientActionEvent {
  readonly type: string
  readonly payload?: Record<string, unknown>
}

export interface GameOverPayload {
  readonly gameId: 'space_shooter' | 'neon_pong' | 'tank_1990'
  readonly playerName: string
  readonly score: number
  readonly wave: number
  readonly shipsDestroyed: number
  readonly rank: number
  readonly totalPlayers: number
  readonly isNewHighScore: boolean
  readonly topScore: number
  readonly topPlayerName: string
}

export interface LiveGameContext {
  readonly active: boolean
  readonly gameId: 'space_shooter' | 'neon_pong' | 'tank_1990'
  readonly phase: string
  readonly playerName: string
  readonly score: number
  readonly wave: number
  readonly lives: number
  readonly maxLives: number
  readonly shipsDestroyed: number
  readonly topScore: number
}

export interface ConversationStreamHandlers {
  onThinking?: () => void
  onAction?: (action: ClientActionEvent) => void
  onSentence?: (index: number, text: string) => void
  onAudio?: (meta: AudioChunkMeta, wavBytes: ArrayBuffer) => void
  onDone?: (fullText: string) => void
  onError?: (message: string) => void
}

export type ProactiveTrigger = 'approach_callout' | 'silent_stare_tease' | 'game_over' | 'lyrics_ready'

export interface ConversationPort {
  ask(
    prompt: string,
    history: readonly ConversationMessage[],
    handlers: ConversationStreamHandlers,
    signal?: AbortSignal,
    proactiveTrigger?: ProactiveTrigger,
    gameResult?: GameOverPayload,
    gameState?: LiveGameContext,
    knownPlayerName?: string,
    lyricsReadyTitle?: string,
  ): Promise<void>
}
