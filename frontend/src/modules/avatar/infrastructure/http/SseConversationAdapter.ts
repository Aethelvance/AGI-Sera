import type {
  ClientActionEvent,
  ConversationMessage,
  ConversationPort,
  ConversationStreamHandlers,
  GameOverPayload,
  LiveGameContext,
  ProactiveContextExtras,
  ProactiveTrigger,
  SessionMoodSnapshot,
} from '../../domain/ConversationPort'

interface RawStreamEvent {
  type: 'thinking' | 'action' | 'sentence' | 'audio' | 'done' | 'error'
  index?: number
  chunkIndex?: number
  isSentenceStart?: boolean
  isSentenceEnd?: boolean
  text?: string
  audioBase64?: string
  synthMs?: number
  voiceId?: string
  fullText?: string
  action?: ClientActionEvent
  mood?: SessionMoodSnapshot
  error?: string
}

function decodeBase64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = window.atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes.buffer
}

export class SseConversationAdapter implements ConversationPort {
  private readonly askEndpoint: string

  constructor(askEndpoint = '/api/v1/conversation/ask') {
    this.askEndpoint = askEndpoint
  }

  async ask(
    prompt: string,
    history: readonly ConversationMessage[],
    handlers: ConversationStreamHandlers,
    signal?: AbortSignal,
    proactiveTrigger?: ProactiveTrigger,
    gameResult?: GameOverPayload,
    gameState?: LiveGameContext,
    knownPlayerName?: string,
    extras?: ProactiveContextExtras,
  ): Promise<void> {
    const response = await fetch(this.askEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({
        prompt,
        history,
        ...(proactiveTrigger ? { proactiveTrigger } : {}),
        ...(gameResult ? { gameResult } : {}),
        ...(gameState ? { gameState } : {}),
        ...(knownPlayerName ? { knownPlayerName } : {}),
        ...(extras?.lyricsReadyTitle ? { lyricsReadyTitle: extras.lyricsReadyTitle } : {}),
        ...(extras?.gameCallout ? { gameCallout: extras.gameCallout } : {}),
        ...(extras?.djContext ? { djContext: extras.djContext } : {}),
        ...(extras?.facialExpression ? { facialExpression: extras.facialExpression } : {}),
        ...(extras?.voice ? { voice: extras.voice } : {}),
        ...(extras?.imitatedVoiceName ? { imitatedVoiceName: extras.imitatedVoiceName } : {}),
        ...(typeof extras?.localHour === 'number' ? { localHour: extras.localHour } : {}),
      }),
      signal,
    })

    if (!response.ok || !response.body) {
      const errorText = await response.text().catch(() => '')
      throw new Error(
        errorText.trim() || `El backend respondió con estado ${response.status}.`,
      )
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    while (true) {
      const { value, done } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true })
      let boundaryIdx = buffer.indexOf('\n\n')

      while (boundaryIdx !== -1) {
        const frame = buffer.slice(0, boundaryIdx)
        buffer = buffer.slice(boundaryIdx + 2)
        this.dispatchFrame(frame, handlers)
        boundaryIdx = buffer.indexOf('\n\n')
      }
    }

    if (buffer.trim()) {
      this.dispatchFrame(buffer, handlers)
    }
  }

  private dispatchFrame(frame: string, handlers: ConversationStreamHandlers): void {
    const dataLines: string[] = []
    for (const line of frame.split('\n')) {
      const trimmed = line.trim()
      if (trimmed.startsWith('data:')) {
        dataLines.push(trimmed.slice(5).trim())
      }
    }

    if (dataLines.length === 0) return

    let event: RawStreamEvent
    try {
      event = JSON.parse(dataLines.join('\n')) as RawStreamEvent
    } catch {
      return
    }

    switch (event.type) {
      case 'thinking':
        handlers.onThinking?.()
        break
      case 'action':
        if (event.action && typeof event.action.type === 'string') {
          handlers.onAction?.(event.action)
        }
        break
      case 'sentence':
        if (typeof event.text === 'string') {
          handlers.onSentence?.(event.index ?? 0, event.text)
        }
        break
      case 'audio':
        if (typeof event.audioBase64 === 'string') {
          const wavBytes = decodeBase64ToArrayBuffer(event.audioBase64)
          handlers.onAudio?.(
            {
              index: event.index ?? 0,
              chunkIndex: event.chunkIndex ?? 0,
              isSentenceStart: event.isSentenceStart ?? (event.chunkIndex ?? 0) === 0,
              isSentenceEnd: event.isSentenceEnd ?? true,
              text: event.text ?? '',
              synthMs: event.synthMs,
              voiceId: event.voiceId,
            },
            wavBytes,
          )
        }
        break
      case 'done':
        handlers.onDone?.(event.fullText ?? '', event.mood)
        break
      case 'error':
        handlers.onError?.(event.error ?? 'Error en el flujo de conversación.')
        break
    }
  }
}
