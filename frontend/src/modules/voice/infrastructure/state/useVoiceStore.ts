import { create } from 'zustand'
import { useAvatarStore } from '../../../avatar/infrastructure/state/useAvatarStore'
import { particleHologram } from '../../../particles/infrastructure/ParticleHologramEngine'
import type { MicStatus, TurnVerdictEvent } from '../../domain/VoiceSessionState'
import { BrowserPcmMicAdapter } from '../audio/BrowserPcmMicAdapter'
import { VoiceWebSocketAdapter } from '../ws/VoiceWebSocketAdapter'
import {
  pauseMusicIfPlayingForImitation,
  registerVoiceImitationStarter,
  resumeMusicAfterImitation,
} from './voiceImitationBridge'

const micAdapter = new BrowserPcmMicAdapter()
const wsAdapter = new VoiceWebSocketAdapter()

let avatarUnsubscribe: (() => void) | null = null
let djBoothTranscriptHandler: ((transcript: string) => boolean) | null = null
let clearSentTranscriptTimer: number | null = null
let bargeInAskTimer: number | null = null
let startMicSeq = 0
let activeImitationSeq = 0

interface ImitationCaptureBuffer {
  chunks: Int16Array[]
  totalSamples: number
  latestLevel: number
}

let imitationCapture: ImitationCaptureBuffer | null = null
let countdownAudioCtx: AudioContext | null = null

function getCountdownAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  if (countdownAudioCtx && countdownAudioCtx.state !== 'closed') {
    if (countdownAudioCtx.state === 'suspended') {
      void countdownAudioCtx.resume().catch(() => {})
    }
    return countdownAudioCtx
  }
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
  if (!AudioCtx) return null
  countdownAudioCtx = new AudioCtx()
  return countdownAudioCtx
}

function playCountdownTone(startFreq: number, endFreq: number, durationSec: number, gainPeak: number): void {
  try {
    const ctx = getCountdownAudioContext()
    if (!ctx) return
    const now = ctx.currentTime
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(startFreq, now)
    if (endFreq !== startFreq) {
      osc.frequency.exponentialRampToValueAtTime(endFreq, now + durationSec * 0.65)
    }
    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.018)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.onended = () => {
      osc.disconnect()
      gain.disconnect()
    }
    osc.start(now)
    osc.stop(now + durationSec + 0.03)
  } catch {
    // Audio feedback cue is best-effort only
  }
}

