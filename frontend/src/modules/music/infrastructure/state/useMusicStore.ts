import { create } from 'zustand'
import type { DJContextPayload } from '../../../avatar/domain/ConversationPort'
import { useAvatarStore } from '../../../avatar/infrastructure/state/useAvatarStore'
import { useGameStore } from '../../../game/infrastructure/state/useGameStore'
import { particleHologram } from '../../../particles/infrastructure/ParticleHologramEngine'
import {
  consumeVictoryVolumeDelta,
  readDjBoothCallState,
  readDjGestureState,
  readTwoPalmsUpState,
  setPartyZoomLocked,
} from '../../../vision/infrastructure/state/gestureBridge'
import { useVisionStore } from '../../../vision/infrastructure/state/useVisionStore'
import {
  registerDjBoothTranscriptHandler,
  useVoiceStore,
} from '../../../voice/infrastructure/state/useVoiceStore'
import { registerMusicPauseBridge } from '../../../voice/infrastructure/state/voiceImitationBridge'
import type {
  MusicControlAction,
  MusicDownloadJob,
  MusicPlaybackMode,
  MusicTrack,
} from '../../domain/MusicTypes'
import { ParticleAlbumArtEngine } from '../albumart/ParticleAlbumArtEngine'
import { WebAudioMusicEngine } from '../audio/WebAudioMusicEngine'
import { MusicApiClient } from '../http/MusicApiClient'
import { ParticleKaraokeEngine } from '../karaoke/ParticleKaraokeEngine'
import type { KaraokePreviewSnapshot } from '../karaoke/ParticleKaraokeEngine'

const api = new MusicApiClient()
const engine = new WebAudioMusicEngine()
const karaokeEngine = new ParticleKaraokeEngine()
const albumArtEngine = new ParticleAlbumArtEngine()

let initialized = false
let jobPollTimer: number | null = null
let clearJobTimer: number | null = null
let pendingMusicModeTimer: number | null = null
let gestureLoopTimer: number | null = null
let djToastTimer: number | null = null
let lyricsNoticeTimer: number | null = null
let volumeHudTimer: number | null = null
let partyExitProgressRef = 0
let gameExitProgressRef = 0
let lastPalmsAvgY: number | null = null
let djHoldDir: 'none' | 'next' | 'prev' = 'none'
let djHoldProgress = 0
let djCooldownUntil = 0
let djBoothHoldProgress = 0
let djBoothCooldownUntil = 0
let djBoothAskPollTimer: number | null = null
let djBoothSilenceTimer: number | null = null
let djBoothResponsePollTimer: number | null = null
let djBoothSessionSeq = 0
let voiceMicWasActiveBeforeMusicMode = false

// Sera DJ Role state (Modo Fiesta: coherent vibe sets, natural banter, skip rescue, hands-free booth)
const DJ_MIN_COOLDOWN_MS = 90_000
const DJ_SKIP_RESCUE_COOLDOWN_MS = 35_000
const DJ_BOOTH_SILENCE_TIMEOUT_MS = 10_000
let partyStartedAt = 0
let partyTracksPlayedTotal = 0
let djTracksSinceBanter = 0
let djNextBanterTarget = 3 + Math.floor(Math.random() * 3)
let djLastTriggerAt = 0
let recentSkipTimestamps: number[] = []
let recentSkippedTitles: string[] = []
let djCrossfadeDeferTimer: number | null = null

function clearDjBoothTimers(): void {
  if (djBoothAskPollTimer !== null) {
    window.clearTimeout(djBoothAskPollTimer)
    djBoothAskPollTimer = null
  }
  if (djBoothSilenceTimer !== null) {
    window.clearInterval(djBoothSilenceTimer)
    djBoothSilenceTimer = null
  }
  if (djBoothResponsePollTimer !== null) {
    window.clearTimeout(djBoothResponsePollTimer)
    djBoothResponsePollTimer = null
  }
}

function buildDjContext(
  state: MusicStoreState,
  extra?: Partial<DJContextPayload>,
): DJContextPayload {
  const now = Date.now()
  return {
    currentTrackTitle: state.currentTrack?.title,
    currentTrackArtist: state.currentTrack?.artist,
    currentVibe: state.currentVibe ?? undefined,
    recentTitles: state.playHistory.slice(-6).map((t) => t.title),
    skippedTitles: recentSkippedTitles.slice(-4),
    tracksPlayed: Math.max(1, partyTracksPlayedTotal),
    skipStreak: 0,
    partyDurationSec:
      partyStartedAt > 0 ? Math.max(1, Math.round((now - partyStartedAt) / 1000)) : 30,
    ...extra,
  }
}

function pickNextDjTarget(): number {
  return 3 + Math.floor(Math.random() * 3) // random 3..5 songs
}

export function getKaraokeEngine(): ParticleKaraokeEngine {
  return karaokeEngine
}

export function getAlbumArtEngine(): ParticleAlbumArtEngine {
  return albumArtEngine
}

export function getMusicPlaybackTimeMs(): number {
  return engine.getPlaybackTimeMs()
}

export function getPartyExitProgress(): number {
  return partyExitProgressRef
}

function pickRandomTrack(tracks: MusicTrack[], excludeId?: string, preferKaraoke = false): MusicTrack | null {
  if (tracks.length === 0) return null

  if (preferKaraoke) {
    const karaokePool = tracks.filter((t) => t.hasLyrics && t.id !== excludeId)
    if (karaokePool.length > 0) {
      return karaokePool[Math.floor(Math.random() * karaokePool.length)]
    }
  }

  const basePool = tracks.filter((t) => t.isBase && t.id !== excludeId)
  if (basePool.length > 0) {
    return basePool[Math.floor(Math.random() * basePool.length)]
  }
  const anyBase = tracks.filter((t) => t.isBase)
  if (anyBase.length > 0) {
    return anyBase[Math.floor(Math.random() * anyBase.length)]
  }
  const otherPool = tracks.filter((t) => t.id !== excludeId)
  if (otherPool.length > 0) {
    return otherPool[Math.floor(Math.random() * otherPool.length)]
  }
  return tracks[0]
}

let lastAcousticKey = ''

function syncDuckingFromStores(): void {
  const avatar = useAvatarStore.getState()
  const voice = useVoiceStore.getState()
  const music = useMusicStore.getState()
  const seraSpeaking = avatar.mode === 'speaking' || avatar.stream.status === 'playing'
  const userSpeaking = voice.isHearingSpeech
  const micOpen = voice.micStatus === 'active'
  const boothActive = music.djBoothPhase !== 'idle'
  const ducked = seraSpeaking || userSpeaking || boothActive

  const key = `${music.mode}|${music.volume.toFixed(4)}|${music.partyVolume.toFixed(4)}|${ducked ? 1 : 0}|${micOpen ? 1 : 0}|${music.headphonesMode ? 1 : 0}`
  if (key === lastAcousticKey) return
  lastAcousticKey = key

  engine.setAcousticState({
    mode: music.mode,
    userVolume: music.volume,
    partyVolume: music.partyVolume,
    ducked,
    micOpen,
    headphonesMode: music.headphonesMode,
  })
}

