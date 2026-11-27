import { create } from 'zustand'
import type { LeaderboardByGame, SwarmGameId } from '../../../game/domain/LeaderboardTypes'
import { getActiveGameEngine } from '../../../game/infrastructure/state/gameRuntime'
import {
  registerDifficultyBoostProvider,
  registerGameCalloutReporter,
  registerGameOverReporter,
  useGameStore,
} from '../../../game/infrastructure/state/useGameStore'
import type { MusicControlAction } from '../../../music/domain/MusicTypes'
import { useMusicStore } from '../../../music/infrastructure/state/useMusicStore'
import { readFacialExpressionState } from '../../../vision/infrastructure/state/gestureBridge'
import { useVisionStore } from '../../../vision/infrastructure/state/useVisionStore'
import { triggerVoiceImitationStart } from '../../../voice/infrastructure/state/voiceImitationBridge'
import { AskSeraUseCase } from '../../application/AskSeraUseCase'
import { IDLE_AUDIO_STREAM_SNAPSHOT } from '../../domain/AudioStreamPort'
import type { AudioStreamSnapshot } from '../../domain/AudioStreamPort'
import type {
  ClientActionEvent,
  ConversationMessage,
  DJContextPayload,
  GameCalloutPayload,
  GameOverPayload,
  LiveGameContext,
  ProactiveContextExtras,
  ProactiveTrigger,
  SessionMoodSnapshot,
} from '../../domain/ConversationPort'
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
let lastSeraSpeechEndedAt = 0
let wasStreamPlaying = false

function parseSwarmGameId(raw: unknown): SwarmGameId {
  if (raw === 'neon_pong') return 'neon_pong'
  if (raw === 'tank_1990') return 'tank_1990'
  return 'space_shooter'
}

function dispatchSeraClientAction(action: ClientActionEvent): void {
  const payload = action.payload ?? {}
  if (action.type === 'start_swarm_game') {
    const gameId = parseSwarmGameId(payload.gameId)
    const playerName =
      typeof payload.playerName === 'string' && payload.playerName.trim()
        ? payload.playerName.trim()
        : 'Piloto'
    const topScore = typeof payload.topScore === 'number' ? payload.topScore : undefined
    useGameStore.getState().startGame(gameId, playerName, topScore)
    return
  }

  if (action.type === 'stop_swarm_game') {
    useGameStore.getState().stopGame()
    return
  }

  if (action.type === 'show_leaderboard') {
    const focusGame = parseSwarmGameId(payload.gameId)
    const byGame =
      payload.byGame && typeof payload.byGame === 'object'
        ? (payload.byGame as Partial<LeaderboardByGame>)
        : undefined
    void useGameStore.getState().showParticleLeaderboard(focusGame, byGame)
    return
  }

  if (action.type === 'camera_control') {
    const camAction = typeof payload.action === 'string' ? payload.action : ''
    const vision = useVisionStore.getState()
    if (camAction === 'show_preview') {
      void vision.setPreviewOpen(true)
    } else if (camAction === 'hide_preview') {
      void vision.setPreviewOpen(false)
    } else if (camAction === 'enable') {
      void vision.requestCamera()
    } else if (camAction === 'disable') {
      vision.stopCamera()
    }
    return
  }

  if (action.type === 'music_play') {
    useMusicStore.getState().handleSeraPlayAction(payload)
    return
  }

  if (action.type === 'music_control') {
    const musicAction = typeof payload.action === 'string' ? (payload.action as MusicControlAction) : null
    if (musicAction) {
      useMusicStore.getState().handleSeraControlAction(musicAction, payload)
    }
    return
  }

  if (action.type === 'voice_imitation_start') {
    const rawName = typeof payload.name === 'string' ? payload.name.trim() : ''
    const durationSec = typeof payload.durationSec === 'number' && payload.durationSec > 0 ? payload.durationSec : 7
    if (rawName) {
      triggerVoiceImitationStart(rawName, durationSec)
    }
    return
  }

  if (action.type === 'voice_imitation_reset') {
    useAvatarStore.getState().setActiveVoiceOverride(null, null)
  }
}

export type VoiceImitationPhase = 'idle' | 'armed' | 'recording' | 'cloning'

