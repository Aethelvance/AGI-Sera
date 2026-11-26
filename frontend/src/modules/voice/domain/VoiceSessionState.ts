export type MicStatus = 'idle' | 'requesting' | 'active' | 'denied' | 'error'

export type TurnAction = 'respond' | 'interrupt_and_respond' | 'wait_more' | 'ignore'

export interface TurnJudgmentMeta {
  readonly isCoherentSpeech: number
  readonly isDirectedToAssistant: number
  readonly isCompleteTurn: number
  readonly source: string
  readonly latencyMs: number
  readonly inputTokens: number
}

export interface TurnVerdictEvent {
  readonly action: TurnAction
  readonly transcript: string
  readonly reason: string
  readonly confidence: number
  readonly judgment?: TurnJudgmentMeta
}

export interface AssistantVoiceContext {
  readonly speaking: boolean
  readonly currentUtterance: string
  readonly lastMessage: string
  readonly directBooth?: boolean
}

export interface VoiceGatewayCallbacks {
  readonly onOpen: () => void
  readonly onClose: () => void
  readonly onSpeechStart: () => void
  readonly onPartial: (text: string) => void
  readonly onVerdict: (verdict: TurnVerdictEvent) => void
  readonly onError: (message: string) => void
}

export interface VoiceGatewayPort {
  connect(callbacks: VoiceGatewayCallbacks): void
  sendAudioFrame(pcm16Buffer: ArrayBuffer): void
  sendAssistantState(context: AssistantVoiceContext): void
  clearUtterance(): void
  disconnect(): void
}
