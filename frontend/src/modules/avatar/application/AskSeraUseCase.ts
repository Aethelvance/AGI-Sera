import type { AudioStreamListener, AudioStreamPort, AudioStreamSnapshot } from '../domain/AudioStreamPort'
import type {
  AudioChunkMeta,
  ClientActionEvent,
  ConversationMessage,
  ConversationPort,
  GameOverPayload,
  LiveGameContext,
  ProactiveContextExtras,
  ProactiveTrigger,
  SessionMoodSnapshot,
} from '../domain/ConversationPort'
import type { VoiceSignal } from '../domain/VoiceSignal'

export interface AskSeraCallbacks {
  onThinking: () => void
  onAction?: (action: ClientActionEvent) => void
  onSentencePreview: (text: string) => void
  onComplete: (fullText: string, mood?: SessionMoodSnapshot) => void
  onError: (message: string) => void
}

export class AskSeraUseCase {
  private readonly conversation: ConversationPort
  private readonly audioStream: AudioStreamPort

  constructor(conversation: ConversationPort, audioStream: AudioStreamPort) {
    this.conversation = conversation
    this.audioStream = audioStream
  }

  async execute(
    rawPrompt: string,
    history: readonly ConversationMessage[],
    gapMs: number,
    callbacks: AskSeraCallbacks,
    signal?: AbortSignal,
    proactiveTrigger?: ProactiveTrigger,
    gameResult?: GameOverPayload,
    gameState?: LiveGameContext,
    knownPlayerName?: string,
    extras?: ProactiveContextExtras,
  ): Promise<void> {
    const prompt = rawPrompt.trim()
    if (!prompt && !proactiveTrigger) {
      return
    }

    await this.audioStream.prepare()
    this.audioStream.stop()

    let receivedFirstAudio = false
    const deferUntil = extras?.deferPlaybackUntilMs ?? 0
    let holdingPlayback = deferUntil > Date.now()
    const deferredChunks: Array<{ meta: AudioChunkMeta; wavBytes: ArrayBuffer }> = []
    let deferredPreview: string | null = null
    let deferredDone: { fullText: string; mood?: SessionMoodSnapshot } | null = null
    let releaseTimer: number | null = null
    let resolveHold: (() => void) | null = null

    const releaseDeferred = () => {
      if (!holdingPlayback) return
      holdingPlayback = false
      if (releaseTimer !== null) {
        window.clearTimeout(releaseTimer)
        releaseTimer = null
      }
      if (!signal?.aborted) {
        if (deferredPreview !== null && !receivedFirstAudio) {
          callbacks.onSentencePreview(deferredPreview)
        }
        for (const item of deferredChunks) {
          receivedFirstAudio = true
          this.audioStream.enqueueWav(item.wavBytes, {
            sentenceText: item.meta.text,
            index: item.meta.index,
            isSentenceStart: item.meta.isSentenceStart,
            isSentenceEnd: item.meta.isSentenceEnd,
            sentenceGapMs: gapMs,
          })
        }
        if (deferredDone) {
          callbacks.onComplete(deferredDone.fullText, deferredDone.mood)
        }
      }
      deferredChunks.length = 0
      deferredPreview = null
      deferredDone = null
      resolveHold?.()
      resolveHold = null
    }

    const holdPromise = holdingPlayback
      ? new Promise<void>((resolve) => {
          resolveHold = resolve
          const delayMs = Math.max(0, deferUntil - Date.now())
          releaseTimer = window.setTimeout(releaseDeferred, delayMs)
          signal?.addEventListener('abort', releaseDeferred, { once: true })
        })
      : Promise.resolve()

    try {
      await this.conversation.ask(
        prompt,
        history,
        {
          onThinking: () => callbacks.onThinking(),
          onAction: (action) => callbacks.onAction?.(action),
          onSentence: (_index, text) => {
            if (holdingPlayback) {
              if (deferredPreview === null) {
                deferredPreview = text
              }
              return
            }
            if (!receivedFirstAudio) {
              callbacks.onSentencePreview(text)
            }
          },
          onAudio: (meta, wavBytes) => {
            if (holdingPlayback) {
              deferredChunks.push({ meta, wavBytes })
              return
            }
            receivedFirstAudio = true
            this.audioStream.enqueueWav(wavBytes, {
              sentenceText: meta.text,
              index: meta.index,
              isSentenceStart: meta.isSentenceStart,
              isSentenceEnd: meta.isSentenceEnd,
              sentenceGapMs: gapMs,
            })
          },
          onDone: (fullText, mood) => {
            if (holdingPlayback) {
              deferredDone = { fullText, mood }
              return
            }
            callbacks.onComplete(fullText, mood)
          },
          onError: (message) => {
            holdingPlayback = false
            if (releaseTimer !== null) {
              window.clearTimeout(releaseTimer)
              releaseTimer = null
            }
            resolveHold?.()
            resolveHold = null
            callbacks.onError(message)
          },
        },
        signal,
        proactiveTrigger,
        gameResult,
        gameState,
        knownPlayerName,
        extras,
      )
      if (holdingPlayback) {
        await holdPromise
      }
    } finally {
      if (releaseTimer !== null) {
        window.clearTimeout(releaseTimer)
        releaseTimer = null
      }
      signal?.removeEventListener('abort', releaseDeferred)
    }
  }

  async prepareAudio(): Promise<void> {
    await this.audioStream.prepare()
  }

  stop(): void {
    this.audioStream.stop()
  }

  sampleVoice(): VoiceSignal {
    return this.audioStream.sample()
  }

  getStreamSnapshot(): AudioStreamSnapshot {
    return this.audioStream.getSnapshot()
  }

  subscribeStream(listener: AudioStreamListener): () => void {
    return this.audioStream.subscribe(listener)
  }
}
