import { create } from 'zustand'
import { useAvatarStore } from '../../../avatar/infrastructure/state/useAvatarStore'
import { registerEnsureCameraActive, useGameStore } from '../../../game/infrastructure/state/useGameStore'
import { useMusicStore } from '../../../music/infrastructure/state/useMusicStore'
import { useVoiceStore } from '../../../voice/infrastructure/state/useVoiceStore'
import { AnalyzeVisionFrameUseCase } from '../../application/AnalyzeVisionFrameUseCase'
import type { ActiveGestureMode } from '../../domain/HandGesture'
import { ProactiveCalloutEngine } from '../../domain/ProactiveCalloutEngine'
import type { ProactiveStage } from '../../domain/ProactiveCalloutEngine'
import { INITIAL_VISUAL_PERCEPTION } from '../../domain/VisualPerceptionState'
import type { VisualPerceptionState } from '../../domain/VisualPerceptionState'
import { HttpVisionAnalyzerAdapter } from '../http/HttpVisionAnalyzerAdapter'

const analyzeVisionUseCase = new AnalyzeVisionFrameUseCase(new HttpVisionAnalyzerAdapter())
const proactiveEngine = new ProactiveCalloutEngine()
let lastSeenUserActivityAt = 0
let cameraRequestSeq = 0

export type CameraPermissionStatus = 'idle' | 'requesting' | 'active' | 'denied' | 'error'

interface VisionStoreState {
  isPreviewOpen: boolean
  hudExpanded: boolean
  showOverlay: boolean
  gesturesEnabled: boolean
  gesturesReady: boolean
  proactiveEnabled: boolean
  proactiveStage: ProactiveStage
  activeGesture: ActiveGestureMode
  cameraStatus: CameraPermissionStatus
  cameraError: string | null
  workerConnected: boolean
  lastFrameLatencyMs: number
  mediaStream: MediaStream | null
  perception: VisualPerceptionState
  /** Decoupled trigger so both voice commands and keyboard shortcut toggle the PiP cleanly. */
  togglePreview: () => Promise<void>
  setPreviewOpen: (open: boolean) => Promise<void>
  toggleHudExpanded: () => void
  requestCamera: () => Promise<void>
  stopCamera: () => void
  toggleOverlay: () => void
  toggleGestures: () => void
  toggleProactive: () => void
  setGesturesReady: (ready: boolean) => void
  setActiveGesture: (mode: ActiveGestureMode) => void
  markBootGreetingHandled: () => void
  submitFrame: (jpegBlob: Blob, signal?: AbortSignal) => Promise<void>
}

