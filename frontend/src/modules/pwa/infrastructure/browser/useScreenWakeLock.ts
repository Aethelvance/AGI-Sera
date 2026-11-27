import { useEffect } from 'react'

/**
 * Acquires the browser Screen Wake Lock API while Sera is active so the presenter's
 * PC or smartphone screen never dims or sleeps during a live session.
 * Automatically re-acquires on tab visibility return and releases cleanly on unmount.
 */
export function useScreenWakeLock(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || typeof navigator === 'undefined' || !('wakeLock' in navigator)) {
      return
    }

    let cancelled = false
    let sentinel: WakeLockSentinel | null = null

    const acquire = async () => {
      if (cancelled || document.visibilityState !== 'visible' || sentinel) return
      try {
        const next = await navigator.wakeLock.request('screen')
        if (cancelled) {
          void next.release().catch(() => {})
          return
        }
        sentinel = next
        next.addEventListener(
          'release',
          () => {
            if (sentinel === next) {
              sentinel = null
            }
          },
          { once: true },
        )
      } catch {
        // Ignore transient rejection (e.g. low battery saver or missing user activation)
      }
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void acquire()
      }
    }

    const onInteraction = () => {
      if (!sentinel) {
        void acquire()
      }
    }

    void acquire()
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pointerdown', onInteraction, { passive: true })
    window.addEventListener('keydown', onInteraction, { passive: true })

    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pointerdown', onInteraction)
      window.removeEventListener('keydown', onInteraction)
      if (sentinel) {
        const toRelease = sentinel
        sentinel = null
        void toRelease.release().catch(() => {})
      }
    }
  }, [enabled])
}
