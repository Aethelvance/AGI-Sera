import { AvatarCanvas } from './modules/avatar/infrastructure/three/AvatarCanvas'
import { SeraChatBar } from './modules/avatar/infrastructure/ui/SeraChatBar'
import { SwarmDevControls } from './modules/avatar/infrastructure/ui/SwarmDevControls'
import { VisionStreamerOverlay } from './modules/vision/infrastructure/ui/VisionStreamerOverlay'

export function App() {
  return (
    <main className="relative h-dvh w-screen overflow-hidden bg-black">
      <AvatarCanvas />
      <VisionStreamerOverlay />
      <SeraChatBar />
      <SwarmDevControls />
    </main>
  )
}

export default App
