import { useState } from 'react'
import { AvatarCanvas } from './modules/avatar/infrastructure/three/AvatarCanvas'
import { SeraChatBar } from './modules/avatar/infrastructure/ui/SeraChatBar'
import { SwarmDevControls } from './modules/avatar/infrastructure/ui/SwarmDevControls'
import { SwarmGameHud } from './modules/game/infrastructure/ui/SwarmGameHud'
import { MusicPresenceHud } from './modules/music/infrastructure/ui/MusicPresenceHud'
import { SeraWakeOverlay } from './modules/pwa/infrastructure/ui/SeraWakeOverlay'
import { VisionStreamerOverlay } from './modules/vision/infrastructure/ui/VisionStreamerOverlay'

export function App() {
  const [canvasReady, setCanvasReady] = useState(false)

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
