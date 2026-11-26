import type {
  AssistantVoiceContext,
  TurnAction,
  TurnVerdictEvent,
  VoiceGatewayCallbacks,
  VoiceGatewayPort,
} from '../../domain/VoiceSessionState'

interface RawVoiceServerMessage {
  type?: string
  text?: string
  error?: string
  action?: string
  transcript?: string
  reason?: string
  confidence?: number
  judgment?: {
    isCoherentSpeech?: number
    isDirectedToAssistant?: number
    isCompleteTurn?: number
    source?: string
    latencyMs?: number
    inputTokens?: number
  }
}

export class VoiceWebSocketAdapter implements VoiceGatewayPort {
  private readonly path: string
  private socket: WebSocket | null = null
  private lastAssistantContext: AssistantVoiceContext | null = null

  constructor(path = '/api/v1/voice/ws') {
    this.path = path
  }

  connect(callbacks: VoiceGatewayCallbacks): void {
    this.disconnect()

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const url = `${proto}//${window.location.host}${this.path}`
    const socket = new WebSocket(url)
    socket.binaryType = 'arraybuffer'
    this.socket = socket

    socket.onopen = () => {
      if (this.lastAssistantContext) {
        this.sendAssistantState(this.lastAssistantContext)
      }
      callbacks.onOpen()
    }

    socket.onmessage = (event: MessageEvent<string>) => {
      if (typeof event.data !== 'string') return
      let msg: RawVoiceServerMessage
      try {
        msg = JSON.parse(event.data) as RawVoiceServerMessage
      } catch {
        return
      }

      switch (msg.type) {
        case 'speech_start':
          callbacks.onSpeechStart()
          break
        case 'partial':
          if (typeof msg.text === 'string') {
            callbacks.onPartial(msg.text)
          }
          break
        case 'verdict': {
          const validActions = new Set<TurnAction>([
            'respond',
            'interrupt_and_respond',
            'wait_more',
            'ignore',
          ])
          const action: TurnAction =
            msg.action && validActions.has(msg.action as TurnAction)
              ? (msg.action as TurnAction)
              : 'ignore'
          const verdict: TurnVerdictEvent = {
            action,
            transcript: msg.transcript ?? '',
            reason: msg.reason ?? '',
            confidence: typeof msg.confidence === 'number' ? msg.confidence : 0,
            judgment: msg.judgment
              ? {
                  isCoherentSpeech: msg.judgment.isCoherentSpeech ?? 0,
                  isDirectedToAssistant: msg.judgment.isDirectedToAssistant ?? 0,
                  isCompleteTurn: msg.judgment.isCompleteTurn ?? 0,
                  source: msg.judgment.source ?? '',
                  latencyMs: msg.judgment.latencyMs ?? 0,
                  inputTokens: msg.judgment.inputTokens ?? 0,
                }
              : undefined,
          }
          callbacks.onVerdict(verdict)
          break
        }
        case 'error':
          callbacks.onError(msg.error ?? 'Error en el canal de voz.')
          break
      }
    }

    socket.onerror = () => {
      callbacks.onError('No se pudo conectar con el canal de voz (STT).')
    }

    socket.onclose = () => {
      if (this.socket === socket) {
        this.socket = null
      }
      callbacks.onClose()
    }
  }

  sendAudioFrame(pcm16Buffer: ArrayBuffer): void {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(pcm16Buffer)
    }
  }

  sendAssistantState(context: AssistantVoiceContext): void {
    this.lastAssistantContext = context
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(
        JSON.stringify({
          type: 'assistant_state',
          speaking: context.speaking,
          currentUtterance: context.currentUtterance,
          lastMessage: context.lastMessage,
          directBooth: context.directBooth === true,
        }),
      )
    }
  }

  clearUtterance(): void {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({ type: 'clear' }))
    }
  }

  disconnect(): void {
    if (this.socket) {
      this.socket.onopen = null
      this.socket.onmessage = null
      this.socket.onerror = null
      this.socket.onclose = null
      if (
        this.socket.readyState === WebSocket.OPEN ||
        this.socket.readyState === WebSocket.CONNECTING
      ) {
        this.socket.close()
      }
      this.socket = null
    }
  }
}
