import { useEffect, useId, useRef, useState } from 'react'
import { useAvatarStore } from '../../../avatar/infrastructure/state/useAvatarStore'
import { useGameStore } from '../../../game/infrastructure/state/useGameStore'
import { useMusicStore } from '../../../music/infrastructure/state/useMusicStore'
import { useVoiceStore } from '../../../voice/infrastructure/state/useVoiceStore'
import { NEUTRAL_FACIAL_EXPRESSION } from '../../domain/FacialEmotionStabilizer'
import type { FacialExpressionSnapshot } from '../../domain/FacialEmotionStabilizer'
import { GAME_TRACKING_BOUNDS, isInsideArcadeBounds } from '../../domain/HandGesture'
import type {
  ActiveGestureMode,
  DjCrossfadeGesture,
  HandPoseLabel,
  TrackedHandVisual,
} from '../../domain/HandGesture'
import { BrowserHandGestureTracker } from '../mediapipe/BrowserHandGestureTracker'
import {
  readDjBoothCallState,
  readDjGestureState,
  readFacialExpressionState,
  readTankControlState,
  readTrackedHandsVisual,
  readTwoPalmsUpState,
} from '../state/gestureBridge'
import { useVisionStore } from '../state/useVisionStore'

const ANALYSIS_INTERVAL_MS = 165
const HIDDEN_ANALYSIS_INTERVAL_MS = 1000 // 1 FPS when tab is hidden: keeps presence alive while saving ~85% CPU/GPU
const FRAME_REQUEST_TIMEOUT_MS = 4000
const HAND_CANVAS_INTERVAL_MS = 42 // ~24 FPS hand skeleton canvas overlay when preview is open
const LIVE_TELEMETRY_POLL_MS = 200 // 5 Hz live bridge polling only while preview is visible

// Standard MediaPipe 21-point hand skeleton topology
const HAND_CONNECTIONS: readonly (readonly [number, number])[] = [
  [0, 1], [1, 2], [2, 3], [3, 4],       // Thumb
  [0, 5], [5, 6], [6, 7], [7, 8],       // Index
  [5, 9], [9, 10], [10, 11], [11, 12],  // Middle
  [9, 13], [13, 14], [14, 15], [15, 16],// Ring
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20], // Pinky
]

const POSE_LABEL_ES: Record<HandPoseLabel, string> = {
  pinch: 'Pinza',
  fist: 'Puño',
  victory_v: 'Victoria',
  rock_horns: 'Cuernos',
  open_palm_up: 'Palma ↑',
  open_palm: 'Palma',
  neutral: 'Mano',
}

const POSE_COLOR: Record<HandPoseLabel, string> = {
  pinch: '#FF1F4B',
  fist: '#FB923C',
  victory_v: '#38BDF8',
  rock_horns: '#C084FC',
  open_palm_up: '#34D399',
  open_palm: '#6EE7B7',
  neutral: '#FCD34D',
}

interface LiveBridgeTelemetry {
  readonly expression: FacialExpressionSnapshot
  readonly hands: readonly TrackedHandVisual[]
  readonly twoPalmsUp: boolean
  readonly djGesture: DjCrossfadeGesture
  readonly djBoothCall: boolean
  readonly tankBurst: boolean
}

const INITIAL_LIVE_BRIDGE: LiveBridgeTelemetry = {
  expression: NEUTRAL_FACIAL_EXPRESSION,
  hands: [],
  twoPalmsUp: false,
  djGesture: 'none',
  djBoothCall: false,
  tankBurst: false,
}

function formatGazeLabel(lookingAtCamera: boolean, direction: string, personPresent: boolean): string {
  if (!personPresent) return 'Sin persona'
  if (lookingAtCamera) return 'Mirándote'
  switch (direction) {
    case 'izquierda':
      return 'Izquierda'
    case 'derecha':
      return 'Derecha'
    case 'arriba':
      return 'Arriba'
    case 'abajo':
      return 'Abajo'
    default:
      return 'Desviada'
  }
}

function formatGestureModeLabel(
  mode: ActiveGestureMode,
  live: LiveBridgeTelemetry,
): string {
  if (live.twoPalmsUp) return 'Salir (2 palmas ↑)'
  if (live.djBoothCall) return 'Cabina DJ (🤘+✋)'
  if (live.djGesture === 'next') return 'Siguiente pista'
  if (live.djGesture === 'prev') return 'Pista anterior'
  if (live.tankBurst) return 'Ráfaga Tank (puño)'
  switch (mode) {
    case 'dual_pinch':
      return '2 pinzas'
    case 'orbit':
      return 'Órbita (pinza)'
    case 'zoom_v':
      return 'Zoom (V)'
    default:
      if (live.hands.length > 0) {
        return live.hands.map((h) => POSE_LABEL_ES[h.pose]).join(' + ')
      }
      return 'Sin gesto'
  }
}