function encodeInt16ChunksToBase64(chunks: readonly Int16Array[], totalSamples: number): string {
  const merged = new Int16Array(totalSamples)
  let offset = 0
  for (const ch of chunks) {
    merged.set(ch, offset)
    offset += ch.length
  }
  const bytes = new Uint8Array(merged.buffer)
  let binary = ''
  const blockSize = 0x8000
  for (let i = 0; i < bytes.length; i += blockSize) {
    const slice = bytes.subarray(i, Math.min(i + blockSize, bytes.length))
    binary += String.fromCharCode(...slice)
  }
  return window.btoa(binary)
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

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
  lastSentTranscript: string
  lastSentAt: number
  lastVerdict: TurnVerdictEvent | null
  errorMessage: string | null
  musicModePaused: boolean
  directBoothMode: boolean
  boothInputMuted: boolean
  isRecordingImitation: boolean
  setMusicModePaused: (paused: boolean) => void
  setDirectBoothState: (directBooth: boolean, inputMuted: boolean) => void
  recordVoiceSample: (
    durationMs: number,
    onTick: (remainingSec: number, progress01: number, micLevel: number) => void,
  ) => Promise<{ pcm16Base64: string; sampleRate: number }>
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
  lastSentTranscript: '',
  lastSentAt: 0,
  lastVerdict: null,
  errorMessage: null,
  musicModePaused: false,
  directBoothMode: false,
  boothInputMuted: false,
  isRecordingImitation: false,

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
    const seq = ++startMicSeq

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
          if (seq !== startMicSeq) return
          set({ wsConnected: true, errorMessage: null })
          wsAdapter.sendAssistantState(readAssistantVoiceContext(get().directBoothMode))
        },
        onClose: () => {
          if (seq !== startMicSeq) return
          set({ wsConnected: false, isHearingSpeech: false })
        },
        onSpeechStart: () => {
          if (seq !== startMicSeq || get().boothInputMuted) return
          const av = useAvatarStore.getState()
          const seraSpeaking = av.mode === 'speaking' || av.stream.status === 'playing'
          if (seraSpeaking && !get().directBoothMode) return
          set({ isHearingSpeech: true, waitingMore: false })
        },
        onPartial: (text) => {
          if (seq !== startMicSeq || get().boothInputMuted) return
          set({ liveTranscript: text, isHearingSpeech: true })
        },
        onVerdict: (verdict) => {
          if (seq !== startMicSeq) return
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
          if (clearSentTranscriptTimer !== null) {
            window.clearTimeout(clearSentTranscriptTimer)
          }
          const sentAt = Date.now()
          set({ lastSentTranscript: prompt, lastSentAt: sentAt })
          clearSentTranscriptTimer = window.setTimeout(() => {
            if (get().lastSentAt === sentAt) {
              set({ lastSentTranscript: '' })
            }
            clearSentTranscriptTimer = null
          }, 2000)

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
            if (bargeInAskTimer !== null) {
              window.clearTimeout(bargeInAskTimer)
            }
            bargeInAskTimer = window.setTimeout(() => {
              bargeInAskTimer = null
              if (seq === startMicSeq && !get().musicModePaused) {
                void useAvatarStore.getState().askSera(prompt)
              }
            }, 30)
          } else {
            void avatar.askSera(prompt)
          }
        },
        onError: (message) => {
          if (seq !== startMicSeq) return
          set({ errorMessage: message })
        },
      })

      await micAdapter.start(
        (pcm16Buffer) => {
          if (seq !== startMicSeq) return
          if (imitationCapture) {
            const copy = new Int16Array(pcm16Buffer.slice(0))
            imitationCapture.chunks.push(copy)
            imitationCapture.totalSamples += copy.length
            let sumSq = 0
            for (let i = 0; i < copy.length; i++) {
              const s = copy[i] / 32768
              sumSq += s * s
            }
            const rms = Math.sqrt(sumSq / Math.max(1, copy.length))
            imitationCapture.latestLevel = Math.min(1, rms * 8.5)
            return
          }
          if (get().boothInputMuted || useAvatarStore.getState().voiceImitationPhase === 'cloning') return
          wsAdapter.sendAudioFrame(pcm16Buffer)
        },
        () => {
          if (seq === startMicSeq) {
            get().stopMic()
          }
        },
      )

      // If stopMic() was called while awaiting getUserMedia/worklet, abort cleanly without leaking state
      if (seq !== startMicSeq) {
        micAdapter.stop()
        wsAdapter.disconnect()
        return
      }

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
      if (seq !== startMicSeq) return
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
    startMicSeq++
    if (clearSentTranscriptTimer !== null) {
      window.clearTimeout(clearSentTranscriptTimer)
      clearSentTranscriptTimer = null
    }
    if (bargeInAskTimer !== null) {
      window.clearTimeout(bargeInAskTimer)
      bargeInAskTimer = null
    }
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

  recordVoiceSample: async (durationMs, onTick) => {
    const wasMicActive = get().micStatus === 'active'
    if (!wasMicActive) {
      await get().startMic()
      if (get().micStatus !== 'active') {
        throw new Error('No se pudo activar el micrófono para grabar la muestra de voz.')
      }
    }

    wsAdapter.clearUtterance()
    imitationCapture = {
      chunks: [],
      totalSamples: 0,
      latestLevel: 0,
    }
    set({
      isRecordingImitation: true,
      liveTranscript: '',
      isHearingSpeech: false,
      waitingMore: false,
    })

    const startedAt = performance.now()
    let smoothLevel = 0
    let captured: ImitationCaptureBuffer | null = null

    try {
      await new Promise<void>((resolve) => {
        const step = () => {
          const elapsed = performance.now() - startedAt
          const remainingMs = Math.max(0, durationMs - elapsed)
          const progress01 = Math.max(0, Math.min(1, remainingMs / Math.max(1, durationMs)))
          const rawLevel = imitationCapture?.latestLevel ?? 0
          smoothLevel += (rawLevel - smoothLevel) * 0.35
          onTick(remainingMs / 1000, progress01, smoothLevel)
          if (remainingMs <= 0) {
            resolve()
            return
          }
          window.requestAnimationFrame(step)
        }
        window.requestAnimationFrame(step)
      })
    } finally {
      captured = imitationCapture
      imitationCapture = null
      set({ isRecordingImitation: false })
      wsAdapter.clearUtterance()
      if (!wasMicActive) {
        get().stopMic()
      }
    }
    if (captured) {
      const pcm16Base64 = encodeInt16ChunksToBase64(captured.chunks, captured.totalSamples)
      return { pcm16Base64, sampleRate: 16000 }
    }
    return { pcm16Base64: '', sampleRate: 16000 }
  },

  toggleMic: async () => {
    if (get().micStatus === 'active' || get().micStatus === 'requesting') {
      get().stopMic()
    } else {
      await get().startMic()
    }
  },
}))

