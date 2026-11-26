import { useEffect, useRef } from 'react'
import type { ComponentRef } from 'react'
import { CameraControls } from '@react-three/drei'
import { Canvas, useFrame } from '@react-three/fiber'
import { Bloom, EffectComposer } from '@react-three/postprocessing'
import { useGameStore } from '../../../game/infrastructure/state/useGameStore'
import { useMusicStore } from '../../../music/infrastructure/state/useMusicStore'
import { consumeGestureCameraDelta } from '../../../vision/infrastructure/state/gestureBridge'
import { useAvatarStore } from '../state/useAvatarStore'
import { SynapticSwarmPoints } from './SynapticSwarmPoints'

const CAMERA_LIMITS = {
  initialPosition: [0, 0.25, 6.2] as [number, number, number],
  gamePosition: [0, 0, 7.2] as [number, number, number],
  minDistance: 3.4,
  maxDistance: 9.5,
}

type CameraControlsHandle = ComponentRef<typeof CameraControls>

function HandGestureCameraRig({
  controlsRef,
  gameActive,
}: {
  controlsRef: React.RefObject<CameraControlsHandle | null>
  gameActive: boolean
}) {
  useEffect(() => {
    const controls = controlsRef.current
    if (!controls) return
    if (gameActive) {
      const [gx, gy, gz] = CAMERA_LIMITS.gamePosition
      void controls.setLookAt(gx, gy, gz, 0, 0, 0, true)
    } else {
      const [ix, iy, iz] = CAMERA_LIMITS.initialPosition
      void controls.setLookAt(ix, iy, iz, 0, 0, 0, true)
    }
  }, [controlsRef, gameActive])

  useFrame(() => {
    const controls = controlsRef.current
    if (!controls || gameActive) return

    const { azimuth, polar, dolly } = consumeGestureCameraDelta()
    if (azimuth !== 0 || polar !== 0) {
      void controls.rotate(azimuth, polar, true)
    }
    if (dolly !== 0) {
      void controls.dolly(dolly, true)
    }
  })

  return null
}

interface AvatarCanvasProps {
  onReady?: () => void
}

export function AvatarCanvas({ onReady }: AvatarCanvasProps) {
  const bloomIntensity = useAvatarStore((state) => state.visual.bloomIntensity)
  const gamePhase = useGameStore((state) => state.hud.phase)
  const musicMode = useMusicStore((state) => state.mode)
  const hasLoadedLyrics = useMusicStore((state) => state.hasLoadedLyrics)
  const gameActive = gamePhase !== 'idle'
  const lockCenterCamera = gameActive || (musicMode === 'music_mode' && hasLoadedLyrics)
  const effectiveBloom = musicMode === 'music_mode' ? Math.min(1.15, bloomIntensity + 0.2) : bloomIntensity
  const controlsRef = useRef<CameraControlsHandle | null>(null)

  return (
    <div className="h-dvh w-screen touch-none select-none overflow-hidden bg-black">
      <Canvas
        dpr={[1, 2]}
        camera={{ position: CAMERA_LIMITS.initialPosition, fov: 46, near: 0.1, far: 100 }}
        gl={{ antialias: true, powerPreference: 'high-performance' }}
        onCreated={() => onReady?.()}
      >
        <color attach="background" args={['#000000']} />
        <SynapticSwarmPoints />
        <HandGestureCameraRig controlsRef={controlsRef} gameActive={lockCenterCamera} />
        <CameraControls
          ref={controlsRef}
          makeDefault
          enabled={!lockCenterCamera}
          minDistance={CAMERA_LIMITS.minDistance}
          maxDistance={CAMERA_LIMITS.maxDistance}
          smoothTime={0.45}
          draggingSmoothTime={0.22}
          dollySpeed={0.85}
          azimuthRotateSpeed={0.65}
          polarRotateSpeed={0.65}
          truckSpeed={0}
          dollyToCursor={false}
          restThreshold={0.005}
        />
        <EffectComposer multisampling={0}>
          <Bloom
            mipmapBlur
            luminanceThreshold={0.94}
            intensity={effectiveBloom}
            radius={0.58}
          />
        </EffectComposer>
      </Canvas>
    </div>
  )
}