function stopJobPolling(): void {
  if (jobPollTimer !== null) {
    window.clearTimeout(jobPollTimer)
    jobPollTimer = null
  }
  if (clearJobTimer !== null) {
    window.clearTimeout(clearJobTimer)
    clearJobTimer = null
  }
}

export interface DjGestureHint {
  readonly direction: 'next' | 'prev'
  readonly progress: number
}

export type DjBoothPhase = 'idle' | 'asking' | 'listening' | 'responding'

interface MusicStoreState {
  tracks: MusicTrack[]
  playHistory: MusicTrack[]
  artistQueue: MusicTrack[]
  pendingArtistQueries: string[]
  artistRadioLabel: string | null
  currentVibe: string | null
  currentVibeLabel: string | null
  djBoothPhase: DjBoothPhase
  currentTrack: MusicTrack | null
  hasLoadedLyrics: boolean
  karaokeNextLine: string
  isPlaying: boolean
  armedForFirstGesture: boolean
  userPaused: boolean
  mode: MusicPlaybackMode
  volume: number
  partyVolume: number
  volumeHudVisible: boolean
  headphonesMode: boolean
  repeatTrack: boolean
  isDrawerOpen: boolean
  activeJob: MusicDownloadJob | null
  exitGestureProgress: number
  djGestureHint: DjGestureHint | null
  djToast: string | null
  lyricsSyncNotice: string | null
  errorMessage: string | null

  initialize: () => Promise<void>
  startAmbientNow: () => Promise<void>
  refreshLibrary: () => Promise<void>
  toggleDrawer: () => void
  closeDrawer: () => void
  clearArtistRadio: () => void
  playTrack: (
    track: MusicTrack,
    opts?: { musicMode?: boolean; crossfade?: boolean; skipHistoryPush?: boolean },
  ) => Promise<void>
  requestPlayQuery: (
    query: string,
    opts?: { musicMode?: boolean; isBase?: boolean; byArtist?: boolean },
  ) => Promise<void>
  togglePlayPause: () => Promise<void>
  playNext: (showCrossfadeToast?: boolean) => Promise<void>
  playPrevious: (showCrossfadeToast?: boolean) => Promise<void>
  stopPlayback: () => void
  setVolume: (volume: number, showHologram?: boolean) => void
  setPartyVolume: (volume: number, showHud?: boolean) => void
  toggleHeadphonesMode: () => void
  toggleRepeat: () => void
  toggleTrackBase: (trackId: string) => Promise<void>
  deleteTrack: (trackId: string) => Promise<void>
  enterMusicMode: (deferUntilSeraFinishes?: boolean, suggestedTrack?: MusicTrack) => Promise<void>
  wakeFromMusicMode: (viaGesture?: boolean) => Promise<void>
  openDjBooth: () => void
  closeDjBooth: () => void
  syncKaraokePreview: (preview: KaraokePreviewSnapshot) => void
  handleSeraPlayAction: (payload: Record<string, unknown>) => void
  handleSeraControlAction: (action: MusicControlAction, payload?: Record<string, unknown>) => void
}

function showTransientDjToast(
  message: string,
  set: (partial: Partial<MusicStoreState>) => void,
): void {
  if (djToastTimer !== null) window.clearTimeout(djToastTimer)
  set({ djToast: message })
  djToastTimer = window.setTimeout(() => {
    set({ djToast: null })
  }, 2400)
}

