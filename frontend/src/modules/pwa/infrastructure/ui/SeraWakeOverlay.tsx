import { useCallback, useEffect, useRef, useState } from 'react'
import { useMusicStore } from '../../../music/infrastructure/state/useMusicStore'
import { useVisionStore } from '../../../vision/infrastructure/state/useVisionStore'
import { useVoiceStore } from '../../../voice/infrastructure/state/useVoiceStore'
import { IsotipoMark } from './IsotipoMark'

const MIN_SPLASH_MS = 700
const FADE_OUT_MS = 480

interface SeraWakeOverlayProps {
  ready: boolean
}

/**
 * Fullscreen obsidian boot & single-tap Zero-HUD wake surface:
 * 1. Displays the spinning AGI-Sera hourglass isotipo while Three.js mounts.
 * 2. Once ready, one tap anywhere (or Enter/Space) unlocks browser Web Audio,
 *    auto-activates Microphone + Silent Camera (no PiP) + ambient music,
 *    and fades away completely leaving 100% pure obsidian + 14,000 particles.
 */
export function SeraWakeOverlay({ ready }: SeraWakeOverlayProps) {
  const [minElapsed, setMinElapsed] = useState(false)
  const [awakened, setAwakened] = useState(false)
  const [unmounted, setUnmounted] = useState(false)
  const wokeRef = useRef(false)

  useEffect(() => {
    const timer = window.setTimeout(() => setMinElapsed(true), MIN_SPLASH_MS)
    return () => window.clearTimeout(timer)
  }, [])

  const isBootReady = ready && minElapsed

  const handleWake = useCallback(() => {
    if (wokeRef.current) return
    wokeRef.current = true
    setAwakened(true)

    // Activate all three sensory channels seamlessly inside the user gesture
    void useVoiceStore.getState().startMic()
    void useVisionStore.getState().requestCamera()
    void useMusicStore.getState().startAmbientNow()
  }, [])

  useEffect(() => {
    if (!isBootReady || awakened) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        handleWake()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isBootReady, awakened, handleWake])

  useEffect(() => {
    if (!awakened) return
    const unmountTimer = window.setTimeout(() => setUnmounted(true), FADE_OUT_MS)
    return () => window.clearTimeout(unmountTimer)
  }, [awakened])

  if (unmounted) return null

  return (
    <button
      type="button"
      disabled={!isBootReady}
      onClick={handleWake}
      aria-busy={!isBootReady}
      aria-label={isBootReady ? 'Tocar para despertar a Sera' : 'Cargando AGI-Sera'}
      className={`fixed inset-0 z-50 flex flex-col items-center justify-center gap-6 bg-black transition-opacity duration-500 focus:outline-none ${
        awakened
          ? 'pointer-events-none opacity-0'
          : isBootReady
            ? 'cursor-pointer opacity-100'
            : 'cursor-wait opacity-100'
      }`}
    >
      <div className="relative flex items-center justify-center">
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute h-40 w-40 rounded-full blur-2xl transition-all duration-700 ${
            isBootReady ? 'bg-[#ff1f4b]/14 scale-110' : 'bg-white/[0.06] scale-100'
          }`}
        />
        {!isBootReady ? (
          <progress aria-label="Cargando AGI-Sera" className="sera-loading-ring" />
        ) : (
          <span
            aria-hidden="true"
            className="h-28 w-28 animate-pulse rounded-full border border-white/15 bg-white/[0.02] shadow-[0_0_40px_rgba(255,255,255,0.08)]"
          />
        )}
        <IsotipoMark
          aria-hidden="true"
          className={`pointer-events-none absolute h-16 w-auto text-white drop-shadow-[0_0_22px_rgba(255,255,255,0.32)] ${
            isBootReady ? '' : 'sera-hourglass-loader'
          }`}
        />
      </div>

      <div className="flex flex-col items-center gap-2 text-center">
        <p className="text-[11px] font-medium tracking-[0.32em] text-white/75 uppercase">
          {isBootReady ? 'Toca para despertar a Sera' : 'AGI-Sera'}
        </p>
        {isBootReady && (
          <p className="text-[11px] tracking-wide text-white/35">
            Voz y visión se activan automáticamente
          </p>
        )}
      </div>
    </button>
  )
}
