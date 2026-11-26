import { useRef } from 'react'
import type { ComponentRef } from 'react'
import { CameraControls } from '@react-three/drei'
import { Canvas, useFrame } from '@react-three/fiber'
import { Bloom, EffectComposer } from '@react-three/postprocessing'
import { consumeGestureCameraDelta } from '../../../vision/infrastructure/state/gestureBridge'
import { useAvatarStore } from '../state/useAvatarStore'
import { SynapticSwarmPoints } from './SynapticSwarmPoints'

const CAMERA_LIMITS = {
  initialPosition: [0, 0.25, 6.2] as [number, number, number],
  minDistance: 3.4,
  maxDistance: 9.5,
}

type CameraControlsHandle = ComponentRef<typeof CameraControls>

function HandGestureCameraRig({
  controlsRef,
}: {
  controlsRef: React.RefObject<CameraControlsHandle | null>
}) {
  useFrame(() => {
    const controls = controlsRef.current
    if (!controls) return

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

export function AvatarCanvas() {
  const bloomIntensity = useAvatarStore((state) => state.visual.bloomIntensity)
  const controlsRef = useRef<CameraControlsHandle | null>(null)

  return (
    <div className="h-dvh w-screen overflow-hidden bg-black">
      <Canvas
        dpr={[1, 2]}
        camera={{ position: CAMERA_LIMITS.initialPosition, fov: 46, near: 0.1, far: 100 }}
        gl={{ antialias: true, powerPreference: 'high-performance' }}
      >
        <color attach="background" args={['#000000']} />
        <SynapticSwarmPoints />
        <HandGestureCameraRig controlsRef={controlsRef} />
        <CameraControls
          ref={controlsRef}
          makeDefault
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
            intensity={bloomIntensity}
            radius={0.58}
          />
        </EffectComposer>
      </Canvas>
    </div>
  )
}
