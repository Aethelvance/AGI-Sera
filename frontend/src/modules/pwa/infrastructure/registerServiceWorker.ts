/**
 * Registers the AGI-Sera PWA service worker in secure contexts without blocking app startup.
 */
export function registerServiceWorker(): void {
  if (typeof window === 'undefined') return
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return

  window.addEventListener(
    'load',
    () => {
      void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((error) => {
        console.warn('[PWA] Service worker registration skipped:', error)
      })
    },
    { once: true },
  )
}
