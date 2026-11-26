import { useEffect, useState } from 'react'
import { IsotipoMark } from './IsotipoMark'

const MIN_SPLASH_MS = 850
const MAX_SPLASH_MS = 3500
const FADE_OUT_MS = 480

interface IsotipoSplashLoaderProps {
  ready: boolean
}

/**
 * Fullscreen obsidian boot splash featuring the AGI-Sera hourglass isotipo
 * rotating inside an accessible indeterminate progress ring.
 */
export function IsotipoSplashLoader({ ready }: IsotipoSplashLoaderProps) {
  const [minElapsed, setMinElapsed] = useState(false)
  const [forceDismiss, setForceDismiss] = useState(false)
  const [unmounted, setUnmounted] = useState(false)

  useEffect(() => {
    const minTimer = window.setTimeout(() => setMinElapsed(true), MIN_SPLASH_MS)
    const maxTimer = window.setTimeout(() => setForceDismiss(true), MAX_SPLASH_MS)
    return () => {
      window.clearTimeout(minTimer)
      window.clearTimeout(maxTimer)
    }
  }, [])

  const isDismissing = forceDismiss || (ready && minElapsed)

  useEffect(() => {
    if (!isDismissing) return
    const unmountTimer = window.setTimeout(() => setUnmounted(true), FADE_OUT_MS)
    return () => window.clearTimeout(unmountTimer)
  }, [isDismissing])

  if (unmounted) return null

  return (
    <div
      aria-busy={!isDismissing}
      className={`fixed inset-0 z-50 flex flex-col items-center justify-center gap-6 bg-black transition-opacity duration-500 ${
        isDismissing ? 'pointer-events-none opacity-0' : 'opacity-100'
      }`}
    >
      <div className="relative flex items-center justify-center">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute h-36 w-36 rounded-full bg-white/[0.06] blur-2xl"
        />
        <progress aria-label="Cargando AGI-Sera" className="sera-loading-ring" />
        <IsotipoMark
          aria-hidden="true"
          className="sera-hourglass-loader pointer-events-none absolute h-16 w-auto text-white drop-shadow-[0_0_20px_rgba(255,255,255,0.28)]"
        />
      </div>

      <p className="text-[11px] font-medium tracking-[0.32em] text-white/55 uppercase">
        AGI-Sera
      </p>
    </div>
  )
}