interface AvatarStoreState {
  mode: AvatarMode
  stream: AudioStreamSnapshot
  history: ConversationMessage[]
  isRequesting: boolean
  previewSubtitle: string | null
  errorMessage: string | null
  lastUserActivityAt: number
  sessionMood: SessionMoodSnapshot | null
  // Ephemeral in-memory-only cloned voice override (never persisted -> page reload always restores Sera's default voice)
  activeVoiceOverride: string | null
  imitatedVoiceName: string | null
  voiceImitationPhase: VoiceImitationPhase
  motion: SwarmMotionParams
  visual: SwarmVisualConfig
  setMode: (mode: AvatarMode) => void
  setActiveVoiceOverride: (voiceId: string | null, imitatedName: string | null) => void
  setVoiceImitationPhase: (phase: VoiceImitationPhase) => void
  setMotion: (partial: Partial<SwarmMotionParams>) => void
  setVisual: (partial: Partial<SwarmVisualConfig>) => void
  resetVisual: () => void
  askSera: (prompt: string, djContext?: DJContextPayload) => Promise<void>
  triggerProactive: (
    trigger: ProactiveTrigger,
    extrasOrTitle?: string | ProactiveContextExtras,
  ) => Promise<void>
  reportGameOver: (result: GameOverPayload) => Promise<void>
  prepareAudio: () => Promise<void>
  stopConversation: () => void
  sampleVoice: () => VoiceSignal
}

