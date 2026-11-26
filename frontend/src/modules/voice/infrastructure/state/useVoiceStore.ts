import { create } from 'zustand'
import { useAvatarStore } from '../../../avatar/infrastructure/state/useAvatarStore'
import type { MicStatus, TurnVerdictEvent } from '../../domain/VoiceSessionState'
import { BrowserPcmMicAdapter } from '../audio/BrowserPcmMicAdapter'
import { VoiceWebSocketAdapter } from '../ws/VoiceWebSocketAdapter'

const micAdapter = new BrowserPcmMicAdapter()
const wsAdapter = new VoiceWebSocketAdapter()

let avatarUnsubscribe: (() => void) | null = null
let djBoothTranscriptHandler: ((transcript: string) => boolean) | null = null

export function registerDjBoothTranscriptHandler(handler: (transcript: string) => boolean): void {
  djBoothTranscriptHandler = handler
}

function readAssistantVoiceContext(directBooth: boolean) {
  const avatar = useAvatarStore.getState()
  const speaking = avatar.stream.status === 'playing' || avatar.mode === 'speaking'
  const currentUtterance = avatar.stream.currentSentence ?? avatar.previewSubtitle ?? ''
  const lastAssistant = [...avatar.history].reverse().find((m) => m.role === 'assistant')?.text ?? ''
  return {
    speaking,
    currentUtterance,
    lastMessage: lastAssistant,
    directBooth,
  }
}

interface VoiceStoreState {
  micStatus: MicStatus
  wsConnected: boolean
  isHearingSpeech: boolean
  waitingMore: boolean
  liveTranscript: string
  lastVerdict: TurnVerdictEvent | null
  errorMessage: string | null
  musicModePaused: boolean
  directBoothMode: boolean
  boothInputMuted: boolean
  setMusicModePaused: (paused: boolean) => void
  setDirectBoothState: (directBooth: boolean, inputMuted: boolean) => void
  toggleMic: () => Promise<void>
  startMic: () => Promise<void>
  stopMic: () => void
}

