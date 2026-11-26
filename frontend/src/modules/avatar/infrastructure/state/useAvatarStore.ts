import { create } from 'zustand'
import { AskSeraUseCase } from '../../application/AskSeraUseCase'
import { IDLE_AUDIO_STREAM_SNAPSHOT } from '../../domain/AudioStreamPort'
import type { AudioStreamSnapshot } from '../../domain/AudioStreamPort'
import type { ConversationMessage, ProactiveTrigger } from '../../domain/ConversationPort'
import { DEFAULT_SWARM_MOTION, DEFAULT_SWARM_VISUAL } from '../../domain/SwarmState'
import type {
  AvatarMode,
  SwarmMotionParams,
  SwarmVisualConfig,
} from '../../domain/SwarmState'
import type { VoiceSignal } from '../../domain/VoiceSignal'
import { WebAudioStreamQueueAdapter } from '../audio/WebAudioStreamQueueAdapter'
import { SseConversationAdapter } from '../http/SseConversationAdapter'

const askSeraUseCase = new AskSeraUseCase(
  new SseConversationAdapter(),
  new WebAudioStreamQueueAdapter(),
)

let activeAbortController: AbortController | null = null

interface AvatarStoreState {
  mode: AvatarMode
  stream: AudioStreamSnapshot
  history: ConversationMessage[]
  isRequesting: boolean
  previewSubtitle: string | null
  errorMessage: string | null
  lastUserActivityAt: number
  motion: SwarmMotionParams
  visual: SwarmVisualConfig
  setMode: (mode: AvatarMode) => void
  setMotion: (partial: Partial<SwarmMotionParams>) => void
  setVisual: (partial: Partial<SwarmVisualConfig>) => void
  resetVisual: () => void
  askSera: (prompt: string) => Promise<void>
  triggerProactive: (trigger: ProactiveTrigger) => Promise<void>
  stopConversation: () => void
  sampleVoice: () => VoiceSignal
}

export const useAvatarStore = create<AvatarStoreState>((set, get) => {
  askSeraUseCase.subscribeStream((snapshot) => {
    const { isRequesting } = get()
    set({
      stream: snapshot,
      previewSubtitle: snapshot.currentSentence ?? (isRequesting ? get().previewSubtitle : null),
      mode:
        snapshot.status === 'playing'
          ? 'speaking'
          : isRequesting
            ? 'thinking'
            : 'idle',
    })
  })

  return {
    mode: 'idle',
    stream: IDLE_AUDIO_STREAM_SNAPSHOT,
    history: [],
    isRequesting: false,
    previewSubtitle: null,
    errorMessage: null,
    lastUserActivityAt: 0,
    motion: DEFAULT_SWARM_MOTION,
    visual: DEFAULT_SWARM_VISUAL,

    setMode: (mode) => {
      if (get().mode !== mode) {
        set({ mode })
      }
    },

    setMotion: (partial) =>
      set((state) => ({
        motion: { ...state.motion, ...partial },
      })),

    setVisual: (partial) =>
      set((state) => ({
        visual: { ...state.visual, ...partial },
      })),

    resetVisual: () => set({ visual: DEFAULT_SWARM_VISUAL }),

    askSera: async (rawPrompt) => {
      const prompt = rawPrompt.trim()
      if (!prompt) return

      if (activeAbortController) {
        activeAbortController.abort()
      }
      const controller = new AbortController()
      activeAbortController = controller

      const previousHistory = get().history
      const gapMs = Math.min(get().visual.sequenceGapMs, 180)

      set({
        isRequesting: true,
        mode: 'thinking',
        errorMessage: null,
        previewSubtitle: null,
        lastUserActivityAt: Date.now(),
      })

      try {
        await askSeraUseCase.execute(
          prompt,
          previousHistory,
          gapMs,
          {
            onThinking: () => {
              if (get().stream.status !== 'playing') {
                set({ mode: 'thinking' })
              }
            },
            onSentencePreview: (text) => {
              set({ previewSubtitle: text })
            },
            onComplete: (fullText) => {
              const updatedHistory: ConversationMessage[] = [
                ...previousHistory,
                { role: 'user' as const, text: prompt },
                ...(fullText ? [{ role: 'assistant' as const, text: fullText }] : []),
              ].slice(-12)

              set({
                history: updatedHistory,
                isRequesting: false,
                mode: get().stream.status === 'playing' ? 'speaking' : 'idle',
              })
            },
            onError: (message) => {
              set({
                errorMessage: message,
                isRequesting: false,
                mode: get().stream.status === 'playing' ? 'speaking' : 'idle',
              })
            },
          },
          controller.signal,
        )
      } catch (error) {
        if (controller.signal.aborted) {
          return
        }
        const message =
          error instanceof Error ? error.message : 'No se pudo conectar con Sera.'
        set({
          errorMessage: message,
          isRequesting: false,
          mode: 'idle',
        })
      } finally {
        if (activeAbortController === controller) {
          activeAbortController = null
        }
        if (get().isRequesting) {
          set({
            isRequesting: false,
            mode: get().stream.status === 'playing' ? 'speaking' : 'idle',
          })
        }
      }
    },

    triggerProactive: async (trigger) => {
      const current = get()
      if (current.isRequesting || current.stream.status === 'playing' || current.mode !== 'idle') {
        return
      }

      const controller = new AbortController()
      activeAbortController = controller

      const previousHistory = current.history
      const gapMs = Math.min(current.visual.sequenceGapMs, 180)

      set({
        isRequesting: true,
        mode: 'thinking',
        errorMessage: null,
        previewSubtitle: null,
      })

      try {
        await askSeraUseCase.execute(
          '',
          previousHistory,
          gapMs,
          {
            onThinking: () => {
              if (get().stream.status !== 'playing') {
                set({ mode: 'thinking' })
              }
            },
            onSentencePreview: (text) => {
              set({ previewSubtitle: text })
            },
            onComplete: (fullText) => {
              const updatedHistory: ConversationMessage[] = [
                ...previousHistory,
                ...(fullText ? [{ role: 'assistant' as const, text: fullText }] : []),
              ].slice(-12)

              set({
                history: updatedHistory,
                isRequesting: false,
                mode: get().stream.status === 'playing' ? 'speaking' : 'idle',
              })
            },
            onError: () => {
              set({
                isRequesting: false,
                mode: get().stream.status === 'playing' ? 'speaking' : 'idle',
              })
            },
          },
          controller.signal,
          trigger,
        )
      } catch {
        // Proactive callouts fail silently so they never interrupt UX
      } finally {
        if (activeAbortController === controller) {
          activeAbortController = null
        }
        if (get().isRequesting) {
          set({
            isRequesting: false,
            mode: get().stream.status === 'playing' ? 'speaking' : 'idle',
          })
        }
      }
    },

    stopConversation: () => {
      if (activeAbortController) {
        activeAbortController.abort()
        activeAbortController = null
      }
      askSeraUseCase.stop()
      set({
        isRequesting: false,
        previewSubtitle: null,
        mode: 'idle',
      })
    },

    sampleVoice: () => askSeraUseCase.sampleVoice(),
  }
})