function startUnifiedGestureWatcher(
  set: (partial: Partial<MusicStoreState>) => void,
  get: () => MusicStoreState,
): void {
  if (gestureLoopTimer !== null) return
  let lastTick = performance.now()

  gestureLoopTimer = window.setInterval(() => {
    const now = performance.now()
    const dt = Math.min(0.1, (now - lastTick) / 1000)
    lastTick = now

    const vision = useVisionStore.getState()
    const gameHud = useGameStore.getState().hud
    const gameActive = gameHud.phase !== 'idle'
    if (vision.cameraStatus !== 'active' || !vision.gesturesEnabled) {
      if (
        partyExitProgressRef > 0 ||
        djHoldProgress > 0 ||
        djBoothHoldProgress > 0 ||
        gameExitProgressRef > 0
      ) {
        partyExitProgressRef = 0
        gameExitProgressRef = 0
        djHoldProgress = 0
        djHoldDir = 'none'
        djBoothHoldProgress = 0
        set({ exitGestureProgress: 0, djGestureHint: null })
      }
      return
    }

    // Touchless exit fallback during active mini-games: hold 🙌 (both palms up) for 1.0s
    if (gameActive) {
      if (gameHud.phase === 'playing') {
        const palms = readTwoPalmsUpState()
        if (palms.active) {
          gameExitProgressRef = Math.min(1, gameExitProgressRef + dt / 1.0)
          if (gameExitProgressRef >= 1) {
            gameExitProgressRef = 0
            useGameStore.getState().stopGame()
          }
        } else {
          gameExitProgressRef = Math.max(0, gameExitProgressRef - dt * 2.5)
        }
      } else {
        gameExitProgressRef = 0
      }
      if (partyExitProgressRef > 0 || djHoldProgress > 0 || djBoothHoldProgress > 0) {
        partyExitProgressRef = 0
        djHoldProgress = 0
        djHoldDir = 'none'
        djBoothHoldProgress = 0
        set({ exitGestureProgress: 0, djGestureHint: null })
      }
      return
    }
    gameExitProgressRef = 0

    const st = get()

    // 1. Two-palms-up exit gesture (🙌 ↑) — active during Modo Fiesta
    if (st.mode === 'music_mode') {
      const palms = readTwoPalmsUpState()
      if (palms.active) {
        const risingBoost =
          lastPalmsAvgY !== null && lastPalmsAvgY - palms.avgY > 0.004 ? 1.45 : 1.0
        lastPalmsAvgY = palms.avgY
        partyExitProgressRef = Math.min(1, partyExitProgressRef + (dt / 0.56) * risingBoost)
      } else {
        lastPalmsAvgY = null
        partyExitProgressRef = Math.max(0, partyExitProgressRef - dt * 2.4)
      }

      const roundedExit = Math.round(partyExitProgressRef * 100) / 100
      if (Math.abs(roundedExit - st.exitGestureProgress) >= 0.03 || roundedExit === 0 || roundedExit >= 1) {
        set({ exitGestureProgress: roundedExit })
      }

      if (partyExitProgressRef >= 1) {
        partyExitProgressRef = 0
        lastPalmsAvgY = null
        void st.wakeFromMusicMode(true)
        return
      }

      // 1a. Hands-Free DJ Booth gesture (🤘 Rock Horns + ✋ Open Palm held 0.35s):
      //     Summons Sera DJ to take initiative, ask what vibe/song you want, then auto-open & auto-close mic!
      const boothCall = readDjBoothCallState()
      if (boothCall && now >= djBoothCooldownUntil) {
        djBoothHoldProgress = Math.min(1, djBoothHoldProgress + dt / 0.35)
        if (djBoothHoldProgress >= 1) {
          djBoothHoldProgress = 0
          djBoothCooldownUntil = now + 2600
          if (st.djBoothPhase === 'idle') {
            st.openDjBooth()
          } else if (st.djBoothPhase === 'listening') {
            st.closeDjBooth()
          }
          return
        }
      } else if (djBoothHoldProgress > 0) {
        djBoothHoldProgress = Math.max(0, djBoothHoldProgress - dt * 3.2)
      }
    } else if (partyExitProgressRef > 0 || djBoothHoldProgress > 0) {
      partyExitProgressRef = 0
      djBoothHoldProgress = 0
      lastPalmsAvgY = null
      set({ exitGestureProgress: 0 })
    }

    // 1b. Two-hand air volume fader (✋ open palm up + ✌️ Victory V moving up/down)
    //     Works in Modo Fiesta (10%..200% BOOST) AND Modo Ambiente (8%..100%) with 3D particle meter!
    const volDelta = consumeVictoryVolumeDelta()
    if (Math.abs(volDelta) > 0.002) {
      if (st.mode === 'music_mode') {
        st.setPartyVolume(st.partyVolume + volDelta, true)
      } else {
        st.setVolume(st.volume + volDelta * 0.65, true)
      }
    }

    // 2. DJ Crossfade hand gestures (works in Modo Fiesta AND Ambiente when camera is active!):
    //    - Left open palm up + Right pinch => NEXT track with smooth 2.1s crossfade
    //    - Right open palm up + Left pinch => PREVIOUS track with smooth 2.1s crossfade
    const dj = readDjGestureState()
    if (now < djCooldownUntil || st.tracks.length === 0) {
      if (djHoldProgress > 0) {
        djHoldProgress = 0
        djHoldDir = 'none'
        set({ djGestureHint: null })
      }
      return
    }

    if (dj !== 'none') {
      if (djHoldDir !== dj) {
        djHoldDir = dj
        djHoldProgress = 0
      }
      djHoldProgress = Math.min(1, djHoldProgress + dt / 0.28)
      const roundedDj = Math.round(djHoldProgress * 100) / 100
      set({ djGestureHint: { direction: dj, progress: roundedDj } })

      if (djHoldProgress >= 1) {
        const triggered = djHoldDir
        djHoldProgress = 0
        djHoldDir = 'none'
        djCooldownUntil = now + 1550
        set({ djGestureHint: null })
        if (triggered === 'next') {
          void st.playNext(true)
        } else if (triggered === 'prev') {
          void st.playPrevious(true)
        }
      }
    } else if (djHoldProgress > 0) {
      djHoldProgress = Math.max(0, djHoldProgress - dt * 3.5)
      if (djHoldProgress <= 0.02) {
        djHoldProgress = 0
        djHoldDir = 'none'
        set({ djGestureHint: null })
      } else {
        set({ djGestureHint: { direction: djHoldDir === 'prev' ? 'prev' : 'next', progress: djHoldProgress } })
      }
    }
  }, 33)
}

