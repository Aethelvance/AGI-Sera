import { useEffect, useId, useRef } from 'react'
import type { ActiveGestureMode } from '../../domain/HandGesture'
import { BrowserHandGestureTracker } from '../mediapipe/BrowserHandGestureTracker'
import { useVisionStore } from '../state/useVisionStore'

const ANALYSIS_INTERVAL_MS = 165

function formatGazeLabel(lookingAtCamera: boolean, direction: string, personPresent: boolean): string {
  if (!personPresent) return 'Sin persona'
  if (lookingAtCamera) return 'Mirándote'
  switch (direction) {
    case 'izquierda':
      return 'Mirando a la izquierda'
    case 'derecha':
      return 'Mirando a la derecha'
    case 'arriba':
      return 'Mirando arriba'
    case 'abajo':
      return 'Mirando abajo'
    default:
      return 'Mirada desviada'
  }
}

function formatGestureBadge(mode: ActiveGestureMode): string | null {
  switch (mode) {
    case 'orbit':
      return 'Girando · Pinza'
    case 'zoom_v':
      return 'Zoom · V'
    case 'zoom_two_hands':
      return 'Zoom · 2 manos'
    default:
      return null
  }
}

function capitalize(text: string): string {
  if (!text) return text
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function VisionStreamerOverlay() {
  const panelId = useId()
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const trackerRef = useRef<BrowserHandGestureTracker | null>(null)

  const isPreviewOpen = useVisionStore((s) => s.isPreviewOpen)
  const showOverlay = useVisionStore((s) => s.showOverlay)
  const gesturesEnabled = useVisionStore((s) => s.gesturesEnabled)
  const proactiveEnabled = useVisionStore((s) => s.proactiveEnabled)
  const activeGesture = useVisionStore((s) => s.activeGesture)
  const cameraStatus = useVisionStore((s) => s.cameraStatus)
  const cameraError = useVisionStore((s) => s.cameraError)
  const workerConnected = useVisionStore((s) => s.workerConnected)
  const mediaStream = useVisionStore((s) => s.mediaStream)
  const perception = useVisionStore((s) => s.perception)
  const togglePreview = useVisionStore((s) => s.togglePreview)
  const requestCamera = useVisionStore((s) => s.requestCamera)
  const stopCamera = useVisionStore((s) => s.stopCamera)
  const toggleOverlay = useVisionStore((s) => s.toggleOverlay)
  const toggleGestures = useVisionStore((s) => s.toggleGestures)
  const toggleProactive = useVisionStore((s) => s.toggleProactive)
  const setGesturesReady = useVisionStore((s) => s.setGesturesReady)
  const setActiveGesture = useVisionStore((s) => s.setActiveGesture)
  const submitFrame = useVisionStore((s) => s.submitFrame)

  // Keyboard shortcut (V) for fast toggle (mirrors future double-clap trigger)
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

  // Local 30-60 FPS MediaPipe HandLandmarker in browser for silky 3D swarm orbit & zoom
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

  // Backpressure-safe frame sampling loop (~6 FPS JPEG -> Go -> Python AI worker)
  useEffect(() => {
    if (!mediaStream || cameraStatus !== 'active') return

    let cancelled = false
    let timerId: number | null = null
    let inFlightAbort: AbortController | null = null

    const captureAndSend = async () => {
      if (cancelled) return
      const started = performance.now()
      const video = videoRef.current
      const canvas = canvasRef.current

      if (video && canvas && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        const targetW = 480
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
            canvas.toBlob(resolve, 'image/jpeg', 0.72)
          })

          if (blob && !cancelled) {
            inFlightAbort = new AbortController()
            await submitFrame(blob, inFlightAbort.signal)
          }
        }
      }

      if (!cancelled) {
        const elapsed = performance.now() - started
        const waitMs = Math.max(25, ANALYSIS_INTERVAL_MS - elapsed)
        timerId = window.setTimeout(() => {
          void captureAndSend()
        }, waitMs)
      }
    }

    timerId = window.setTimeout(() => {
      void captureAndSend()
    }, 120)

    return () => {
      cancelled = true
      if (timerId !== null) window.clearTimeout(timerId)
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

  const gestureBadge = formatGestureBadge(activeGesture)
  const { overlay } = perception

  return (
    <aside
      aria-label="Percepción visual"
      className="pointer-events-none fixed top-5 right-5 z-30 flex flex-col items-end gap-2.5"
    >
      <canvas ref={canvasRef} className="hidden" aria-hidden="true" />

      <div className="pointer-events-auto flex items-center gap-2">
        {gestureBadge && (
          <span
            aria-live="off"
            className="rounded-full border border-white/20 bg-white/10 px-2.5 py-1.5 text-[11px] font-medium tracking-wide text-[#F4F6FA] backdrop-blur-md"
          >
            {gestureBadge}
          </span>
        )}
        <button
          type="button"
          aria-expanded={isPreviewOpen}
          aria-controls={panelId}
          onClick={() => void togglePreview()}
          className="inline-flex min-h-9 min-w-9 items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-2 text-xs font-medium tracking-wide text-[#F4F6FA] backdrop-blur-md transition hover:border-white/20 hover:bg-white/[0.08] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80"
        >
          <span className={`h-2 w-2 rounded-full transition-colors ${statusDotClass}`} aria-hidden="true" />
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            className="h-3.5 w-3.5 text-white/80"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M15 10.5l4.5-2.6a.75.75 0 011.125.65v6.9a.75.75 0 01-1.125.65L15 13.5m-9.75 4.5h7.5A2.25 2.25 0 0015 15.75v-7.5A2.25 2.25 0 0012.75 6h-7.5A2.25 2.25 0 003 8.25v7.5A2.25 2.25 0 005.25 18z"
            />
          </svg>
          <span>Cámara</span>
        </button>
      </div>

      {/* Keep panel mounted while stream is active so hiding PiP stays instant */}
      <div
        id={panelId}
        hidden={!isPreviewOpen}
        className="pointer-events-auto w-[316px] overflow-hidden rounded-2xl border border-white/10 bg-white/[0.04] shadow-[0_20px_50px_rgba(0,0,0,0.75)] backdrop-blur-md"
      >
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
                  strokeWidth="0.4"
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

          {isCameraActive && showOverlay && (
            <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
              {overlay.boxes.map((box, idx) => {
                const isHeld =
                  box.category === 'holding_left' || box.category === 'holding_right'
                return (
                  <span
                    key={`lbl-${box.label}-${idx}`}
                    style={{
                      left: `${Math.min(78, Math.max(1, box.x * 100))}%`,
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

          {/* Top-left live pill */}
          <div className="pointer-events-none absolute top-2.5 left-2.5 flex items-center gap-1.5 rounded-full border border-white/10 bg-black/55 px-2.5 py-1 text-[10px] font-medium tracking-wider text-[#F4F6FA] uppercase backdrop-blur-sm tabular-nums">
            <span className={`h-1.5 w-1.5 rounded-full ${statusDotClass}`} aria-hidden="true" />
            {isLive
              ? `LIVE · ${perception.fps.toFixed(0)} Hz`
              : isCameraActive
                ? 'CONECTANDO IA'
                : 'CÁMARA OFF'}
          </div>

          {/* Top-right controls inside viewport */}
          <div className="absolute top-2 right-2 flex items-center gap-1">
            <button
              type="button"
              aria-pressed={proactiveEnabled}
              onClick={toggleProactive}
              className={`inline-flex min-h-7 items-center rounded-full border px-2 py-1 text-[10px] font-medium tracking-wide backdrop-blur-sm transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80 ${
                proactiveEnabled
                  ? 'border-sky-400/40 bg-sky-500/20 text-sky-100 hover:bg-sky-500/30'
                  : 'border-white/15 bg-black/55 text-white/65 hover:border-white/30'
              }`}
            >
              Auto
            </button>
            <button
              type="button"
              aria-pressed={gesturesEnabled}
              onClick={toggleGestures}
              className={`inline-flex min-h-7 items-center rounded-full border px-2 py-1 text-[10px] font-medium tracking-wide backdrop-blur-sm transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80 ${
                gesturesEnabled
                  ? 'border-emerald-400/40 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                  : 'border-white/15 bg-black/55 text-white/65 hover:border-white/30'
              }`}
            >
              Gestos
            </button>
            <button
              type="button"
              aria-pressed={showOverlay}
              onClick={toggleOverlay}
              className="inline-flex min-h-7 items-center rounded-full border border-white/15 bg-black/55 px-2 py-1 text-[10px] font-medium tracking-wide text-white/85 backdrop-blur-sm transition hover:border-white/30 hover:bg-black/75 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80"
            >
              Overlay
            </button>
            {isCameraActive && (
              <button
                type="button"
                onClick={stopCamera}
                className="inline-flex min-h-7 items-center rounded-full border border-[#FF1F4B]/40 bg-black/60 px-2 py-1 text-[10px] font-medium tracking-wide text-[#FFE4EC] backdrop-blur-sm transition hover:bg-[#FF1F4B]/30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80"
              >
                Apagar
              </button>
            )}
          </div>
        </div>

        {/* Clean perceptual telemetry rows */}
        <div aria-live="off" className="space-y-2 px-3.5 py-3 text-xs">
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

          {/* 2. Género estimado */}
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-[#8A94A6]">Género</span>
            <span className="inline-flex items-center gap-1.5 font-medium text-[#F4F6FA] tabular-nums">
              {!perception.personPresent
                ? '—'
                : capitalize(perception.gender.label)}
              {perception.personPresent && perception.gender.confidence > 0 && (
                <span className="text-[10px] text-[#8A94A6]">
                  {Math.round(perception.gender.confidence * 100)}%
                </span>
              )}
            </span>
          </div>

          {/* 3. Prenda superior + color */}
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-[#8A94A6]">Prenda superior</span>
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
                    <span className="text-[11px] text-[#8A94A6]">
                      / {perception.upperGarment.secondaryColor}
                    </span>
                  </>
                )}
              </div>
            ) : (
              <span className="text-[11px] text-[#8A94A6]">—</span>
            )}
          </div>

          {/* 3b. Gorra + color (cuando se detecta) */}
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

          {/* 4. Lentes (Sí / No) */}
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

          {/* 5. En mano */}
          <div className="flex items-start justify-between gap-2">
            <span className="pt-0.5 text-[11px] text-[#8A94A6]">En mano</span>
            {heldEntries.length > 0 ? (
              <ul className="flex flex-wrap justify-end gap-1">
                {heldEntries.map((item) => (
                  <li
                    key={`${item.side}-${item.label}`}
                    className="rounded-full border border-[#FF1F4B]/35 bg-[#FF1F4B]/12 px-2 py-0.5 text-[11px] text-[#FFE4EC]"
                  >
                    {item.side}: {item.label}
                  </li>
                ))}
              </ul>
            ) : (
              <span className="text-[11px] text-[#8A94A6]">Nada</span>
            )}
          </div>

          {/* 6. Otros objetos */}
          <div className="flex items-start justify-between gap-2">
            <span className="pt-0.5 text-[11px] text-[#8A94A6]">Otros objetos</span>
            {perception.nearbyObjects.length > 0 ? (
              <ul className="flex flex-wrap justify-end gap-1">
                {perception.nearbyObjects.map((item) => (
                  <li
                    key={item.label}
                    className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[11px] text-[#F4F6FA]"
                  >
                    {capitalize(item.label)}
                  </li>
                ))}
              </ul>
            ) : (
              <span className="text-[11px] text-[#8A94A6]">Ninguno</span>
            )}
          </div>

          <div className="flex items-center justify-between border-t border-white/8 pt-2 text-[10px] text-[#8A94A6]">
            <span>Pinza: girar · V / 2 pinzas: zoom</span>
            <span>Tecla V</span>
          </div>
        </div>
      </div>
    </aside>
  )
}