export const useVoiceStore = create<VoiceStoreState>((set, get) => ({
  micStatus: 'idle',
  wsConnected: false,
  isHearingSpeech: false,
  waitingMore: false,
  liveTranscript: '',
  lastVerdict: null,
  errorMessage: null,
  musicModePaused: false,
  directBoothMode: false,
  boothInputMuted: false,

  setMusicModePaused: (paused) => {
    set({ musicModePaused: paused })
    if (paused && (get().micStatus === 'active' || get().micStatus === 'requesting')) {
      // Release hardware microphone cleanly when entering pure Music Mode
      get().stopMic()
    }
  },

  setDirectBoothState: (directBooth, inputMuted) => {
    const prev = get()
    set({
      directBoothMode: directBooth,
      boothInputMuted: inputMuted,
      ...(directBooth && !prev.directBoothMode
        ? { liveTranscript: '', isHearingSpeech: false, waitingMore: false }
        : {}),
    })
    if (directBooth && !prev.directBoothMode) {
      wsAdapter.clearUtterance()
    }
    wsAdapter.sendAssistantState(readAssistantVoiceContext(directBooth))
  },

  startMic: async () => {
    if (get().musicModePaused) {
      set({ musicModePaused: false })
    }
    const current = get().micStatus
    if (current === 'active' || current === 'requesting') return

    set({
      micStatus: 'requesting',
      errorMessage: null,
      liveTranscript: '',
      waitingMore: false,
      isHearingSpeech: false,
    })

    try {
      // Connect WebSocket first so audio frames stream immediately once mic permission is granted
      wsAdapter.connect({
        onOpen: () => {
          set({ wsConnected: true, errorMessage: null })
          wsAdapter.sendAssistantState(readAssistantVoiceContext(get().directBoothMode))
        },
        onClose: () => {
          set({ wsConnected: false, isHearingSpeech: false })
        },
        onSpeechStart: () => {
          if (get().boothInputMuted) return
          const av = useAvatarStore.getState()
          const seraSpeaking = av.mode === 'speaking' || av.stream.status === 'playing'
          if (seraSpeaking && !get().directBoothMode) return
          set({ isHearingSpeech: true, waitingMore: false })
        },
        onPartial: (text) => {
          if (get().boothInputMuted) return
          set({ liveTranscript: text, isHearingSpeech: true })
        },
        onVerdict: (verdict) => {
          if (get().boothInputMuted) {
            set({ isHearingSpeech: false, liveTranscript: '', waitingMore: false })
            return
          }
          if (verdict.action === 'ignore' && verdict.reason === 'assistant_echo_overlap') {
            // Silently swallow filtered speaker echo without flashing UI or replacing the chip
            set({ isHearingSpeech: false, liveTranscript: '', waitingMore: false })
            return
          }
          set({ lastVerdict: verdict, isHearingSpeech: false })

          if (verdict.action === 'wait_more') {
            set({ liveTranscript: verdict.transcript, waitingMore: true })
            return
          }

          if (verdict.action === 'ignore') {
            // Do NOT touch Sera's 100% volume playback on noise / backchannel / echo
            set({ liveTranscript: '', waitingMore: false })
            return
          }

          if (get().musicModePaused) {
            return
          }
          const prompt = verdict.transcript.trim()
          set({ liveTranscript: '', waitingMore: false })
          if (!prompt) return

          // If Modo Fiesta DJ Booth (🤘 + ✋) is listening, claim the transcript & auto-close mic immediately!
          if (djBoothTranscriptHandler && djBoothTranscriptHandler(prompt)) {
            set({ directBoothMode: false, boothInputMuted: false })
            get().stopMic()
            set({ musicModePaused: true })
            return
          }

          const avatar = useAvatarStore.getState()
          if (verdict.action === 'interrupt_and_respond') {
            // JEV confirmed coherent directed barge-in -> cut Sera cleanly and answer new prompt
            avatar.stopConversation()
            wsAdapter.clearUtterance()
            window.setTimeout(() => {
              void useAvatarStore.getState().askSera(prompt)
            }, 30)
          } else {
            void avatar.askSera(prompt)
          }
        },
        onError: (message) => {
          set({ errorMessage: message })
        },
      })

      await micAdapter.start(
        (pcm16Buffer) => {
          if (get().boothInputMuted) return
          wsAdapter.sendAudioFrame(pcm16Buffer)
        },
        () => {
          get().stopMic()
        },
      )

      // Keep Go + JEV synchronized with Sera's speaking state & direct DJ Booth flag
      if (!avatarUnsubscribe) {
        let prevKey = ''
        avatarUnsubscribe = useAvatarStore.subscribe(() => {
          const ctx = readAssistantVoiceContext(get().directBoothMode)
          const key = `${ctx.speaking}|${ctx.directBooth}|${ctx.currentUtterance}|${ctx.lastMessage}`
          if (key !== prevKey) {
            prevKey = key
            wsAdapter.sendAssistantState(ctx)
          }
        })
      }

      wsAdapter.sendAssistantState(readAssistantVoiceContext(get().directBoothMode))
      set({ micStatus: 'active', errorMessage: null })
    } catch (err) {
      wsAdapter.disconnect()
      micAdapter.stop()
      const domErr = err as DOMException | undefined
      if (domErr?.name === 'NotAllowedError' || domErr?.name === 'PermissionDeniedError') {
        set({
          micStatus: 'denied',
          errorMessage: 'Permiso de micrófono denegado en el navegador.',
        })
      } else {
        set({
          micStatus: 'error',
          errorMessage:
            domErr?.message || 'No se pudo activar el micrófono del navegador.',
        })
      }
    }
  },

  stopMic: () => {
    if (avatarUnsubscribe) {
      avatarUnsubscribe()
      avatarUnsubscribe = null
    }
    micAdapter.stop()
    wsAdapter.disconnect()
    set({
      micStatus: 'idle',
      wsConnected: false,
      isHearingSpeech: false,
      waitingMore: false,
      liveTranscript: '',
      errorMessage: null,
      directBoothMode: false,
      boothInputMuted: false,
    })
  },

  toggleMic: async () => {
    if (get().micStatus === 'active' || get().micStatus === 'requesting') {
      get().stopMic()
    } else {
      await get().startMic()
    }
  },
}))