export const useMusicStore = create<MusicStoreState>((set, get) => ({
  tracks: [],
  playHistory: [],
  artistQueue: [],
  pendingArtistQueries: [],
  artistRadioLabel: null,
  currentVibe: null,
  currentVibeLabel: null,
  djBoothPhase: 'idle',
  currentTrack: null,
  hasLoadedLyrics: false,
  karaokeNextLine: '',
  isPlaying: false,
  armedForFirstGesture: false,
  userPaused: false,
  mode: 'ambient',
  volume: 0.42,
  partyVolume: 1.0,
  volumeHudVisible: false,
  headphonesMode: false,
  repeatTrack: false,
  isDrawerOpen: false,
  activeJob: null,
  exitGestureProgress: 0,
  djGestureHint: null,
  djToast: null,
  lyricsSyncNotice: null,
  errorMessage: null,

  initialize: async () => {
    if (initialized) return
    initialized = true

    engine.bindCallbacks({
      onEnded: () => {
        const state = get()
        if (state.repeatTrack && state.currentTrack) {
          void state.playTrack(state.currentTrack, { crossfade: false, skipHistoryPush: true })
          return
        }
        if (state.mode === 'music_mode') {
          partyTracksPlayedTotal++
          djTracksSinceBanter++
          const now = Date.now()
          const avatar = useAvatarStore.getState()
          const seraFree =
            state.djBoothPhase === 'idle' &&
            !avatar.isRequesting &&
            avatar.mode === 'idle' &&
            avatar.stream.status === 'idle'
          const curatedSetFinished = Boolean(
            state.currentVibeLabel &&
              state.artistQueue.length > 0 &&
              state.artistQueue[state.artistQueue.length - 1]?.id === state.currentTrack?.id,
          )
          const banterDue =
            curatedSetFinished ||
            (djTracksSinceBanter >= djNextBanterTarget && now - djLastTriggerAt >= DJ_MIN_COOLDOWN_MS)
          if (seraFree && banterDue) {
            djTracksSinceBanter = 0
            djNextBanterTarget = pickNextDjTarget()
            djLastTriggerAt = now
            // Keep music flowing softly underneath while Sera DJ speaks & transitions to a fresh local vibe set
            void state.playNext(false)
            void avatar.triggerProactive('dj_banter', {
              djContext: buildDjContext(state),
            })
            return
          }
        }
        void state.playNext(false)
      },
      onPlayStateChange: (playing) => {
        set({ isPlaying: playing })
      },
      onMediaSessionAction: (action) => {
        const st = get()
        if (action === 'play') {
          if (!st.isPlaying) void st.togglePlayPause()
        } else if (action === 'pause') {
          if (st.isPlaying) void st.togglePlayPause()
        } else if (action === 'nexttrack') {
          void st.playNext(false)
        } else if (action === 'previoustrack') {
          void st.playPrevious(false)
        }
      },
    })

    useAvatarStore.subscribe(syncDuckingFromStores)
    useVoiceStore.subscribe(syncDuckingFromStores)
    syncDuckingFromStores()
    startUnifiedGestureWatcher(set, get)

    // Register hands-free DJ Booth voice handoff (🤘 + ✋):
    // Claims the user's spoken vibe/song request while mic immediately auto-closes in useVoiceStore.
    registerDjBoothTranscriptHandler((prompt) => {
      const st = get()
      if (st.mode !== 'music_mode' || st.djBoothPhase !== 'listening') {
        return false
      }
      const sessionId = ++djBoothSessionSeq
      clearDjBoothTimers()
      set({ djBoothPhase: 'responding' })
      syncDuckingFromStores()

      const djCtx = buildDjContext(st, { boothRequest: true })
      const avatar = useAvatarStore.getState()
      const startedAt = Date.now()
      let sawResponding = false
      void avatar.askSera(prompt, djCtx)

      const checkDone = () => {
        if (sessionId !== djBoothSessionSeq) return
        const cur = get()
        if (cur.mode !== 'music_mode' || cur.djBoothPhase !== 'responding') return
        const av = useAvatarStore.getState()
        if (av.isRequesting || av.stream.status === 'playing' || av.mode === 'speaking') {
          sawResponding = true
        }
        const elapsed = Date.now() - startedAt
        const finished =
          (sawResponding && !av.isRequesting && av.stream.status === 'idle' && av.mode === 'idle') ||
          elapsed >= 16_000
        if (finished) {
          djBoothResponsePollTimer = null
          set({ djBoothPhase: 'idle' })
          syncDuckingFromStores()
        } else {
          djBoothResponsePollTimer = window.setTimeout(checkDone, 180)
        }
      }
      djBoothResponsePollTimer = window.setTimeout(checkDone, 360)
      return true
    })

    await get().refreshLibrary()

    // Arm a random base instrumental track to fade in smoothly on the user's first gesture
    const initialTracks = get().tracks
    const starter = pickRandomTrack(initialTracks, undefined, false)
    if (starter && !get().currentTrack) {
      set({ currentTrack: starter, armedForFirstGesture: true })

      const unlockOnce = () => {
        window.removeEventListener('pointerdown', unlockOnce)
        window.removeEventListener('keydown', unlockOnce)
        const st = get()
        if (st.armedForFirstGesture && !st.isPlaying && !st.userPaused && st.currentTrack) {
          set({ armedForFirstGesture: false })
          void st.playTrack(st.currentTrack, { crossfade: false, skipHistoryPush: true })
        }
      }
      window.addEventListener('pointerdown', unlockOnce, { passive: true })
      window.addEventListener('keydown', unlockOnce, { passive: true })
    }
  },

  startAmbientNow: async () => {
    await get().initialize()
    const st = get()
    if (st.isPlaying) return
    const target = st.currentTrack ?? pickRandomTrack(st.tracks, undefined, false)
    if (!target) return
    set({ armedForFirstGesture: false, userPaused: false })
    await st.playTrack(target, { crossfade: false, skipHistoryPush: true })
  },

  refreshLibrary: async () => {
    try {
      const data = await api.fetchLibrary()
      set({ tracks: data.tracks ?? [], errorMessage: null })
    } catch (err) {
      set({
        errorMessage: err instanceof Error ? err.message : 'No se pudo cargar la biblioteca.',
      })
    }
  },

  toggleDrawer: () => set((s) => ({ isDrawerOpen: !s.isDrawerOpen })),
  closeDrawer: () => set({ isDrawerOpen: false }),
  clearArtistRadio: () =>
    set({
      artistQueue: [],
      pendingArtistQueries: [],
      artistRadioLabel: null,
      currentVibeLabel: null,
    }),

  syncKaraokePreview: (preview) => {
    if (get().karaokeNextLine !== preview.nextLine) {
      set({ karaokeNextLine: preview.nextLine })
    }
  },

  playTrack: async (track, opts) => {
    const prev = get().currentTrack
    const nextHistory =
      !opts?.skipHistoryPush && prev && prev.id !== track.id
        ? [...get().playHistory, prev].slice(-25)
        : get().playHistory

    karaokeEngine.setLyrics(null)
    void albumArtEngine.loadCoverForTrack(track.id)
    set({
      currentTrack: track,
      playHistory: nextHistory,
      hasLoadedLyrics: false,
      karaokeNextLine: '',
      armedForFirstGesture: false,
      userPaused: false,
      errorMessage: null,
    })

    // Load synced lyrics immediately if cached (~10ms local JSON), or auto-watch progressive sync for local downloads!
    if (track.hasLyrics) {
      void api.fetchLyrics(track.id).then((lyrics) => {
        if (get().currentTrack?.id === track.id && lyrics && lyrics.lines.length > 0) {
          karaokeEngine.setLyrics(lyrics)
          set({
            hasLoadedLyrics: true,
            karaokeNextLine: lyrics.lines[0]?.text ?? '',
          })
        }
      })
    } else if (!track.isBase && track.source !== 'spotify_local') {
      watchLyricsSyncForTrack(track, set, get)
    }

    if (opts?.musicMode) {
      await get().enterMusicMode(true)
    }

    const ok = await engine.playTrack(track, api.streamUrl(track.id), opts?.crossfade ?? true)
    if (!ok) {
      set({
        armedForFirstGesture: true,
        isPlaying: false,
      })
    }
    syncDuckingFromStores()
  },

  requestPlayQuery: async (rawQuery, opts) => {
    const query = rawQuery.trim()
    if (!query) return
    set({ errorMessage: null })

    try {
      const res = await api.requestPlay(query, opts)
      if (res.queue && res.queue.length > 0 && res.artistLabel) {
        set({
          artistQueue: [...res.queue],
          pendingArtistQueries: [],
          artistRadioLabel: res.artistLabel,
        })
      }
      if (res.track) {
        await get().refreshLibrary()
        await get().playTrack(res.track, { musicMode: res.musicMode })
        return
      }
      if (res.job) {
        trackDownloadJob(res.job, set, get)
      }
    } catch (err) {
      set({
        errorMessage: err instanceof Error ? err.message : 'Error solicitando la música.',
      })
    }
  },

  togglePlayPause: async () => {
    const st = get()
    set({ armedForFirstGesture: false })

    if (st.isPlaying) {
      set({ userPaused: true })
      engine.pause(280)
      return
    }

    set({ userPaused: false })
    if (st.currentTrack) {
      const resumed = await engine.resume()
      if (!resumed) {
        await st.playTrack(st.currentTrack, { crossfade: false, skipHistoryPush: true })
      }
      return
    }

    const next = pickRandomTrack(st.tracks, undefined, st.mode === 'music_mode')
    if (next) {
      await st.playTrack(next, { crossfade: false, skipHistoryPush: true })
    }
  },

  playNext: async (showCrossfadeToast = false) => {
    const st = get()

    // If an Artist Radio or curated DJ Vibe Set is active, let the user skip freely through the list
    // without 2-skip interruptions (they can call Sera anytime via 🤘 + ✋ to end/replace the list!).
    if (st.artistRadioLabel) {
      const curIdx = st.artistQueue.findIndex((t) => t.id === st.currentTrack?.id)
      if (curIdx >= 0 && curIdx + 1 < st.artistQueue.length) {
        const nextArtistTrack = st.artistQueue[curIdx + 1]
        if (showCrossfadeToast) {
          showTransientDjToast(`Crossfade (${st.artistRadioLabel}) → ${nextArtistTrack.title}`, set)
          particleHologram.showSkip('next', nextArtistTrack.title)
        }
        await st.playTrack(nextArtistTrack, { crossfade: true })
        return
      }

      if (st.pendingArtistQueries.length > 0) {
        const [nextQuery, ...restQueries] = st.pendingArtistQueries
        set({ pendingArtistQueries: restQueries })
        if (showCrossfadeToast) {
          showTransientDjToast(`Preparando siguiente de ${st.artistRadioLabel}…`, set)
          particleHologram.showSkip('next', st.artistRadioLabel)
        }
        await st.requestPlayQuery(nextQuery, { musicMode: st.mode === 'music_mode' })
        return
      }

      if (st.artistQueue.length > 1 && !st.currentVibeLabel) {
        const wrapped = st.artistQueue[0].id === st.currentTrack?.id ? st.artistQueue[1] : st.artistQueue[0]
        if (showCrossfadeToast) {
          showTransientDjToast(`Crossfade (${st.artistRadioLabel}) → ${wrapped.title}`, set)
          particleHologram.showSkip('next', wrapped.title)
        }
        await st.playTrack(wrapped, { crossfade: true })
        return
      }
    }

    const next = pickRandomTrack(st.tracks, st.currentTrack?.id, st.mode === 'music_mode')
    if (!next) return
    if (showCrossfadeToast) {
      showTransientDjToast(`Crossfade siguiente → ${next.title}`, set)
      particleHologram.showSkip('next', next.title)
      maybeTriggerDjSkipRescue(st, st.currentTrack?.title)
    }
    await st.playTrack(next, { crossfade: true })
  },

  playPrevious: async (showCrossfadeToast = false) => {
    const st = get()
    const history = st.playHistory
    let prevTrack: MusicTrack | null = null
    if (history.length > 0) {
      prevTrack = history[history.length - 1]
      set({ playHistory: history.slice(0, -1) })
    } else if (st.tracks.length > 1) {
      const idx = st.tracks.findIndex((t) => t.id === st.currentTrack?.id)
      const prevIdx = idx > 0 ? idx - 1 : st.tracks.length - 1
      prevTrack = st.tracks[prevIdx]
    }
    if (!prevTrack) return
    if (showCrossfadeToast) {
      showTransientDjToast(`Crossfade anterior ← ${prevTrack.title}`, set)
      particleHologram.showSkip('prev', prevTrack.title)
      if (!st.artistRadioLabel) {
        maybeTriggerDjSkipRescue(st, st.currentTrack?.title)
      }
    }
    await st.playTrack(prevTrack, { crossfade: true, skipHistoryPush: true })
  },

  stopPlayback: () => {
    if (get().mode === 'music_mode') {
      void get().wakeFromMusicMode(false)
    }
    karaokeEngine.setLyrics(null)
    albumArtEngine.clear()
    set({
      userPaused: true,
      armedForFirstGesture: false,
      isPlaying: false,
      hasLoadedLyrics: false,
      karaokeNextLine: '',
    })
    engine.stop()
  },

  setVolume: (volume, showHologram = false) => {
    const clamped = Math.max(0.05, Math.min(1.0, volume))
    set({ volume: clamped })
    if (showHologram) {
      particleHologram.showVolume(Math.round(clamped * 100))
    }
    syncDuckingFromStores()
  },

  setPartyVolume: (volume, showHud = false) => {
    const clamped = Math.max(0.1, Math.min(2.0, volume))
    set({ partyVolume: clamped, ...(showHud ? { volumeHudVisible: true } : {}) })
    if (showHud) {
      particleHologram.showVolume(Math.round(clamped * 100))
      if (volumeHudTimer !== null) window.clearTimeout(volumeHudTimer)
      volumeHudTimer = window.setTimeout(() => {
        set({ volumeHudVisible: false })
      }, 1350)
    }
    syncDuckingFromStores()
  },

  toggleHeadphonesMode: () => {
    set((s) => ({ headphonesMode: !s.headphonesMode }))
    syncDuckingFromStores()
  },

  toggleRepeat: () => set((s) => ({ repeatTrack: !s.repeatTrack })),

  toggleTrackBase: async (trackId) => {
    const target = get().tracks.find((t) => t.id === trackId)
    if (!target || target.source === 'spotify_local') return
    try {
      const updated = await api.setBaseTrack(trackId, !target.isBase)
      set((s) => ({
        tracks: s.tracks.map((t) => (t.id === updated.id ? updated : t)),
        currentTrack: s.currentTrack?.id === updated.id ? updated : s.currentTrack,
      }))
    } catch (err) {
      set({
        errorMessage: err instanceof Error ? err.message : 'No se pudo actualizar la pista.',
      })
    }
  },

  deleteTrack: async (trackId) => {
    const target = get().tracks.find((t) => t.id === trackId)
    if (target?.source === 'spotify_local') return
    cancelLyricsWatcher(trackId)
    try {
      await api.deleteTrack(trackId)
      const wasCurrent = get().currentTrack?.id === trackId
      set((s) => ({
        tracks: s.tracks.filter((t) => t.id !== trackId),
        currentTrack: wasCurrent ? null : s.currentTrack,
      }))
      if (wasCurrent) {
        engine.stop()
      }
    } catch (err) {
      set({
        errorMessage: err instanceof Error ? err.message : 'No se pudo eliminar la pista.',
      })
    }
  },

  enterMusicMode: async (deferUntilSeraFinishes = false, suggestedTrack?: MusicTrack) => {
    if (pendingMusicModeTimer !== null) {
      window.clearTimeout(pendingMusicModeTimer)
      pendingMusicModeTimer = null
    }

    const activateNow = async () => {
      const voiceState = useVoiceStore.getState()
      if (get().mode !== 'music_mode') {
        voiceMicWasActiveBeforeMusicMode =
          voiceState.micStatus === 'active' || voiceState.micStatus === 'requesting'
        partyStartedAt = Date.now()
        partyTracksPlayedTotal = 1
        djTracksSinceBanter = 0
        djNextBanterTarget = pickNextDjTarget()
        recentSkipTimestamps = []
        recentSkippedTitles = []
      }
      voiceState.setMusicModePaused(true)

      setPartyZoomLocked(true)
      djBoothHoldProgress = 0
      set({
        mode: 'music_mode',
        exitGestureProgress: 0,
        djBoothPhase: 'idle',
      })
      syncDuckingFromStores()

      // Silently activate camera gestures for 🙌 exit and ✋+🤏 DJ crossfades
      const vision = useVisionStore.getState()
      if (!vision.gesturesEnabled) {
        vision.toggleGestures()
      }
      if (vision.cameraStatus !== 'active' && vision.cameraStatus !== 'requesting') {
        void vision.requestCamera()
      }

      const st = get()
      const currentIsAmbientBase = st.currentTrack?.isBase && !st.currentTrack.hasLyrics
      if (!st.isPlaying || (suggestedTrack && currentIsAmbientBase)) {
        const chosen =
          suggestedTrack ??
          (currentIsAmbientBase
            ? pickRandomTrack(st.tracks, st.currentTrack?.id, true)
            : st.currentTrack ?? pickRandomTrack(st.tracks, undefined, true))
        if (chosen) {
          if (chosen.id === st.currentTrack?.id && !st.isPlaying) {
            const resumed = await engine.resume()
            if (!resumed) {
              await st.playTrack(chosen, { crossfade: false, skipHistoryPush: true })
            }
          } else {
            await st.playTrack(chosen, { crossfade: true })
          }
        }
      }
    }

    if (deferUntilSeraFinishes) {
      const avatar = useAvatarStore.getState()
      const seraBusy = avatar.isRequesting || avatar.stream.status === 'playing' || avatar.mode === 'speaking'
      if (seraBusy) {
        const deadline = Date.now() + 4800
        const waitLoop = () => {
          const av = useAvatarStore.getState()
          const stillSpeaking = av.isRequesting || av.stream.status === 'playing' || av.mode === 'speaking'
          if (!stillSpeaking || Date.now() >= deadline) {
            pendingMusicModeTimer = null
            void activateNow()
          } else {
            pendingMusicModeTimer = window.setTimeout(waitLoop, 220)
          }
        }
        pendingMusicModeTimer = window.setTimeout(waitLoop, 260)
        return
      }
    }

    await activateNow()
  },

  wakeFromMusicMode: async (viaGesture = false) => {
    get().closeDjBooth()
    if (pendingMusicModeTimer !== null) {
      window.clearTimeout(pendingMusicModeTimer)
      pendingMusicModeTimer = null
    }
    if (djCrossfadeDeferTimer !== null) {
      window.clearTimeout(djCrossfadeDeferTimer)
      djCrossfadeDeferTimer = null
    }
    partyExitProgressRef = 0
    djBoothHoldProgress = 0
    lastPalmsAvgY = null
    setPartyZoomLocked(false)

    if (get().isPlaying) {
      engine.pause(300)
    }
    engine.playWakeChime()

    set({
      mode: 'ambient',
      exitGestureProgress: 0,
      djBoothPhase: 'idle',
      volumeHudVisible: false,
      userPaused: true,
    })
    syncDuckingFromStores()

    const voice = useVoiceStore.getState()
    voice.setMusicModePaused(false)
    if (viaGesture || voiceMicWasActiveBeforeMusicMode) {
      voiceMicWasActiveBeforeMusicMode = false
      window.setTimeout(() => {
        void useVoiceStore.getState().startMic()
      }, 240)
    }
  },

  openDjBooth: () => {
    const st = get()
    if (st.mode !== 'music_mode' || st.djBoothPhase !== 'idle') return

    const sessionId = ++djBoothSessionSeq
    clearDjBoothTimers()
    engine.playWakeChime()
    set({ djBoothPhase: 'asking' })
    syncDuckingFromStores()

    // Pre-warm hardware microphone + WebSocket immediately while keeping PCM frames muted until Sera
    // finishes her short prompt -> 0ms startup lag and 0% echo when it's your turn to speak!
    const initVoice = useVoiceStore.getState()
    initVoice.setMusicModePaused(false)
    initVoice.setDirectBoothState(false, true)
    void initVoice.startMic()

    const avatar = useAvatarStore.getState()
    const startedAt = Date.now()
    let sawAsking = false
    void avatar.triggerProactive('dj_listen_prompt', {
      djContext: buildDjContext(st),
    })

    const waitForPromptEnd = () => {
      if (sessionId !== djBoothSessionSeq) return
      const cur = get()
      if (cur.mode !== 'music_mode' || cur.djBoothPhase !== 'asking') return

      const av = useAvatarStore.getState()
      if (av.stream.status === 'playing' || av.mode === 'speaking') {
        sawAsking = true
      }
      const elapsed = Date.now() - startedAt
      const promptDone =
        (sawAsking && !av.isRequesting && av.stream.status === 'idle' && av.mode === 'idle') ||
        (!av.isRequesting && av.stream.status === 'idle' && elapsed >= 1800) ||
        elapsed >= 6500

      if (!promptDone) {
        djBoothAskPollTimer = window.setTimeout(waitForPromptEnd, 110)
        return
      }

      // Brief 80ms reverb settle -> unmute pre-warmed mic in Direct Booth mode (bypasses JEV gate!)
      djBoothAskPollTimer = window.setTimeout(() => {
        if (sessionId !== djBoothSessionSeq) return
        const latest = get()
        if (latest.mode !== 'music_mode' || latest.djBoothPhase !== 'asking') return

        djBoothAskPollTimer = null
        set({ djBoothPhase: 'listening' })
        syncDuckingFromStores()

        const voice = useVoiceStore.getState()
        voice.setMusicModePaused(false)
        if (voice.micStatus !== 'active' && voice.micStatus !== 'requesting') {
          void voice.startMic()
        }
        voice.setDirectBoothState(true, false)
        engine.playBoothReadyChime()

        let lastVoiceActivityAt = Date.now()
        djBoothSilenceTimer = window.setInterval(() => {
          if (sessionId !== djBoothSessionSeq || get().djBoothPhase !== 'listening') {
            if (djBoothSilenceTimer !== null) {
              window.clearInterval(djBoothSilenceTimer)
              djBoothSilenceTimer = null
            }
            return
          }
          const v = useVoiceStore.getState()
          if (v.isHearingSpeech || v.waitingMore || v.liveTranscript.trim().length > 0) {
            lastVoiceActivityAt = Date.now()
          } else if (Date.now() - lastVoiceActivityAt >= DJ_BOOTH_SILENCE_TIMEOUT_MS) {
            get().closeDjBooth()
          }
        }, 450)
      }, 80)
    }

    djBoothAskPollTimer = window.setTimeout(waitForPromptEnd, 180)
  },

  closeDjBooth: () => {
    djBoothSessionSeq++
    clearDjBoothTimers()
    const st = get()
    if (st.djBoothPhase === 'idle') return

    set({ djBoothPhase: 'idle' })
    const voice = useVoiceStore.getState()
    voice.setDirectBoothState(false, false)
    if (st.mode === 'music_mode') {
      voice.stopMic()
      voice.setMusicModePaused(true)
    }
    syncDuckingFromStores()
  },

  handleSeraPlayAction: (payload) => {
    const musicMode = payload.musicMode === true
    const rawTrack = payload.track as MusicTrack | undefined
    const rawJob = payload.job as MusicDownloadJob | undefined
    const rawQueue = payload.queue as MusicTrack[] | undefined
    const artistLabel =
      typeof payload.artistLabel === 'string' && payload.artistLabel.trim()
        ? payload.artistLabel.trim()
        : null
    const vibeKey =
      typeof payload.vibeKey === 'string' && payload.vibeKey.trim()
        ? payload.vibeKey.trim()
        : null
    const vibeLabel =
      typeof payload.vibeLabel === 'string' && payload.vibeLabel.trim()
        ? payload.vibeLabel.trim()
        : null
    const isDjSet = payload.isDjSet === true
    const queueLabel = artistLabel ?? vibeLabel

    if (rawQueue && rawQueue.length > 0 && queueLabel) {
      set({
        artistQueue: [...rawQueue],
        pendingArtistQueries: [],
        artistRadioLabel: queueLabel,
        ...(vibeKey ? { currentVibe: vibeKey } : {}),
        currentVibeLabel: isDjSet ? vibeLabel : null,
      })
      if (isDjSet) {
        djTracksSinceBanter = 0
        djNextBanterTarget = Math.max(3, rawQueue.length)
      }
    } else if (!queueLabel && rawTrack) {
      // Explicit specific song clears any unrelated artist/set filter
      set({
        artistQueue: [],
        pendingArtistQueries: [],
        artistRadioLabel: null,
        currentVibeLabel: null,
        ...(vibeKey ? { currentVibe: vibeKey } : {}),
      })
    }

    if (rawTrack && rawTrack.id) {
      void get().refreshLibrary()
      // If Sera DJ is currently speaking inside active Modo Fiesta, cue the 2.1s crossfade right as
      // her DJ intro finishes so it drops cleanly like a live club booth!
      const alreadyInParty = get().mode === 'music_mode'
      const avatar = useAvatarStore.getState()
      const seraTalking = avatar.isRequesting || avatar.stream.status === 'playing' || avatar.mode === 'speaking'
      if (alreadyInParty && seraTalking) {
        if (djCrossfadeDeferTimer !== null) {
          window.clearTimeout(djCrossfadeDeferTimer)
        }
        const deadline = Date.now() + 4500
        const waitAndDrop = () => {
          const av = useAvatarStore.getState()
          const stillTalking = av.isRequesting || av.stream.status === 'playing' || av.mode === 'speaking'
          if (!stillTalking || Date.now() >= deadline) {
            djCrossfadeDeferTimer = null
            particleHologram.showSkip('next', rawTrack.title)
            void get().playTrack(rawTrack, { musicMode: true, crossfade: true })
          } else {
            djCrossfadeDeferTimer = window.setTimeout(waitAndDrop, 220)
          }
        }
        djCrossfadeDeferTimer = window.setTimeout(waitAndDrop, 350)
        return
      }
      void get().playTrack(rawTrack, { musicMode })
      return
    }
    if (rawJob && rawJob.id) {
      trackDownloadJob({ ...rawJob, musicMode, artistLabel: artistLabel ?? rawJob.artistLabel }, set, get)
    }
  },

  handleSeraControlAction: (action, payload) => {
    const st = get()
    switch (action) {
      case 'pause':
        if (st.isPlaying) {
          set({ userPaused: true })
          engine.pause(280)
        }
        break
      case 'resume':
        if (!st.isPlaying) {
          void st.togglePlayPause()
        }
        break
      case 'next':
        void st.playNext(true)
        break
      case 'previous':
        void st.playPrevious(true)
        break
      case 'stop':
        st.stopPlayback()
        break
      case 'volume_up':
        if (st.mode === 'music_mode') {
          st.setPartyVolume(st.partyVolume + 0.25, true)
        } else {
          st.setVolume(st.volume + 0.16, true)
        }
        break
      case 'volume_down':
        if (st.mode === 'music_mode') {
          st.setPartyVolume(st.partyVolume - 0.25, true)
        } else {
          st.setVolume(st.volume - 0.16, true)
        }
        break
      case 'enter_music_mode': {
        const suggested = payload?.suggestedTrack as MusicTrack | undefined
        void st.enterMusicMode(true, suggested)
        break
      }
      case 'exit_music_mode':
        void st.wakeFromMusicMode(false)
        break
      case 'toggle_base':
        if (st.currentTrack) {
          void st.toggleTrackBase(st.currentTrack.id)
        }
        break
    }
  },
}))

