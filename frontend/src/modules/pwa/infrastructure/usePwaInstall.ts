import { useCallback, useEffect, useRef, useState } from 'react'

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>
}

type WebInstallNavigator = Navigator & {
  install?: (options?: { manifest?: string; manifestId?: string }) => Promise<void>
  standalone?: boolean
}

function isRunningStandalone(): boolean {
  if (typeof window === 'undefined') return false
  const nav = window.navigator as WebInstallNavigator
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: minimal-ui)').matches ||
    nav.standalone === true
  )
}

function hasWebInstallApi(): boolean {
  if (typeof Navigator === 'undefined') return false
  return typeof (Navigator.prototype as WebInstallNavigator).install === 'function'
}

export interface PwaInstallState {
  canInstall: boolean
  isInstalling: boolean
  statusMessage: string
  triggerInstall: () => Promise<void>
}

export function usePwaInstall(): PwaInstallState {
  const supportsWebInstall = hasWebInstallApi()
  const deferredPromptRef = useRef<BeforeInstallPromptEvent | null>(null)

  const [isStandalone, setIsStandalone] = useState<boolean>(() => isRunningStandalone())
  const [hasDeferredPrompt, setHasDeferredPrompt] = useState(false)
  const [installedViaWebApi, setInstalledViaWebApi] = useState(false)
  const [isInstalling, setIsInstalling] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')

  useEffect(() => {
    if (typeof window === 'undefined') return

    const standaloneQuery = window.matchMedia('(display-mode: standalone)')
    const onDisplayModeChange = () => setIsStandalone(isRunningStandalone())

    const onBeforeInstallPrompt = (event: Event) => {
      event.preventDefault()
      deferredPromptRef.current = event as BeforeInstallPromptEvent
      setHasDeferredPrompt(true)
    }

    const onAppInstalled = () => {
      deferredPromptRef.current = null
      setHasDeferredPrompt(false)
      setIsStandalone(true)
      setStatusMessage('AGI-Sera instalada en tu dispositivo.')
    }

    standaloneQuery.addEventListener('change', onDisplayModeChange)
    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt)
    window.addEventListener('appinstalled', onAppInstalled)

    return () => {
      standaloneQuery.removeEventListener('change', onDisplayModeChange)
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt)
      window.removeEventListener('appinstalled', onAppInstalled)
    }
  }, [])

  const triggerInstall = useCallback(async () => {
    if (isInstalling) return
    setIsInstalling(true)

    try {
      if (supportsWebInstall) {
        const nav = window.navigator as WebInstallNavigator
        // Call directly inside the click handler to preserve transient user activation.
        await nav.install?.()
        setStatusMessage('AGI-Sera instalada o abierta.')
        setInstalledViaWebApi(true)
      } else if (deferredPromptRef.current) {
        // Discard the single-use beforeinstallprompt event before awaiting userChoice.
        const promptEvent = deferredPromptRef.current
        deferredPromptRef.current = null
        setHasDeferredPrompt(false)

        await promptEvent.prompt()
        const { outcome } = await promptEvent.userChoice
        setStatusMessage(
          outcome === 'accepted'
            ? 'AGI-Sera instalada.'
            : 'Instalación cancelada.',
        )
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        setStatusMessage('Instalación cancelada o no completada.')
      } else {
        setStatusMessage('No se pudo iniciar la instalación.')
        console.error('[PWA] Install error:', error)
      }
    } finally {
      setIsInstalling(false)
    }
  }, [isInstalling, supportsWebInstall])

  const canInstall =
    !isStandalone &&
    ((supportsWebInstall && !installedViaWebApi) || (!supportsWebInstall && hasDeferredPrompt))

  return {
    canInstall,
    isInstalling,
    statusMessage,
    triggerInstall,
  }
}
