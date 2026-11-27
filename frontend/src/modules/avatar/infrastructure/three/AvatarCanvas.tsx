import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ComponentRef } from 'react'
import { CameraControls } from '@react-three/drei'
import { Canvas, useFrame } from '@react-three/fiber'
import { Bloom, EffectComposer } from '@react-three/postprocessing'
import { useGameStore } from '../../../game/infrastructure/state/useGameStore'
import { useMusicStore } from '../../../music/infrastructure/state/useMusicStore'
import { bootCinematic } from '../../../particles/infrastructure/BootCinematicEngine'
import { consumeGestureCameraDelta } from '../../../vision/infrastructure/state/gestureBridge'
import {
  computeResponsiveCameraScale,
  stepDownGraphicsTier,
  type GraphicsTier,
} from '../../domain/GraphicsQualityProfile'
import { useAvatarStore } from '../state/useAvatarStore'
import { detectInitialGraphicsTier, getGraphicsSpec } from './detectGraphicsProfile'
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
  karaokeActive,
  responsiveScale,
  onStepDownTier,
}: {
  controlsRef: React.RefObject<CameraControlsHandle | null>
  gameActive: boolean
  karaokeActive: boolean
  responsiveScale: number
  onStepDownTier: () => void
}) {
  const userInteractedUntilRef = useRef(0)
  const prevSwayRef = useRef({ az: 0, pol: 0, dolly: 0 })
  const wasBootActiveRef = useRef(false)
  const fpsMonitorRef = useRef({
    slowAccumSec: 0,
    cooldownUntil: 0,
  })

  useEffect(() => {
    const controls = controlsRef.current
    if (!controls || bootCinematic.isActive()) return
    prevSwayRef.current = { az: 0, pol: 0, dolly: 0 }
    if (gameActive) {
      const [gx, gy, gz] = CAMERA_LIMITS.gamePosition
      void controls.setLookAt(gx, gy, gz * responsiveScale, 0, 0, 0, true)
    } else if (karaokeActive) {
      // Initial wide stage distance scaled responsively for 4:3 projectors and portrait smartphones
      void controls.setLookAt(0.25, 0.12, 6.85 * responsiveScale, 0, 0, 0, true)
    } else {
      const [ix, iy, iz] = CAMERA_LIMITS.initialPosition
      void controls.setLookAt(ix, iy, iz * responsiveScale, 0, 0, 0, true)
    }
  }, [controlsRef, gameActive, karaokeActive, responsiveScale])

  useEffect(() => {
    const controls = controlsRef.current
    if (!controls) return
    const onControlStart = () => {
      userInteractedUntilRef.current = performance.now() + 3000
    }
    controls.addEventListener('controlstart', onControlStart)
    return () => {
      controls.removeEventListener('controlstart', onControlStart)
    }
  }, [controlsRef])

  useFrame((state, delta) => {
    // Live FPS safety-net: if sustained frame time drops below ~37 FPS for 2.2s while tab is visible,
    // gracefully step down one graphics tier (ultra -> high -> balanced -> low) with zero page reload.
    if (typeof document !== 'undefined' && !document.hidden) {
      const mon = fpsMonitorRef.current
      const nowMs = performance.now()
      if (nowMs >= mon.cooldownUntil) {
        if (delta > 0.0265 && delta < 0.25) {
          mon.slowAccumSec += delta
          if (mon.slowAccumSec >= 2.2) {
            mon.slowAccumSec = 0
            mon.cooldownUntil = nowMs + 4500
            onStepDownTier()
          }
        } else {
          mon.slowAccumSec = Math.max(0, mon.slowAccumSec - delta * 0.6)
        }
      }
    }

    const controls = controlsRef.current
    if (!controls || gameActive) return

    if (bootCinematic.isActive()) {
      wasBootActiveRef.current = true
      const pose = bootCinematic.getCameraPose()
      void controls.setLookAt(pose.x, pose.y, pose.z * responsiveScale, 0, 0, 0, false)
      return
    }
    if (wasBootActiveRef.current) {
      wasBootActiveRef.current = false
      const [ix, iy, iz] = CAMERA_LIMITS.initialPosition
      void controls.setLookAt(ix, iy, iz * responsiveScale, 0, 0, 0, true)
    }

    const { azimuth, polar, dolly } = consumeGestureCameraDelta()
    if (azimuth !== 0 || polar !== 0) {
      userInteractedUntilRef.current = performance.now() + 3000
      void controls.rotate(azimuth, polar, true)
    }
    if (dolly !== 0) {
      userInteractedUntilRef.current = performance.now() + 3000
      void controls.dolly(dolly, true)
    }

    // Noticeable yet silky passive 3D figure-8 camera drift in Modo Fiesta so extruded lyrics,
    // depth parallax, and dissolving verse echoes read clearly as 3D without touching pinch/mouse.
    if (karaokeActive) {
      const t = state.clock.elapsedTime
      const nextAz = Math.sin(t * 0.52) * 0.34 + Math.sin(t * 0.21) * 0.08
      const nextPol = Math.sin(t * 0.37 + 0.9) * 0.12
      const nextDolly = Math.sin(t * 0.31 + 0.4) * 0.28
      if (performance.now() <= userInteractedUntilRef.current) {
        prevSwayRef.current = { az: nextAz, pol: nextPol, dolly: nextDolly }
        return
      }
      const dAz = nextAz - prevSwayRef.current.az
      const dPol = nextPol - prevSwayRef.current.pol
      const dDolly = nextDolly - prevSwayRef.current.dolly
      prevSwayRef.current = { az: nextAz, pol: nextPol, dolly: nextDolly }
      if (Math.abs(dAz) > 1e-5 || Math.abs(dPol) > 1e-5) {
        void controls.rotate(dAz, dPol, false)
      }
      if (Math.abs(dDolly) > 1e-5) {
        void controls.dolly(dDolly, false)
      }
    }
  })

  return null
}