function maybeTriggerDjSkipRescue(state: MusicStoreState, skippedTitle?: string): void {
  if (state.mode !== 'music_mode' || state.djBoothPhase !== 'idle') return
  const now = Date.now()
  if (skippedTitle) {
    recentSkippedTitles = [...recentSkippedTitles.filter((t) => t !== skippedTitle), skippedTitle].slice(-6)
  }
  recentSkipTimestamps = [...recentSkipTimestamps.filter((ts) => now - ts <= 25_000), now]
  if (recentSkipTimestamps.length < 2) return
  if (now - djLastTriggerAt < DJ_SKIP_RESCUE_COOLDOWN_MS) return
  if (partyStartedAt > 0 && now - partyStartedAt < 12_000) return

  const avatar = useAvatarStore.getState()
  if (avatar.isRequesting || avatar.mode !== 'idle' || avatar.stream.status !== 'idle') return

  const skipStreak = recentSkipTimestamps.length
  recentSkipTimestamps = []
  djLastTriggerAt = now
  djTracksSinceBanter = 0
  djNextBanterTarget = pickNextDjTarget()

  void avatar.triggerProactive('dj_skip_rescue', {
    djContext: buildDjContext(state, { skipStreak }),
  })
}

const activeLyricsWatchers = new Set<string>()
const lyricsWatcherTimers = new Map<string, number>()
let jobPollSeq = 0