function formatGameLabel(gameId: string, phase: string, partyMode: boolean): string {
  if (phase !== 'idle') {
    switch (gameId) {
      case 'space_shooter':
        return 'Naves 3D'
      case 'neon_pong':
        return 'Pong 3D'
      case 'tank_1990':
        return 'Tank 1990'
      default:
        return gameId
    }
  }
  return partyMode ? 'Modo Fiesta' : 'Charla'
}

function formatVoiceState(
  micStatus: string,
  isHearingSpeech: boolean,
  waitingMore: boolean,
  avatarMode: string,
): string {
  if (avatarMode === 'speaking') return 'Sera hablando'
  if (avatarMode === 'thinking') return 'Pensando'
  if (isHearingSpeech) return 'Escuchándote'
  if (waitingMore) return 'Esperando cierre'
  if (micStatus === 'listening') return 'Oído activo'
  if (micStatus === 'muted') return 'Mic silenciado'
  return 'Inactivo'
}

function capitalize(text: string): string {
  if (!text) return text
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function VisionStreamerOverlay() {
  const panelId = useId()
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const handCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const trackerRef = useRef<BrowserHandGestureTracker | null>(null)
  const [liveBridge, setLiveBridge] = useState<LiveBridgeTelemetry>(INITIAL_LIVE_BRIDGE)

  const isPreviewOpen = useVisionStore((s) => s.isPreviewOpen)
  const hudExpanded = useVisionStore((s) => s.hudExpanded)
  const showOverlay = useVisionStore((s) => s.showOverlay)
  const gesturesEnabled = useVisionStore((s) => s.gesturesEnabled)
  const gesturesReady = useVisionStore((s) => s.gesturesReady)
  const proactiveEnabled = useVisionStore((s) => s.proactiveEnabled)
  const activeGesture = useVisionStore((s) => s.activeGesture)
  const cameraStatus = useVisionStore((s) => s.cameraStatus)
  const cameraError = useVisionStore((s) => s.cameraError)
  const workerConnected = useVisionStore((s) => s.workerConnected)
  const lastFrameLatencyMs = useVisionStore((s) => s.lastFrameLatencyMs)
  const mediaStream = useVisionStore((s) => s.mediaStream)
  const perception = useVisionStore((s) => s.perception)
  const togglePreview = useVisionStore((s) => s.togglePreview)
  const setPreviewOpen = useVisionStore((s) => s.setPreviewOpen)
  const toggleHudExpanded = useVisionStore((s) => s.toggleHudExpanded)
  const requestCamera = useVisionStore((s) => s.requestCamera)
  const stopCamera = useVisionStore((s) => s.stopCamera)
  const toggleOverlay = useVisionStore((s) => s.toggleOverlay)
  const toggleGestures = useVisionStore((s) => s.toggleGestures)
  const toggleProactive = useVisionStore((s) => s.toggleProactive)
  const setGesturesReady = useVisionStore((s) => s.setGesturesReady)
  const setActiveGesture = useVisionStore((s) => s.setActiveGesture)
  const submitFrame = useVisionStore((s) => s.submitFrame)

  const gameHud = useGameStore((s) => s.hud)
  const partyMode = useMusicStore((s) => s.mode === 'music_mode')
  const avatarMode = useAvatarStore((s) => s.mode)
  const sessionMood = useAvatarStore((s) => s.sessionMood)
  const micStatus = useVoiceStore((s) => s.micStatus)
  const isHearingSpeech = useVoiceStore((s) => s.isHearingSpeech)
  const waitingMore = useVoiceStore((s) => s.waitingMore)

  // Keyboard shortcut (V) for fast toggle
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }
      if (event.key.toLowerCase() === 'v' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        void togglePreview()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [togglePreview])

  // Bind browser MediaStream to the native <video> element whenever active
  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    if (mediaStream) {
      video.srcObject = mediaStream
      void video.play().catch(() => {
        // Autoplay resumes once metadata is ready
      })
    } else {
      video.srcObject = null
    }
  }, [mediaStream])

  // Local 30-60 FPS MediaPipe HandLandmarker + FaceLandmarker in browser
  useEffect(() => {
    if (!mediaStream || cameraStatus !== 'active' || !gesturesEnabled) {
      trackerRef.current?.stop()
      setActiveGesture('none')
      return
    }

    let cancelled = false
    const startTracker = async () => {
      try {
        if (!trackerRef.current) {
          trackerRef.current = new BrowserHandGestureTracker()
        }
        await trackerRef.current.init()
        if (cancelled) return
        setGesturesReady(true)
        trackerRef.current.start(
          () => videoRef.current,
          (mode) => setActiveGesture(mode),
        )
      } catch {
        setGesturesReady(false)
      }
    }

    void startTracker()

    return () => {
      cancelled = true
      trackerRef.current?.stop()
      setActiveGesture('none')
    }
  }, [mediaStream, cameraStatus, gesturesEnabled, setGesturesReady, setActiveGesture])

  // Dispose local hand landmarker on unmount
  useEffect(() => {
    return () => {
      trackerRef.current?.dispose()
      trackerRef.current = null
    }
  }, [])

  // Gentle 5 Hz snapshot of lock-free gesture & facial emotion bridge ONLY while preview is visible
  useEffect(() => {
    if (!isPreviewOpen || cameraStatus !== 'active') return
    const timer = window.setInterval(() => {
      const tank = readTankControlState()
      setLiveBridge({
        expression: readFacialExpressionState(),
        hands: readTrackedHandsVisual(),
        twoPalmsUp: readTwoPalmsUpState().active,
        djGesture: readDjGestureState(),
        djBoothCall: readDjBoothCallState(),
        tankBurst: tank.burstFist,
      })
    }, LIVE_TELEMETRY_POLL_MS)
    return () => window.clearInterval(timer)
  }, [isPreviewOpen, cameraStatus])

  // Dedicated 24 FPS <canvas> renderer for 21-point hand skeletons + anchor reticles (zero React re-renders)
  useEffect(() => {
    const canvas = handCanvasRef.current
    if (!isPreviewOpen || !showOverlay || cameraStatus !== 'active' || !gesturesEnabled || !canvas) {
      if (canvas) {
        const ctx = canvas.getContext('2d')
        ctx?.clearRect(0, 0, canvas.width, canvas.height)
      }
      return
    }

    let cancelled = false
    let timerId: number | null = null

    const drawHands = () => {
      if (cancelled) return
      const rect = canvas.getBoundingClientRect()
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const targetW = Math.max(1, Math.round(rect.width * dpr))
      const targetH = Math.max(1, Math.round(rect.height * dpr))
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW
        canvas.height = targetH
      }

      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.clearRect(0, 0, targetW, targetH)
        const hands = readTrackedHandsVisual()
        for (const hand of hands) {
          const color = POSE_COLOR[hand.pose]
          const inside = isInsideArcadeBounds(hand.anchorX, hand.anchorY)

          // Skeleton bone segments
          ctx.strokeStyle = inside ? color : '#F87171'
          ctx.lineWidth = Math.max(1.2, 1.5 * dpr)
          ctx.beginPath()
          for (const [a, b] of HAND_CONNECTIONS) {
            const pA = hand.landmarks[a]
            const pB = hand.landmarks[b]
            if (!pA || !pB) continue
            ctx.moveTo(pA.x * targetW, pA.y * targetH)
            ctx.lineTo(pB.x * targetW, pB.y * targetH)
          }
          ctx.stroke()

          // Joint landmarks
          ctx.fillStyle = '#F8FAFC'
          for (let i = 0; i < hand.landmarks.length; i++) {
            const lm = hand.landmarks[i]
            const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20
            ctx.beginPath()
            ctx.arc(lm.x * targetW, lm.y * targetH, (isTip ? 2.4 : 1.5) * dpr, 0, Math.PI * 2)
            ctx.fill()
          }

          // Active anchor crosshair + coordinate badge
          const ax = hand.anchorX * targetW
          const ay = hand.anchorY * targetH
          ctx.strokeStyle = inside ? color : '#EF4444'
          ctx.lineWidth = 1.6 * dpr
          ctx.beginPath()
          ctx.arc(ax, ay, 5.5 * dpr, 0, Math.PI * 2)
          ctx.stroke()

          const tag = `${POSE_LABEL_ES[hand.pose]} ${Math.round(hand.anchorX * 100)},${Math.round(hand.anchorY * 100)}`
          ctx.font = `600 ${Math.round(9.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`
          const tw = ctx.measureText(tag).width + 8 * dpr
          const th = 14 * dpr
          const bx = Math.min(Math.max(4 * dpr, ax - tw / 2), targetW - tw - 4 * dpr)
          const by = Math.max(4 * dpr, ay - 22 * dpr)
          ctx.fillStyle = inside ? 'rgba(5, 6, 10, 0.78)' : 'rgba(153, 27, 27, 0.88)'
          ctx.fillRect(bx, by, tw, th)
          ctx.fillStyle = inside ? color : '#FEE2E2'
          ctx.fillText(tag, bx + 4 * dpr, by + 10.5 * dpr)
        }
      }

      timerId = window.setTimeout(drawHands, HAND_CANVAS_INTERVAL_MS)
    }

    drawHands()
    return () => {
      cancelled = true
      if (timerId !== null) window.clearTimeout(timerId)
    }
  }, [isPreviewOpen, showOverlay, cameraStatus, gesturesEnabled])

  // Backpressure-safe frame sampling loop (~6 FPS visible, 1 FPS hidden, strict 4s per-frame timeout)
  useEffect(() => {
    if (!mediaStream || cameraStatus !== 'active') return

    let cancelled = false
    let timerId: number | null = null
    let inFlightAbort: AbortController | null = null
    let frameTimeoutId: number | null = null

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return
      if (timerId !== null) window.clearTimeout(timerId)
      timerId = window.setTimeout(() => {
        timerId = null
        void captureAndSend()
      }, delayMs)
    }

    const captureAndSend = async () => {
      if (cancelled) return
      const started = performance.now()
      const video = videoRef.current
      const canvas = canvasRef.current

      if (video && canvas && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        const targetW = 640
        const targetH = Math.round((video.videoHeight / video.videoWidth) * targetW)
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW
          canvas.height = targetH
        }

        const ctx = canvas.getContext('2d')
        if (ctx) {
          ctx.save()
          ctx.scale(-1, 1)
          ctx.drawImage(video, -targetW, 0, targetW, targetH)
          ctx.restore()

          const blob = await new Promise<Blob | null>((resolve) => {
            canvas.toBlob(resolve, 'image/jpeg', 0.82)
          })

          if (blob && !cancelled) {
            const controller = new AbortController()
            inFlightAbort = controller
            frameTimeoutId = window.setTimeout(() => {
              controller.abort()
            }, FRAME_REQUEST_TIMEOUT_MS)
            try {
              await submitFrame(blob, controller.signal)
            } finally {
              if (frameTimeoutId !== null) {
                window.clearTimeout(frameTimeoutId)
                frameTimeoutId = null
              }
              if (inFlightAbort === controller) {
                inFlightAbort = null
              }
            }
          }
        }
      }

      if (!cancelled) {
        const elapsed = performance.now() - started
        const baseInterval = document.hidden ? HIDDEN_ANALYSIS_INTERVAL_MS : ANALYSIS_INTERVAL_MS
        const waitMs = Math.max(25, baseInterval - elapsed)
        scheduleNext(waitMs)
      }
    }

    const onVisibilityChange = () => {
      if (!document.hidden && !cancelled && !inFlightAbort) {
        scheduleNext(30)
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    scheduleNext(120)

    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisibilityChange)
      if (timerId !== null) window.clearTimeout(timerId)
      if (frameTimeoutId !== null) window.clearTimeout(frameTimeoutId)
      inFlightAbort?.abort()
    }
  }, [mediaStream, cameraStatus, submitFrame])

  const isCameraActive = cameraStatus === 'active'
  const isLive = isCameraActive && workerConnected && perception.modelsReady
  const statusDotClass = isLive
    ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]'
    : isCameraActive
      ? 'bg-amber-300 shadow-[0_0_8px_rgba(252,211,77,0.75)]'
      : 'bg-white/35'

  const heldEntries = [
    ...perception.holding.right.map((item) => ({ side: 'Der', ...item })),
    ...perception.holding.left.map((item) => ({ side: 'Izq', ...item })),
  ]

  const { overlay } = perception
  const isGameActive = gameHud.phase !== 'idle'
  const isPongActive = isGameActive && gameHud.gameId === 'neon_pong'
  const bounds = GAME_TRACKING_BOUNDS.arcadeBox
  const pongY = GAME_TRACKING_BOUNDS.pongY
  const exitY = GAME_TRACKING_BOUNDS.twoPalmsExitMaxTipY * 100
  const anyHandOutOfBounds = liveBridge.hands.some(
    (h) => !isInsideArcadeBounds(h.anchorX, h.anchorY),
  )

  const expressionLabel = !perception.personPresent
    ? '—'
    : !liveBridge.expression.calibrated
      ? 'Calibrando…'
      : capitalize(liveBridge.expression.state)

  return (
    <aside
      aria-label="Percepción visual"
      style={{
        top: 'max(0.75rem, env(safe-area-inset-top, 0px))',
        right: 'max(0.75rem, env(safe-area-inset-right, 0px))',
      }}
      className="pointer-events-none fixed z-30 flex flex-col items-end gap-2"
    >
      <canvas ref={canvasRef} className="hidden" aria-hidden="true" />

      {/* Keep panel mounted while stream is active so silent camera + gestures run with Zero-HUD! */}
      <div
        id={panelId}
        hidden={!isPreviewOpen}
        className={`sera-vision-panel pointer-events-auto max-h-[calc(100dvh-1.5rem)] overflow-y-auto rounded-2xl border border-white/10 bg-[#080A10]/88 shadow-[0_20px_50px_rgba(0,0,0,0.8)] backdrop-blur-md transition-[width] duration-200 ${
          hudExpanded
            ? 'w-[min(468px,calc(100vw-1.5rem))]'
            : 'w-[min(324px,calc(100vw-1.5rem))]'
        }`}
      >
        {/* Dedicated non-overlapping compact top bar (above video so controls never collide with LIVE pill) */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-white/8 px-2.5 py-2">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-black/50 px-2 py-0.5 text-[10px] font-medium tracking-wider text-[#F4F6FA] uppercase tabular-nums">
            <span className={`h-1.5 w-1.5 rounded-full ${statusDotClass}`} aria-hidden="true" />
            {isLive
              ? `LIVE · ${perception.fps.toFixed(0)} Hz`
              : isCameraActive
                ? 'CONECTANDO'
                : 'OFF'}
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              aria-pressed={proactiveEnabled}
              onClick={toggleProactive}
              className={`inline-flex min-h-6 items-center rounded-full border px-2 py-0.5 text-[10px] font-medium tracking-wide transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80 ${
                proactiveEnabled
                  ? 'border-sky-400/40 bg-sky-500/20 text-sky-100 hover:bg-sky-500/30'
                  : 'border-white/15 bg-black/45 text-white/60 hover:border-white/30'
              }`}
            >
              Auto
            </button>
            <button
              type="button"
              aria-pressed={gesturesEnabled}
              onClick={toggleGestures}
              className={`inline-flex min-h-6 items-center rounded-full border px-2 py-0.5 text-[10px] font-medium tracking-wide transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80 ${
                gesturesEnabled
                  ? 'border-emerald-400/40 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                  : 'border-white/15 bg-black/45 text-white/60 hover:border-white/30'
              }`}
            >
              Gestos
            </button>
            <button
              type="button"
              aria-pressed={showOverlay}
              onClick={toggleOverlay}
              className={`inline-flex min-h-6 items-center rounded-full border px-2 py-0.5 text-[10px] font-medium tracking-wide transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80 ${
                showOverlay
                  ? 'border-amber-300/40 bg-amber-400/15 text-amber-100 hover:bg-amber-400/25'
                  : 'border-white/15 bg-black/45 text-white/60 hover:border-white/30'
              }`}
            >
              Overlay
            </button>
            <button
              type="button"
              aria-pressed={hudExpanded}
              onClick={toggleHudExpanded}
              className={`inline-flex min-h-6 items-center rounded-full border px-2 py-0.5 text-[10px] font-medium tracking-wide transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80 ${
                hudExpanded
                  ? 'border-violet-400/50 bg-violet-500/25 text-violet-100 hover:bg-violet-500/35'
                  : 'border-white/15 bg-black/45 text-white/80 hover:border-white/35'
              }`}
            >
              HUD
            </button>
            {isCameraActive && (
              <button
                type="button"
                onClick={stopCamera}
                className="inline-flex min-h-6 items-center rounded-full border border-[#FF1F4B]/40 bg-black/50 px-2 py-0.5 text-[10px] font-medium tracking-wide text-[#FFE4EC] transition hover:bg-[#FF1F4B]/30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80"
              >
                Apagar
              </button>
            )}
            <button
              type="button"
              aria-label="Ocultar vista previa de cámara"
              onClick={() => void setPreviewOpen(false)}
              className="inline-flex min-h-6 items-center rounded-full border border-white/15 bg-black/50 px-1.5 py-0.5 text-[10px] font-medium text-white/80 transition hover:border-white/35 hover:text-white"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Live mirrored camera viewport + exact tracking limits + 21-point hand skeletons + YOLOE boxes */}
        <div className="relative aspect-video w-full bg-[#05060A]">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            aria-label="Cámara en vivo del navegador para percepción visual"
            className={`h-full w-full -scale-x-100 object-cover transition-opacity ${
              isCameraActive ? 'opacity-100' : 'opacity-0'
            }`}
          />

          {isCameraActive && showOverlay && (
            <svg
              aria-hidden="true"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              className="pointer-events-none absolute inset-0 h-full w-full"
            >
              {/* Exact real game tracking boundary box (8%..92% for Naves/Tank, 10%..90% Y-band for Pong) */}
              {isPongActive ? (
                <>
                  <line
                    x1="4"
                    y1={pongY.yMin * 100}
                    x2="96"
                    y2={pongY.yMin * 100}
                    stroke="rgba(56, 189, 248, 0.7)"
                    strokeWidth="0.4"
                    strokeDasharray="2 1.5"
                    vectorEffect="non-scaling-stroke"
                  />
                  <line
                    x1="4"
                    y1={pongY.yMax * 100}
                    x2="96"
                    y2={pongY.yMax * 100}
                    stroke="rgba(56, 189, 248, 0.7)"
                    strokeWidth="0.4"
                    strokeDasharray="2 1.5"
                    vectorEffect="non-scaling-stroke"
                  />
                </>
              ) : (
                <>
                  <rect
                    x={bounds.xMin * 100}
                    y={bounds.yMin * 100}
                    width={(bounds.xMax - bounds.xMin) * 100}
                    height={(bounds.yMax - bounds.yMin) * 100}
                    fill="none"
                    stroke={
                      anyHandOutOfBounds
                        ? 'rgba(248, 113, 113, 0.75)'
                        : isGameActive
                          ? 'rgba(56, 189, 248, 0.65)'
                          : 'rgba(148, 163, 184, 0.35)'
                    }
                    strokeWidth="0.4"
                    strokeDasharray="2 2"
                    vectorEffect="non-scaling-stroke"
                  />
                  {/* Subtle corner brackets marking exact 8%-92% game arena */}
                  <path
                    d="M8 13 V8 H13 M87 8 H92 V13 M8 87 V92 H13 M87 92 H92 V87"
                    fill="none"
                    stroke={anyHandOutOfBounds ? '#F87171' : '#38BDF8'}
                    strokeWidth="0.7"
                    vectorEffect="non-scaling-stroke"
                  />
                </>
              )}

              {/* Two-palms-up exit line (y = 68%) shown in HUD mode, games, or Party Mode */}
              {(hudExpanded || isGameActive || partyMode) && (
                <line
                  x1="8"
                  y1={exitY}
                  x2="92"
                  y2={exitY}
                  stroke="rgba(52, 211, 153, 0.35)"
                  strokeWidth="0.35"
                  strokeDasharray="1.2 1.8"
                  vectorEffect="non-scaling-stroke"
                />
              )}

              {overlay.faceBox && (
                <rect
                  x={overlay.faceBox.x * 100}
                  y={overlay.faceBox.y * 100}
                  width={overlay.faceBox.w * 100}
                  height={overlay.faceBox.h * 100}
                  fill="none"
                  stroke={perception.gaze.lookingAtCamera ? '#6EE7B7' : '#94A3B8'}
                  strokeWidth="0.45"
                  vectorEffect="non-scaling-stroke"
                />
              )}

              {overlay.gazeLine && (
                <>
                  <line
                    x1={overlay.gazeLine.x1 * 100}
                    y1={overlay.gazeLine.y1 * 100}
                    x2={overlay.gazeLine.x2 * 100}
                    y2={overlay.gazeLine.y2 * 100}
                    stroke={perception.gaze.lookingAtCamera ? '#6EE7B7' : '#94A3B8'}
                    strokeWidth="0.7"
                    vectorEffect="non-scaling-stroke"
                  />
                  <circle
                    cx={overlay.gazeLine.x2 * 100}
                    cy={overlay.gazeLine.y2 * 100}
                    r="1.15"
                    fill={perception.gaze.lookingAtCamera ? '#6EE7B7' : '#94A3B8'}
                  />
                </>
              )}

              {overlay.hands.map((hand, idx) => (
                <rect
                  key={`hand-${hand.side}-${idx}`}
                  x={hand.x * 100}
                  y={hand.y * 100}
                  width={hand.w * 100}
                  height={hand.h * 100}
                  fill="none"
                  stroke="#FCD34D"
                  strokeWidth="0.35"
                  strokeDasharray="2 1.5"
                  vectorEffect="non-scaling-stroke"
                />
              ))}

              {overlay.boxes.map((box, idx) => {
                const isHeld =
                  box.category === 'holding_left' || box.category === 'holding_right'
                const stroke = isHeld
                  ? '#FF1F4B'
                  : box.category === 'glasses'
                    ? '#FCD34D'
                    : '#CBD5E1'
                return (
                  <g key={`box-${box.label}-${idx}`}>
                    <rect
                      x={box.x * 100}
                      y={box.y * 100}
                      width={box.w * 100}
                      height={box.h * 100}
                      fill="none"
                      stroke={stroke}
                      strokeWidth="0.55"
                      vectorEffect="non-scaling-stroke"
                    />
                  </g>
                )
              })}
            </svg>
          )}

          {/* Live 21-point MediaPipe hand skeletons + coordinates */}
          <canvas
            ref={handCanvasRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full"
          />

          {isCameraActive && showOverlay && (
            <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
              {/* Subtle arena-bounds corner tag */}
              <span
                className={`absolute top-1.5 left-2 rounded px-1.5 py-0.5 font-mono text-[9px] backdrop-blur-sm ${
                  anyHandOutOfBounds
                    ? 'bg-red-900/80 text-red-100'
                    : 'bg-black/60 text-sky-200/90'
                }`}
              >
                {anyHandOutOfBounds
                  ? 'FUERA DE LÍMITE'
                  : isPongActive
                    ? 'ZONA PONG Y 10–90%'
                    : 'ZONA JUEGO 8–92%'}
              </span>

              {(hudExpanded || isGameActive || partyMode) && (
                <span
                  style={{ top: `${exitY - 6}%` }}
                  className="absolute right-2 rounded bg-black/55 px-1 py-0.5 font-mono text-[8.5px] text-emerald-300/85"
                >
                  ↑ 2 palmas salir
                </span>
              )}

              {overlay.boxes.map((box, idx) => {
                const isHeld =
                  box.category === 'holding_left' || box.category === 'holding_right'
                return (
                  <span
                    key={`lbl-${box.label}-${idx}`}
                    style={{
                      left: `${Math.min(76, Math.max(1, box.x * 100))}%`,
                      top: `${Math.max(2, box.y * 100 - 8)}%`,
                    }}
                    className={`absolute rounded px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap backdrop-blur-sm ${
                      isHeld
                        ? 'bg-[#FF1F4B]/85 text-white'
                        : box.category === 'glasses'
                          ? 'bg-amber-400/85 text-black'
                          : 'bg-black/70 text-white/90'
                    }`}
                  >
                    {box.label} {Math.round(box.confidence * 100)}%
                  </span>
                )
              })}
            </div>
          )}

          {!isCameraActive && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center">
              {cameraStatus === 'requesting' ? (
                <>
                  <span className="text-xs font-medium text-[#F4F6FA]">
                    Solicitando permiso de cámara...
                  </span>
                  <span className="text-[11px] text-[#8A94A6]">
                    Acepta el acceso en la barra del navegador
                  </span>
                </>
              ) : (
                <>
                  <span className="text-xs font-medium text-[#F4F6FA]">
                    {cameraError ?? 'Cámara del navegador detenida'}
                  </span>
                  <button
                    type="button"
                    onClick={() => void requestCamera()}
                    className="min-h-8 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-[11px] font-medium text-[#F4F6FA] transition hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80"
                  >
                    Permitir cámara
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {/* Size-aware telemetry grid: 1 column in Compact mode, auto 2 columns in Expanded HUD (@container) */}
        <div aria-live="off" className="px-3 py-2.5 text-xs">
          <div className="sera-vision-telemetry-grid">
            {/* 1. Mirada */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[#8A94A6]">Mirada</span>
              <span
                className={`inline-flex items-center gap-1.5 font-medium tabular-nums ${
                  perception.gaze.lookingAtCamera && perception.personPresent
                    ? 'text-emerald-300'
                    : 'text-[#F4F6FA]'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    perception.gaze.lookingAtCamera && perception.personPresent
                      ? 'bg-emerald-400'
                      : 'bg-white/30'
                  }`}
                  aria-hidden="true"
                />
                {formatGazeLabel(
                  perception.gaze.lookingAtCamera,
                  perception.gaze.direction,
                  perception.personPresent,
                )}
                {perception.personPresent && (
                  <span className="text-[10px] text-[#8A94A6]">
                    {Math.round(perception.gaze.confidence * 100)}%
                  </span>
                )}
              </span>
            </div>

            {/* 2. Expresión facial (MediaPipe blendshapes) */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[#8A94A6]">Expresión</span>
              <span className="inline-flex items-center gap-1 font-medium text-[#F4F6FA] tabular-nums">
                {expressionLabel}
                {perception.personPresent &&
                  liveBridge.expression.calibrated &&
                  liveBridge.expression.confidence > 0 && (
                    <span className="text-[10px] text-[#8A94A6]">
                      {Math.round(liveBridge.expression.confidence * 100)}%
                    </span>
                  )}
              </span>
            </div>

            {/* 3. Género estimado */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[#8A94A6]">Género</span>
              <span className="inline-flex items-center gap-1.5 font-medium text-[#F4F6FA] tabular-nums">
                {!perception.personPresent ? '—' : capitalize(perception.gender.label)}
                {perception.personPresent && perception.gender.confidence > 0 && (
                  <span className="text-[10px] text-[#8A94A6]">
                    {Math.round(perception.gender.confidence * 100)}%
                  </span>
                )}
              </span>
            </div>

            {/* 4. Lentes */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[#8A94A6]">Lentes</span>
              <span
                className={`inline-flex items-center gap-1.5 font-medium tabular-nums ${
                  perception.wearingGlasses ? 'text-[#F4F6FA]' : 'text-[#8A94A6]'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    perception.wearingGlasses ? 'bg-amber-300' : 'bg-white/20'
                  }`}
                  aria-hidden="true"
                />
                {!perception.personPresent ? '—' : perception.wearingGlasses ? 'Sí' : 'No'}
                {perception.wearingGlasses && perception.glassesConfidence > 0 && (
                  <span className="text-[10px] text-[#8A94A6]">
                    {Math.round(perception.glassesConfidence * 100)}%
                  </span>
                )}
              </span>
            </div>

            {/* 5. Prenda superior + color */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[#8A94A6]">Prenda</span>
              {perception.upperGarment ? (
                <div className="flex items-center gap-1.5 font-medium text-[#F4F6FA]">
                  <span
                    className="h-3 w-3 rounded-full border border-white/25"
                    style={{ backgroundColor: perception.upperGarment.primaryHex }}
                    aria-hidden="true"
                  />
                  <span>{capitalize(perception.upperGarment.primaryColor)}</span>
                  {perception.upperGarment.secondaryColor && (
                    <>
                      <span
                        className="h-2.5 w-2.5 rounded-full border border-white/20"
                        style={{
                          backgroundColor:
                            perception.upperGarment.secondaryHex ?? '#888888',
                        }}
                        aria-hidden="true"
                      />
                      <span className="text-[10px] text-[#8A94A6]">
                        / {perception.upperGarment.secondaryColor}
                      </span>
                    </>
                  )}
                </div>
              ) : (
                <span className="text-[11px] text-[#8A94A6]">—</span>
              )}
            </div>

            {/* 6. Manos & gesto en vivo */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[#8A94A6]">Manos / Gesto</span>
              <span
                className={`inline-flex items-center gap-1.5 font-medium tabular-nums ${
                  anyHandOutOfBounds
                    ? 'text-red-300'
                    : liveBridge.hands.length > 0
                      ? 'text-sky-200'
                      : 'text-[#8A94A6]'
                }`}
              >
                {!gesturesEnabled
                  ? 'Desactivado'
                  : !gesturesReady
                    ? 'Cargando…'
                    : `${liveBridge.hands.length} · ${formatGestureModeLabel(activeGesture, liveBridge)}`}
              </span>
            </div>

            {/* Gorra (cuando se detecta) */}
            {perception.hat?.present && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#8A94A6]">Gorra</span>
                <div className="flex items-center gap-1.5 font-medium text-[#F4F6FA]">
                  {perception.hat.hex && (
                    <span
                      className="h-3 w-3 rounded-full border border-white/25"
                      style={{ backgroundColor: perception.hat.hex }}
                      aria-hidden="true"
                    />
                  )}
                  <span>{perception.hat.color ? capitalize(perception.hat.color) : 'Sí'}</span>
                </div>
              </div>
            )}

            {/* Expanded HUD-only deep telemetry rows */}
            {hudExpanded && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[#8A94A6]">Ángulo cabeza</span>
                  <span className="font-mono text-[11px] text-[#F4F6FA] tabular-nums">
                    {perception.personPresent
                      ? `Y ${Math.round(perception.gaze.yaw)}° · P ${Math.round(perception.gaze.pitch)}°`
                      : '—'}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[#8A94A6]">Voz / Oído</span>
                  <span
                    className={`font-medium ${
                      isHearingSpeech ? 'text-emerald-300' : 'text-[#F4F6FA]'
                    }`}
                  >
                    {formatVoiceState(micStatus, isHearingSpeech, waitingMore, avatarMode)}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[#8A94A6]">Modo activo</span>
                  <span className="font-medium text-sky-200">
                    {formatGameLabel(gameHud.gameId, gameHud.phase, partyMode)}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[#8A94A6]">Ánimo Sera</span>
                  <span className="truncate font-medium text-[#F4F6FA]">
                    {sessionMood?.dominantTone ? capitalize(sessionMood.dominantTone) : 'Tranquila'}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[#8A94A6]">Zona límites</span>
                  <span
                    className={`font-mono text-[10px] tabular-nums ${
                      anyHandOutOfBounds ? 'text-red-300' : 'text-emerald-300'
                    }`}
                  >
                    {anyHandOutOfBounds
                      ? 'Fuera (8–92%)'
                      : isPongActive
                        ? 'OK · Y 10–90%'
                        : 'OK · XY 8–92%'}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[#8A94A6]">Visión IA</span>
                  <span className="font-mono text-[10px] text-[#CBD5E1] tabular-nums">
                    {lastFrameLatencyMs > 0 ? `${lastFrameLatencyMs} ms` : '—'} ·{' '}
                    {perception.detectorBackend || 'local'}
                  </span>
                </div>
              </>
            )}

            {/* En mano (full width in 2-col HUD) */}
            <div className="sera-vision-telemetry-span-full flex items-start justify-between gap-2">
              <span className="pt-0.5 text-[11px] text-[#8A94A6]">En mano</span>
              {heldEntries.length > 0 ? (
                <ul className="flex flex-wrap justify-end gap-1">
                  {heldEntries.map((item) => (
                    <li
                      key={`${item.side}-${item.label}`}
                      className="rounded-full border border-[#FF1F4B]/35 bg-[#FF1F4B]/12 px-2 py-0.5 text-[11px] text-[#FFE4EC]"
                    >
                      {item.side}: {item.label} {Math.round(item.confidence * 100)}%
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="text-[11px] text-[#8A94A6]">Nada</span>
              )}
            </div>

            {/* Otros objetos (full width in 2-col HUD) */}
            <div className="sera-vision-telemetry-span-full flex items-start justify-between gap-2">
              <span className="pt-0.5 text-[11px] text-[#8A94A6]">Otros objetos</span>
              {perception.nearbyObjects.length > 0 ? (
                <ul className="flex flex-wrap justify-end gap-1">
                  {perception.nearbyObjects.map((item) => (
                    <li
                      key={item.label}
                      className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[11px] text-[#F4F6FA]"
                    >
                      {capitalize(item.label)}{' '}
                      {hudExpanded ? `${Math.round(item.confidence * 100)}%` : ''}
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="text-[11px] text-[#8A94A6]">Ninguno</span>
              )}
            </div>
          </div>

          {/* On-demand disclosure for full gesture & tracking limits legend */}
          {hudExpanded ? (
            <details className="mt-2 border-t border-white/8 pt-2 text-[10px] text-[#8A94A6]">
              <summary className="cursor-pointer select-none font-medium text-[#CBD5E1] hover:text-white">
                Guía de gestos y límites de cámara
              </summary>
              <ul className="mt-1.5 space-y-1 text-[10px] leading-relaxed text-[#94A3B8]">
                <li>• Naves / Tank: mantén las manos dentro del cuadro azul 8–92% (2 pinzas en Naves; pinza mueve y palma/puño dispara en Tank).</li>
                <li>• Pong: mueve una mano arriba/abajo entre 10–90% vertical.</li>
                <li>• Salir de juego o Modo Fiesta: sube ambas palmas por encima de la línea verde (68%).</li>
                <li>• Modo Fiesta DJ: ✋+pinza cambia tema · ✋+✌️ volumen · 🤘+✋ llama a Sera.</li>
              </ul>
            </details>
          ) : (
            <div className="mt-2 flex items-center justify-between border-t border-white/8 pt-2 text-[10px] text-[#8A94A6]">
              <span>Pinza: girar · V: zoom · HUD: radar completo</span>
              <span>Tecla V</span>
            </div>
          )}
        </div>
      </div>
    </aside>
  )
}