export const useVisionStore = create<VisionStoreState>((set, get) => ({
  isPreviewOpen: false,
  hudExpanded: false,
  showOverlay: true,
  gesturesEnabled: true,
  gesturesReady: false,
  proactiveEnabled: true,
  proactiveStage: 'waiting_entry',
  activeGesture: 'none',
  cameraStatus: 'idle',
  cameraError: null,
  workerConnected: false,
  lastFrameLatencyMs: 0,
  mediaStream: null,
  perception: INITIAL_VISUAL_PERCEPTION,

  requestCamera: async () => {
    const current = get()
    if (
      (current.mediaStream && current.cameraStatus === 'active') ||
      current.cameraStatus === 'requesting'
    ) {
      return
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      set({
        cameraStatus: 'error',
        cameraError: 'Tu navegador no soporta acceso a cámara (getUserMedia).',
      })
      return
    }

    const seq = ++cameraRequestSeq
    set({ cameraStatus: 'requesting', cameraError: null })
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30 },
          facingMode: 'user',
        },
        audio: false,
      })

      // If stopCamera() or a newer request happened while awaiting permission, release hardware stream immediately
      if (seq !== cameraRequestSeq) {
        for (const track of stream.getTracks()) {
          track.stop()
        }
        return
      }

      const [videoTrack] = stream.getVideoTracks()
      if (videoTrack) {
        videoTrack.addEventListener('ended', () => {
          if (seq === cameraRequestSeq) {
            get().stopCamera()
          }
        })
      }

      proactiveEngine.reset()
      set({
        mediaStream: stream,
        cameraStatus: 'active',
        cameraError: null,
        proactiveStage: proactiveEngine.getStage(),
      })
    } catch (err) {
      if (seq !== cameraRequestSeq) return
      const domErr = err as DOMException | undefined
      if (domErr?.name === 'NotAllowedError' || domErr?.name === 'PermissionDeniedError') {
        set({
          cameraStatus: 'denied',
          cameraError: 'Permiso de cámara denegado. Habilítalo en el navegador para continuar.',
        })
      } else if (domErr?.name === 'NotFoundError' || domErr?.name === 'DevicesNotFoundError') {
        set({
          cameraStatus: 'error',
          cameraError: 'No se encontró ninguna cámara conectada en el navegador.',
        })
      } else {
        set({
          cameraStatus: 'error',
          cameraError:
            domErr?.message || 'No se pudo abrir la cámara del navegador (verifica si está ocupada).',
        })
      }
    }
  },

  stopCamera: () => {
    cameraRequestSeq++
    const stream = get().mediaStream
    if (stream) {
      for (const track of stream.getTracks()) {
        track.stop()
      }
    }
    proactiveEngine.reset()
    void analyzeVisionUseCase.reset()
    set({
      mediaStream: null,
      cameraStatus: 'idle',
      cameraError: null,
      workerConnected: false,
      lastFrameLatencyMs: 0,
      isPreviewOpen: false,
      activeGesture: 'none',
      proactiveStage: 'waiting_entry',
      perception: INITIAL_VISUAL_PERCEPTION,
    })
  },

  togglePreview: async () => {
    const { isPreviewOpen, setPreviewOpen } = get()
    await setPreviewOpen(!isPreviewOpen)
  },

  setPreviewOpen: async (open) => {
    const { cameraStatus, requestCamera } = get()
    if (open) {
      set({ isPreviewOpen: true })
      if (cameraStatus !== 'active' && cameraStatus !== 'requesting') {
        await requestCamera()
      }
    } else {
      set({ isPreviewOpen: false })
    }
  },

  toggleHudExpanded: () => {
    set((state) => ({ hudExpanded: !state.hudExpanded }))
  },

  toggleOverlay: () => {
    set((state) => ({ showOverlay: !state.showOverlay }))
  },

  toggleGestures: () => {
    set((state) => ({
      gesturesEnabled: !state.gesturesEnabled,
      activeGesture: state.gesturesEnabled ? 'none' : state.activeGesture,
    }))
  },

  toggleProactive: () => {
    set((state) => {
      const next = !state.proactiveEnabled
      if (next) {
        proactiveEngine.reset()
      }
      return {
        proactiveEnabled: next,
        proactiveStage: proactiveEngine.getStage(),
      }
    })
  },

  setGesturesReady: (ready) => set({ gesturesReady: ready }),

  setActiveGesture: (mode) => {
    if (get().activeGesture !== mode) {
      set({ activeGesture: mode })
    }
  },

  markBootGreetingHandled: () => {
    proactiveEngine.notifyUserInteracted()
    set({ proactiveStage: proactiveEngine.getStage() })
  },

  submitFrame: async (jpegBlob, signal) => {
    const startedMs = performance.now()
    try {
      const next = await analyzeVisionUseCase.execute(jpegBlob, signal)
      const frameLatencyMs = Math.round(performance.now() - startedMs)
      const nowMs = Date.now()
      const avatar = useAvatarStore.getState()
      const voice = useVoiceStore.getState()

      if (avatar.lastUserActivityAt > lastSeenUserActivityAt) {
        lastSeenUserActivityAt = avatar.lastUserActivityAt
        proactiveEngine.notifyUserInteracted()
      }

      const gameActive = useGameStore.getState().hud.phase !== 'idle'
      const partyActive = useMusicStore.getState().mode === 'music_mode'
      const assistantBusy =
        gameActive ||
        partyActive ||
        avatar.isRequesting ||
        avatar.stream.status !== 'idle' ||
        avatar.mode !== 'idle'
      const userSpeaking = voice.isHearingSpeech || voice.waitingMore

      const trigger = proactiveEngine.tick({
        nowMs,
        enabled: get().proactiveEnabled,
        personPresent: next.personPresent,
        lookingAtCamera: next.gaze.lookingAtCamera,
        assistantBusy,
        userSpeaking,
      })

      set({
        perception: next,
        workerConnected: true,
        lastFrameLatencyMs: frameLatencyMs,
        proactiveStage: proactiveEngine.getStage(),
      })

      if (trigger) {
        void avatar.triggerProactive(trigger)
      }
    } catch (err) {
      if ((err as DOMException)?.name === 'AbortError') {
        return
      }
      set({ workerConnected: false })
    }
  },
}))

registerEnsureCameraActive(() => useVisionStore.getState().requestCamera())