function cancelLyricsWatcher(trackId: string): void {
  activeLyricsWatchers.delete(trackId)
  const timer = lyricsWatcherTimers.get(trackId)
  if (timer !== undefined) {
    window.clearTimeout(timer)
    lyricsWatcherTimers.delete(trackId)
  }
}

function watchLyricsSyncForTrack(
  track: MusicTrack,
  set: (partial: Partial<MusicStoreState>) => void,
  get: () => MusicStoreState,
): void {
  if (track.hasLyrics || track.isBase || track.source === 'spotify_local') return
  if (activeLyricsWatchers.has(track.id)) return
  activeLyricsWatchers.add(track.id)

  set({ lyricsSyncNotice: `Sincronizando letra de «${track.title}»…` })
  let attempts = 0
  let consecutiveErrors = 0
  let lastLoadedLines = 0
  const maxAttempts = 95

  const scheduleCheck = (delayMs: number) => {
    if (!activeLyricsWatchers.has(track.id)) return
    const timer = window.setTimeout(() => {
      lyricsWatcherTimers.delete(track.id)
      void check()
    }, delayMs)
    lyricsWatcherTimers.set(track.id, timer)
  }

  const check = async () => {
    if (!activeLyricsWatchers.has(track.id)) return
    attempts++
    try {
      const status = await api.fetchLyricsStatus(track.id)
      consecutiveErrors = 0
      if (!activeLyricsWatchers.has(track.id)) return
      if (!status || status.status === 'unavailable' || attempts >= maxAttempts) {
        cancelLyricsWatcher(track.id)
        set({ lyricsSyncNotice: null })
        return
      }

      // Progressive 30s-window hot-load while Whisper aligns the rest of the song!
      if (status.status === 'aligning' && (status.linesCount ?? 0) > lastLoadedLines) {
        const partial = await api.fetchLyrics(track.id)
        if (!activeLyricsWatchers.has(track.id)) return
        if (partial && partial.lines.length > lastLoadedLines) {
          lastLoadedLines = partial.lines.length
          if (get().currentTrack?.id === track.id) {
            karaokeEngine.updateLyricsIncremental(partial)
            set({
              hasLoadedLyrics: true,
              karaokeNextLine: partial.lines[0]?.text ?? '',
            })
          }
        }
      }

      if (status.status === 'ready') {
        cancelLyricsWatcher(track.id)
        await get().refreshLibrary()
        // Hot-load final complete lyrics into 3D Particle Karaoke without flickering!
        if (get().currentTrack?.id === track.id) {
          const lrc = await api.fetchLyrics(track.id)
          if (lrc && lrc.lines.length > 0 && get().currentTrack?.id === track.id) {
            karaokeEngine.updateLyricsIncremental(lrc)
            set({
              hasLoadedLyrics: true,
              karaokeNextLine: lrc.lines[0]?.text ?? '',
            })
          }
        }

        if (lyricsNoticeTimer !== null) window.clearTimeout(lyricsNoticeTimer)
        set({ lyricsSyncNotice: `Letra lista · Karaoke 3D (${track.title})` })
        lyricsNoticeTimer = window.setTimeout(() => {
          set({ lyricsSyncNotice: null })
        }, 3600)

        // In Ambiente mode (not Modo Fiesta), let Sera enthusiastically announce the new karaoke lyrics!
        if (get().mode !== 'music_mode') {
          void useAvatarStore.getState().triggerProactive('lyrics_ready', track.title)
        }
        return
      }

      scheduleCheck(1100)
    } catch {
      consecutiveErrors++
      if (consecutiveErrors >= 5 || attempts >= maxAttempts) {
        cancelLyricsWatcher(track.id)
        set({ lyricsSyncNotice: null })
        return
      }
      scheduleCheck(1800)
    }
  }

  scheduleCheck(900)
}

