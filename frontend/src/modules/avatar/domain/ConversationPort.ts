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
  readonly elapsedSec?: number
}

export interface GameCalloutPayload {
  readonly event: 'life_lost' | 'new_record_live' | 'wave_milestone'
  readonly gameId: 'space_shooter' | 'neon_pong' | 'tank_1990'
  readonly playerName: string
  readonly score: number
  readonly wave: number
  readonly lives: number
  readonly maxLives: number
  readonly shipsDestroyed: number
  readonly topScore: number
  readonly elapsedSec: number
  readonly secondsSinceLastHit: number
  readonly totalHitsTaken: number
}

export interface DJContextPayload {
  readonly currentTrackTitle?: string
  readonly currentTrackArtist?: string
  readonly currentVibe?: string
  readonly recentTitles?: readonly string[]
  readonly skippedTitles?: readonly string[]
  readonly tracksPlayed: number
  readonly skipStreak: number
  readonly partyDurationSec: number
  readonly boothRequest?: boolean
}

export interface FacialExpressionPayload {
  readonly state: 'alegre' | 'concentrado' | 'sorprendido' | 'desanimado' | 'neutro'
  readonly confidence: number
  readonly sustainedSec: number
  readonly calibrated: boolean
}

export interface EmotionalCueSnapshot {
  readonly label: string
  readonly state: string
  readonly confidence: number
  readonly source: 'multimodal' | 'facial' | 'prosodia'
}

export interface SessionMoodSnapshot {
  readonly pique: number
  readonly humor: number
  readonly curiosidad: number
  readonly aburrimiento: number
  readonly cercania: number
  readonly difficultyBoost: number
  readonly dominantTone: string
  readonly memories?: readonly string[]
  readonly userEmotion?: EmotionalCueSnapshot
}

export interface ProactiveContextExtras {
  readonly lyricsReadyTitle?: string
  readonly gameCallout?: GameCalloutPayload
  readonly djContext?: DJContextPayload
  readonly facialExpression?: FacialExpressionPayload
  readonly voice?: string
  readonly imitatedVoiceName?: string
  readonly localHour?: number
  readonly deferPlaybackUntilMs?: number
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
  onDone?: (fullText: string, mood?: SessionMoodSnapshot) => void
  onError?: (message: string) => void
}

export type ProactiveTrigger =
  | 'boot_greeting'
  | 'approach_callout'
  | 'silent_stare_tease'
  | 'game_over'
  | 'game_callout'
  | 'lyrics_ready'
  | 'dj_listen_prompt'
  | 'dj_banter'
  | 'dj_skip_rescue'
  | 'voice_imitation_ready'
  | 'voice_imitation_failed'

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
    extras?: ProactiveContextExtras,
  ): Promise<void>
}
