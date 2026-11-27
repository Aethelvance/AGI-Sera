import { useEffect, useRef, useState } from 'react'
import { useAvatarStore } from '../../../avatar/infrastructure/state/useAvatarStore'
import { useMusicStore } from '../../../music/infrastructure/state/useMusicStore'
import { BootCinematicAudio } from '../../../particles/infrastructure/BootCinematicAudio'
import {
  BOOT_TOTAL_DURATION,
  bootCinematic,
} from '../../../particles/infrastructure/BootCinematicEngine'
import { useVisionStore } from '../../../vision/infrastructure/state/useVisionStore'
import { useVoiceStore } from '../../../voice/infrastructure/state/useVoiceStore'

const BRIEF_THINKING_HOLD_SEC = 0.62

interface SeraWakeOverlayProps {
  ready: boolean
}

/**
 * Zero-button AAA boot cinematic director for AGI-Sera:
 *  - Launches the 5.55s 14,000-particle "AGI SERA" cinematic + procedural Web Audio score
 *    the instant Three.js mounts (no "Click to wake" gate).
 *  - Pre-warms silent camera at t = 2.55s and pre-fetches Sera's improvised `boot_greeting`
 *    at t = 4.25s with a calibrated playback gate so the title dissolves cleanly into a brief
 *    ~0.62s electric-white Thinking river before Sera speaks her opening greeting.
 *  - Auto-activates microphone on handoff and starts ambient music gently after her greeting ends.
 *  - Renders only subtle retractive letterbox bars during the intro, then unmounts completely.
 */
export function SeraWakeOverlay({ ready }: SeraWakeOverlayProps) {
  const [unmounted, setUnmounted] = useState(false)
  const topBarRef = useRef<HTMLDivElement | null>(null)
  const bottomBarRef = useRef<HTMLDivElement | null>(null)
  const completedRef = useRef(false)
  const audioRef = useRef<BootCinematicAudio | null>(null)

  // Passive one-time fallback unlock ONLY if the browser suspended Web Audio on a cold F5 reload
  useEffect(() => {
    const unlockOnce = () => {
      void useAvatarStore.getState().prepareAudio().catch(() => {})
    }
    window.addEventListener('pointerdown', unlockOnce, { once: true, passive: true })
    window.addEventListener('keydown', unlockOnce, { once: true, passive: true })
    return () => {
      window.removeEventListener('pointerdown', unlockOnce)
      window.removeEventListener('keydown', unlockOnce)
    }
  }, [])

  useEffect(() => {
    if (!ready || completedRef.current) return

    const audio = new BootCinematicAudio()
    audioRef.current = audio

    let ambientTimer: number | null = null
    let greetingUnsub: (() => void) | null = null
    let ambientStarted = false

    const startAmbientSafely = () => {
      if (ambientStarted) return
      ambientStarted = true
      if (ambientTimer !== null) {
        window.clearTimeout(ambientTimer)
        ambientTimer = null
      }
      if (greetingUnsub) {
        greetingUnsub()
        greetingUnsub = null
      }
      void useMusicStore.getState().startAmbientNow()
    }

    const scheduleAmbientAfterGreeting = () => {
      let sawSpeaking = useAvatarStore.getState().stream.status === 'playing'
      greetingUnsub = useAvatarStore.subscribe((state) => {
        if (state.stream.status === 'playing' || state.mode === 'speaking') {
          sawSpeaking = true
          return
        }
        if (sawSpeaking && !state.isRequesting && state.mode === 'idle') {
          if (ambientTimer !== null) window.clearTimeout(ambientTimer)
          ambientTimer = window.setTimeout(startAmbientSafely, 450)
        }
      })
      // Safety ceiling: start ambient music even if greeting finished early or errored
      ambientTimer = window.setTimeout(startAmbientSafely, 10_000)
    }

    const handleSkip = () => {
      if (!bootCinematic.isActive()) return
      audio.stop()
      bootCinematic.skip()
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        handleSkip()
      }
    }
    const onDblClick = () => {
      handleSkip()
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('dblclick', onDblClick)

    // Pre-unlock TTS audio graph immediately inside the active login gesture
    void useAvatarStore.getState().prepareAudio().catch(() => {})
    audio.start()

    bootCinematic.start({
      onCameraWarmup: () => {
        // Prevent ProactiveCalloutEngine from double-greeting right after boot_greeting
        useVisionStore.getState().markBootGreetingHandled()
        void useVisionStore.getState().requestCamera()
      },
      onPrewarmGreeting: () => {
        const remainingCinematicSec = Math.max(0, BOOT_TOTAL_DURATION - bootCinematic.getElapsed())
        const holdMs = Math.round((remainingCinematicSec + BRIEF_THINKING_HOLD_SEC) * 1000)
        void useAvatarStore.getState().triggerProactive('boot_greeting', {
          localHour: new Date().getHours(),
          deferPlaybackUntilMs: Date.now() + holdMs,
        })
      },
      onComplete: () => {
        completedRef.current = true
        window.removeEventListener('keydown', onKeyDown)
        window.removeEventListener('dblclick', onDblClick)
        void useVoiceStore.getState().startMic()
        scheduleAmbientAfterGreeting()
        setUnmounted(true)
      },
    })

    // Sync sleek letterbox bars directly on DOM refs (zero React re-renders per frame!)
    let rafId = 0
    const syncBars = () => {
      const l = bootCinematic.getCameraPose().letterbox01
      const scale = Math.max(0, Math.min(1, l))
      if (topBarRef.current) {
        topBarRef.current.style.transform = `scaleY(${scale.toFixed(4)})`
      }
      if (bottomBarRef.current) {
        bottomBarRef.current.style.transform = `scaleY(${scale.toFixed(4)})`
      }
      if (bootCinematic.isActive()) {
        rafId = window.requestAnimationFrame(syncBars)
      }
    }
    rafId = window.requestAnimationFrame(syncBars)

    return () => {
      window.cancelAnimationFrame(rafId)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('dblclick', onDblClick)
      audio.stop()
      audioRef.current = null
      if (ambientTimer !== null) {
        window.clearTimeout(ambientTimer)
      }
      if (greetingUnsub) {
        greetingUnsub()
      }
    }
  }, [ready])

  if (unmounted) return null

  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-40">
      <div
        ref={topBarRef}
        style={{ transform: 'scaleY(0)', transformOrigin: 'top center' }}
        className="fixed inset-x-0 top-0 h-[6.5vh] bg-black"
      />
      <div
        ref={bottomBarRef}
        style={{ transform: 'scaleY(0)', transformOrigin: 'bottom center' }}
        className="fixed inset-x-0 bottom-0 h-[6.5vh] bg-black"
      />
    </div>
  )
}