function trackDownloadJob(
  initialJob: MusicDownloadJob,
  set: (partial: Partial<MusicStoreState>) => void,
  get: () => MusicStoreState,
): void {
  stopJobPolling()
  const seq = ++jobPollSeq
  let consecutiveErrors = 0
  set({ activeJob: initialJob, errorMessage: null })
  particleHologram.showDownloadProgress(initialJob.percent, initialJob.title || initialJob.query)

  const poll = async () => {
    if (seq !== jobPollSeq) return
    try {
      const latest = await api.fetchJob(initialJob.id)
      if (seq !== jobPollSeq) return
      consecutiveErrors = 0
      set({ activeJob: latest })
      if (latest.status !== 'error') {
        particleHologram.showDownloadProgress(latest.percent, latest.title || latest.query)
      }

      if (latest.status === 'ready' && latest.track) {
        stopJobPolling()
        await get().refreshLibrary()
        const artistLbl = latest.artistLabel || initialJob.artistLabel
        if (artistLbl) {
          const existingQ = get().artistQueue.filter((t) => t.id !== latest.track!.id)
          set({
            artistRadioLabel: artistLbl,
            artistQueue: [...existingQ, latest.track],
            ...(latest.pendingArtistQueries && latest.pendingArtistQueries.length > 0
              ? { pendingArtistQueries: [...latest.pendingArtistQueries] }
              : {}),
          })
        }
        await get().playTrack(latest.track, { musicMode: latest.musicMode || initialJob.musicMode })
        watchLyricsSyncForTrack(latest.track, set, get)
        clearJobTimer = window.setTimeout(() => {
          if (get().activeJob?.id === latest.id) {
            set({ activeJob: null })
          }
        }, 2200)
        return
      }

      if (latest.status === 'error') {
        stopJobPolling()
        particleHologram.dismiss()
        clearJobTimer = window.setTimeout(() => {
          if (get().activeJob?.id === latest.id) {
            set({ activeJob: null })
          }
        }, 4500)
        return
      }

      jobPollTimer = window.setTimeout(() => {
        void poll()
      }, 450)
    } catch (err) {
      if (seq !== jobPollSeq) return
      consecutiveErrors++
      const isNotFound = err instanceof Error && err.message.includes('404')
      if (isNotFound || consecutiveErrors >= 8) {
        stopJobPolling()
        particleHologram.dismiss()
        set({
          activeJob: null,
          errorMessage: 'Se perdió el seguimiento de la descarga.',
        })
        return
      }
      jobPollTimer = window.setTimeout(() => {
        void poll()
      }, Math.min(3000, 900 * consecutiveErrors))
    }
  }

  jobPollTimer = window.setTimeout(() => {
    void poll()
  }, 400)
}

registerMusicPauseBridge({
  isPlaying: () => useMusicStore.getState().isPlaying,
  pause: () => useMusicStore.getState().handleSeraControlAction('pause'),
  resume: () => useMusicStore.getState().handleSeraControlAction('resume'),
})