export const useAvatarStore = create<AvatarStoreState>((set, get) => {
  askSeraUseCase.subscribeStream((snapshot) => {
    const isNowPlaying = snapshot.status === 'playing'
    if (wasStreamPlaying && !isNowPlaying) {
      lastSeraSpeechEndedAt = Date.now()
    }
    wasStreamPlaying = isNowPlaying
    const { isRequesting, voiceImitationPhase } = get()
    set({
      stream: snapshot,
      previewSubtitle: snapshot.currentSentence ?? (isRequesting ? get().previewSubtitle : null),
      mode:
        isNowPlaying
          ? 'speaking'
          : isRequesting || voiceImitationPhase === 'cloning'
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
    sessionMood: null,
    activeVoiceOverride: null,
    imitatedVoiceName: null,
    voiceImitationPhase: 'idle',
    motion: DEFAULT_SWARM_MOTION,
    visual: DEFAULT_SWARM_VISUAL,

    setMode: (mode) => {
      if (get().mode !== mode) {
        set({ mode })
      }
    },

    setActiveVoiceOverride: (voiceId, imitatedName) =>
      set({
        activeVoiceOverride: voiceId,
        imitatedVoiceName: imitatedName,
      }),

    setVoiceImitationPhase: (phase) =>
      set((state) => ({
        voiceImitationPhase: phase,
        mode:
          phase === 'cloning'
            ? 'thinking'
            : state.stream.status === 'playing'
              ? 'speaking'
              : state.isRequesting
                ? 'thinking'
                : 'idle',
      })),

    setMotion: (partial) =>
      set((state) => ({
        motion: { ...state.motion, ...partial },
      })),

    setVisual: (partial) =>
      set((state) => ({
        visual: { ...state.visual, ...partial },
      })),

    resetVisual: () => set({ visual: DEFAULT_SWARM_VISUAL }),

    askSera: async (rawPrompt, djContext) => {
      const prompt = rawPrompt.trim()
      if (!prompt) return

      if (activeAbortController) {
        activeAbortController.abort()
      }
      const controller = new AbortController()
      activeAbortController = controller

      const previousHistory = get().history
      const gapMs = Math.min(get().visual.sequenceGapMs, 180)
      const liveHud = getActiveGameEngine().getHudSnapshot()
      const liveGameContext: LiveGameContext | undefined =
        liveHud.phase !== 'idle'
          ? {
              active: true,
              gameId: liveHud.gameId,
              phase: liveHud.phase,
              playerName: liveHud.playerName,
              score: liveHud.score,
              wave: liveHud.wave,
              lives: liveHud.lives,
              maxLives: liveHud.maxLives,
              shipsDestroyed: liveHud.shipsDestroyed,
              topScore: liveHud.topScore,
            }
          : undefined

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
              if (controller.signal.aborted || activeAbortController !== controller) return
              if (get().stream.status !== 'playing') {
                set({ mode: 'thinking' })
              }
            },
            onAction: (action) => {
              if (controller.signal.aborted || activeAbortController !== controller) return
              dispatchSeraClientAction(action)
            },
            onSentencePreview: (text) => {
              if (controller.signal.aborted || activeAbortController !== controller) return
              set({ previewSubtitle: text })
            },
            onComplete: (fullText, mood) => {
              if (controller.signal.aborted || activeAbortController !== controller) return
              const updatedHistory: ConversationMessage[] = [
                ...previousHistory,
                { role: 'user' as const, text: prompt },
                ...(fullText ? [{ role: 'assistant' as const, text: fullText }] : []),
              ].slice(-12)

              set({
                history: updatedHistory,
                isRequesting: false,
                mode:
                  get().stream.status === 'playing'
                    ? 'speaking'
                    : get().voiceImitationPhase === 'cloning'
                      ? 'thinking'
                      : 'idle',
                ...(mood ? { sessionMood: mood } : {}),
              })
            },
            onError: (message) => {
              if (controller.signal.aborted || activeAbortController !== controller) return
              set({
                errorMessage: message,
                isRequesting: false,
                mode:
                  get().stream.status === 'playing'
                    ? 'speaking'
                    : get().voiceImitationPhase === 'cloning'
                      ? 'thinking'
                      : 'idle',
              })
            },
          },
          controller.signal,
          undefined,
          undefined,
          liveGameContext,
          useGameStore.getState().lastPlayerName || get().imitatedVoiceName || undefined,
          (() => {
            const face = readFacialExpressionState()
            const hasFace =
              face.calibrated && face.state !== 'neutro' && face.confidence >= 0.55
            const voice = get().activeVoiceOverride || undefined
            const imitatedVoiceName = get().imitatedVoiceName || undefined
            if (!djContext && !hasFace && !voice && !imitatedVoiceName) return undefined
            return {
              ...(djContext ? { djContext } : {}),
              ...(hasFace ? { facialExpression: face } : {}),
              ...(voice ? { voice } : {}),
              ...(imitatedVoiceName ? { imitatedVoiceName } : {}),
            }
          })(),
        )
      } catch (error) {
        if (controller.signal.aborted || activeAbortController !== controller) {
          return
        }
        const message =
          error instanceof Error ? error.message : 'No se pudo conectar con Sera.'
        set({
          errorMessage: message,
          isRequesting: false,
          mode: get().voiceImitationPhase === 'cloning' ? 'thinking' : 'idle',
        })
      } finally {
        if (activeAbortController === controller) {
          activeAbortController = null
          if (get().isRequesting) {
            set({
              isRequesting: false,
              mode:
                get().stream.status === 'playing'
                  ? 'speaking'
                  : get().voiceImitationPhase === 'cloning'
                    ? 'thinking'
                    : 'idle',
            })
          }
        }
      }
    },

    triggerProactive: async (trigger, extrasOrTitle) => {
      const current = get()
      const isVoiceReveal =
        trigger === 'voice_imitation_ready' || trigger === 'voice_imitation_failed'
      if (
        activeAbortController !== null ||
        current.isRequesting ||
        current.stream.status === 'playing' ||
        (!isVoiceReveal && current.mode !== 'idle')
      ) {
        return
      }
      // For spontaneous in-game callouts, leave a short natural breath after her previous speech
      // so Sera never interrupts or steps over her own voice.
      if (trigger === 'game_callout' && Date.now() - lastSeraSpeechEndedAt < 2400) {
        return
      }

      const rawExtras: ProactiveContextExtras | undefined =
        typeof extrasOrTitle === 'string'
          ? { lyricsReadyTitle: extrasOrTitle }
          : extrasOrTitle
      const voice = rawExtras?.voice ?? current.activeVoiceOverride ?? undefined
      const imitatedVoiceName =
        rawExtras?.imitatedVoiceName ?? current.imitatedVoiceName ?? undefined
      const extras: ProactiveContextExtras | undefined =
        rawExtras || voice || imitatedVoiceName
          ? {
              ...rawExtras,
              ...(voice ? { voice } : {}),
              ...(imitatedVoiceName ? { imitatedVoiceName } : {}),
            }
          : undefined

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
              if (controller.signal.aborted || activeAbortController !== controller) return
              if (get().stream.status !== 'playing') {
                set({ mode: 'thinking' })
              }
            },
            onAction: (action) => {
              if (controller.signal.aborted || activeAbortController !== controller) return
              dispatchSeraClientAction(action)
            },
            onSentencePreview: (text) => {
              if (controller.signal.aborted || activeAbortController !== controller) return
              set({ previewSubtitle: text })
            },
            onComplete: (fullText, mood) => {
              if (controller.signal.aborted || activeAbortController !== controller) return
              const updatedHistory: ConversationMessage[] = [
                ...previousHistory,
                ...(fullText ? [{ role: 'assistant' as const, text: fullText }] : []),
              ].slice(-12)

              set({
                history: updatedHistory,
                isRequesting: false,
                mode:
                  get().stream.status === 'playing'
                    ? 'speaking'
                    : get().voiceImitationPhase === 'cloning'
                      ? 'thinking'
                      : 'idle',
                ...(mood ? { sessionMood: mood } : {}),
              })
            },
            onError: () => {
              if (controller.signal.aborted || activeAbortController !== controller) return
              set({
                isRequesting: false,
                mode:
                  get().stream.status === 'playing'
                    ? 'speaking'
                    : get().voiceImitationPhase === 'cloning'
                      ? 'thinking'
                      : 'idle',
              })
            },
          },
          controller.signal,
          trigger,
          undefined,
          undefined,
          useGameStore.getState().lastPlayerName || current.imitatedVoiceName || undefined,
          extras,
        )
      } catch {
        // Proactive callouts fail silently so they never interrupt UX
      } finally {
        if (activeAbortController === controller) {
          activeAbortController = null
          if (get().isRequesting) {
            set({
              isRequesting: false,
              mode:
                get().stream.status === 'playing'
                  ? 'speaking'
                  : get().voiceImitationPhase === 'cloning'
                    ? 'thinking'
                    : 'idle',
            })
          }
        }
      }
    },

    reportGameOver: async (result) => {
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
          '',
          previousHistory,
          gapMs,
          {
            onThinking: () => {
              if (controller.signal.aborted || activeAbortController !== controller) return
              if (get().stream.status !== 'playing') {
                set({ mode: 'thinking' })
              }
            },
            onSentencePreview: (text) => {
              if (controller.signal.aborted || activeAbortController !== controller) return
              set({ previewSubtitle: text })
            },
            onComplete: (fullText, mood) => {
              if (controller.signal.aborted || activeAbortController !== controller) return
              const updatedHistory: ConversationMessage[] = [
                ...previousHistory,
                ...(fullText ? [{ role: 'assistant' as const, text: fullText }] : []),
              ].slice(-12)

              set({
                history: updatedHistory,
                isRequesting: false,
                mode: get().stream.status === 'playing' ? 'speaking' : 'idle',
                ...(mood ? { sessionMood: mood } : {}),
              })
            },
            onError: () => {
              if (controller.signal.aborted || activeAbortController !== controller) return
              set({
                isRequesting: false,
                mode: get().stream.status === 'playing' ? 'speaking' : 'idle',
              })
            },
          },
          controller.signal,
          'game_over',
          result,
          undefined,
          undefined,
          (() => {
            const voice = get().activeVoiceOverride || undefined
            const imitatedVoiceName = get().imitatedVoiceName || undefined
            if (!voice && !imitatedVoiceName) return undefined
            return {
              ...(voice ? { voice } : {}),
              ...(imitatedVoiceName ? { imitatedVoiceName } : {}),
            }
          })(),
        )
      } catch {
        // Ignore abort / transient errors on game-over voice commentary
      } finally {
        if (activeAbortController === controller) {
          activeAbortController = null
          if (get().isRequesting) {
            set({
              isRequesting: false,
              mode: get().stream.status === 'playing' ? 'speaking' : 'idle',
            })
          }
        }
      }
    },

    prepareAudio: async () => {
      await askSeraUseCase.prepareAudio()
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

registerGameOverReporter((result) => useAvatarStore.getState().reportGameOver(result))
registerGameCalloutReporter((callout: GameCalloutPayload) =>
  useAvatarStore.getState().triggerProactive('game_callout', { gameCallout: callout }),
)
registerDifficultyBoostProvider(
  () => useAvatarStore.getState().sessionMood?.difficultyBoost ?? 0,
)