async function runVoiceImitationFlow(personName: string, durationSec: number): Promise<void> {
  const seq = ++activeImitationSeq
  const avatar = useAvatarStore.getState()
  avatar.setVoiceImitationPhase('armed')

  // 1. Wait until Sera finishes speaking her 7s prompt instruction so her own audio never leaks into the clip
  const waitDeadline = Date.now() + 26_000
  let sawBusy = avatar.isRequesting || avatar.stream.status === 'playing' || avatar.mode !== 'idle'
  while (Date.now() < waitDeadline) {
    if (seq !== activeImitationSeq) return
    const cur = useAvatarStore.getState()
    const busy = cur.isRequesting || cur.stream.status === 'playing' || cur.mode === 'speaking'
    if (busy) {
      sawBusy = true
    } else if (sawBusy || Date.now() > waitDeadline - 24_000) {
      break
    }
    await sleepMs(60)
  }
  if (seq !== activeImitationSeq) return

  // Natural room-reverb settle before opening the 7-second clean recording window
  await sleepMs(200)
  if (seq !== activeImitationSeq) return

  // Temporarily pause music if playing so the cloned voice has zero background music bleed
  const pausedMusicForRecording = pauseMusicIfPlayingForImitation()
  if (pausedMusicForRecording) {
    await sleepMs(120)
  }

  let sample: { pcm16Base64: string; sampleRate: number }
  try {
    useAvatarStore.getState().setVoiceImitationPhase('recording')
    playCountdownTone(587.33, 880, 0.16, 0.13)
    sample = await useVoiceStore.getState().recordVoiceSample(
      Math.max(4, Math.min(10, durationSec)) * 1000,
      (remainingSec, progress01, micLevel) => {
        if (seq !== activeImitationSeq) return
        particleHologram.showVoiceCountdown(remainingSec, progress01, personName, micLevel)
      },
    )
  } catch {
    particleHologram.dismiss()
    useAvatarStore.getState().setVoiceImitationPhase('idle')
    if (pausedMusicForRecording) {
      resumeMusicAfterImitation()
    }
    await useAvatarStore.getState().triggerProactive('voice_imitation_failed', {
      imitatedVoiceName: personName,
    })
    return
  }

  if (seq !== activeImitationSeq) {
    particleHologram.dismiss()
    if (pausedMusicForRecording) {
      resumeMusicAfterImitation()
    }
    return
  }

  // 2. Countdown hit 0 -> dissolve into Sera's electric Thinking animation while cloning (~0.8-1.2s)
  playCountdownTone(659.25, 523.25, 0.1, 0.08)
  particleHologram.dismiss()
  useAvatarStore.getState().setVoiceImitationPhase('cloning')

  try {
    const resp = await fetch('/api/v1/voice/imitate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: personName,
        pcm16Base64: sample.pcm16Base64,
        sampleRate: sample.sampleRate,
      }),
    })
    const data = (await resp.json().catch(() => ({ ok: false }))) as {
      ok?: boolean
      voiceId?: string
      name?: string
    }

    if (seq !== activeImitationSeq) return

    if (resp.ok && data.ok && data.voiceId) {
      const resolvedName = data.name?.trim() || personName
      // Ephemeral in-memory override only -> page reload always restores Sera's real voice
      useAvatarStore.getState().setActiveVoiceOverride(data.voiceId, resolvedName)
      useAvatarStore.getState().setVoiceImitationPhase('idle')
      await useAvatarStore.getState().triggerProactive('voice_imitation_ready', {
        voice: data.voiceId,
        imitatedVoiceName: resolvedName,
      })
    } else {
      useAvatarStore.getState().setVoiceImitationPhase('idle')
      await useAvatarStore.getState().triggerProactive('voice_imitation_failed', {
        imitatedVoiceName: personName,
      })
    }
  } catch {
    if (seq !== activeImitationSeq) return
    useAvatarStore.getState().setVoiceImitationPhase('idle')
    await useAvatarStore.getState().triggerProactive('voice_imitation_failed', {
      imitatedVoiceName: personName,
    })
  } finally {
    if (pausedMusicForRecording) {
      resumeMusicAfterImitation()
    }
  }
}

registerVoiceImitationStarter((name, durationSec) => {
  void runVoiceImitationFlow(name, durationSec)
})