function readViewportScale(): number {
  if (typeof window === 'undefined') return 1.0
  const w = window.innerWidth || 1280
  const h = window.innerHeight || 720
  return computeResponsiveCameraScale(w / Math.max(1, h))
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
  const karaokeActive = !gameActive && musicMode === 'music_mode' && hasLoadedLyrics

  const [tier, setTier] = useState<GraphicsTier>(() => detectInitialGraphicsTier())
  const [responsiveScale, setResponsiveScale] = useState<number>(() => readViewportScale())

  const quality = useMemo(() => getGraphicsSpec(tier), [tier])
  const effectiveBloom =
    (musicMode === 'music_mode' ? Math.min(1.15, bloomIntensity + 0.2) : bloomIntensity) *
    quality.bloomScale

  const handleStepDownTier = useCallback(() => {
    setTier((prev) => stepDownGraphicsTier(prev))
  }, [])

  useEffect(() => {
    const onResize = () => {
      setResponsiveScale(readViewportScale())
    }
    window.addEventListener('resize', onResize, { passive: true })
    window.addEventListener('orientationchange', onResize, { passive: true })
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('orientationchange', onResize)
    }
  }, [])

  const controlsRef = useRef<CameraControlsHandle | null>(null)
  const canvasCleanupRef = useRef<(() => void) | null>(null)
  const [contextLost, setContextLost] = useState(false)

  useEffect(() => {
    return () => {
      canvasCleanupRef.current?.()
      canvasCleanupRef.current = null
    }
  }, [])

  const initialCamPos: [number, number, number] = [
    CAMERA_LIMITS.initialPosition[0],
    CAMERA_LIMITS.initialPosition[1],
    CAMERA_LIMITS.initialPosition[2] * responsiveScale,
  ]
  const responsiveMaxDistance = Math.max(CAMERA_LIMITS.maxDistance, 11.5 * responsiveScale)

  return (
    <div className="relative h-dvh w-screen touch-none select-none overflow-hidden bg-black">
      <Canvas
        dpr={[1, quality.maxDpr]}
        camera={{ position: initialCamPos, fov: 46, near: 0.1, far: 120 }}
        gl={{ antialias: quality.tier === 'ultra', powerPreference: 'high-performance' }}
        onCreated={({ gl }) => {
          canvasCleanupRef.current?.()
          const el = gl.domElement
          const onLost = (event: Event) => {
            event.preventDefault()
            setContextLost(true)
          }
          const onRestored = () => {
            setContextLost(false)
          }
          el.addEventListener('webglcontextlost', onLost, false)
          el.addEventListener('webglcontextrestored', onRestored, false)
          canvasCleanupRef.current = () => {
            el.removeEventListener('webglcontextlost', onLost)
            el.removeEventListener('webglcontextrestored', onRestored)
          }
          onReady?.()
        }}
      >
        <color attach="background" args={['#000000']} />
        <SynapticSwarmPoints quality={quality} />
        <HandGestureCameraRig
          controlsRef={controlsRef}
          gameActive={gameActive}
          karaokeActive={karaokeActive}
          responsiveScale={responsiveScale}
          onStepDownTier={handleStepDownTier}
        />
        <CameraControls
          ref={controlsRef}
          makeDefault
          enabled={!gameActive}
          minDistance={CAMERA_LIMITS.minDistance}
          maxDistance={responsiveMaxDistance}
          smoothTime={0.45}
          draggingSmoothTime={0.22}
          dollySpeed={0.85}
          azimuthRotateSpeed={0.65}
          polarRotateSpeed={0.65}
          truckSpeed={0}
          dollyToCursor={false}
          restThreshold={0.005}
        />
        {quality.bloomEnabled && (
          <EffectComposer multisampling={0} resolutionScale={quality.bloomResolutionScale}>
            <Bloom
              mipmapBlur
              luminanceThreshold={0.96}
              intensity={effectiveBloom}
              radius={0.52}
            />
          </EffectComposer>
        )}
      </Canvas>
      {contextLost && (
        <div
          role="status"
          className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-black/80 text-xs tracking-widest text-white/70 uppercase"
        >
          Restaurando contexto gráfico WebGL…
        </div>
      )}
    </div>
  )
}
