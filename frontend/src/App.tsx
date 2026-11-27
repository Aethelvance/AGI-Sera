import { useEffect, useState } from 'react'
import { useAuthStore } from './modules/auth/infrastructure/state/useAuthStore'
import { SeraLoginScreen } from './modules/auth/infrastructure/ui/SeraLoginScreen'
import { AvatarCanvas } from './modules/avatar/infrastructure/three/AvatarCanvas'
import { SeraChatBar } from './modules/avatar/infrastructure/ui/SeraChatBar'
import { SwarmDevControls } from './modules/avatar/infrastructure/ui/SwarmDevControls'
import { SwarmGameHud } from './modules/game/infrastructure/ui/SwarmGameHud'
import { MusicPresenceHud } from './modules/music/infrastructure/ui/MusicPresenceHud'
import { useScreenWakeLock } from './modules/pwa/infrastructure/browser/useScreenWakeLock'
import { IsotipoMark } from './modules/pwa/infrastructure/ui/IsotipoMark'
import { SeraWakeOverlay } from './modules/pwa/infrastructure/ui/SeraWakeOverlay'
import { VisionStreamerOverlay } from './modules/vision/infrastructure/ui/VisionStreamerOverlay'

export function App() {
  const [canvasReady, setCanvasReady] = useState(false)
  const authStatus = useAuthStore((s) => s.status)
  const checkSession = useAuthStore((s) => s.checkSession)

  useScreenWakeLock(authStatus === 'authenticated')

  useEffect(() => {
    void checkSession()
  }, [checkSession])

  if (authStatus === 'checking') {
    return (
      <main className="flex h-dvh w-screen items-center justify-center bg-black">
        <IsotipoMark aria-label="Verificando sesión de Sera" className="sera-hourglass-loader h-14 w-auto text-white/70" />
      </main>
    )
  }

  if (authStatus === 'unauthenticated') {
    return (
      <main className="min-h-dvh w-screen bg-[#040508]">
        <SeraLoginScreen />
      </main>
    )
  }

  return (
    <main className="relative h-dvh w-screen overflow-hidden bg-black">
      <AvatarCanvas onReady={() => setCanvasReady(true)} />
      <SwarmGameHud />
      <MusicPresenceHud />
      <VisionStreamerOverlay />
      <SeraChatBar />
      <SwarmDevControls />
      <SeraWakeOverlay ready={canvasReady} />
    </main>
  )
}

export default App
