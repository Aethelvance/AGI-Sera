import { FaceLandmarker, FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision'
import { FacialEmotionStabilizer } from '../../domain/FacialEmotionStabilizer'
import { classifyHandVisuals, HandGestureController } from '../../domain/HandGesture'
import type { ActiveGestureMode, HandLandmarkPoint } from '../../domain/HandGesture'
import {
  isGameInputLocked,
  isPartyZoomLocked,
  publishDjBoothCallState,
  publishDjGestureState,
  publishDualPinchState,
  publishFacialExpressionState,
  publishPrimaryHandState,
  publishTankControlState,
  publishTrackedHandsVisual,
  publishTwoPalmsUpState,
  pushGestureCameraDelta,
  pushVictoryVolumeDelta,
  resetDualPinchState,
  resetGestureCameraDelta,
} from '../state/gestureBridge'

const WASM_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm'
const HAND_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task'
const FACE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task'
const FACE_SAMPLE_INTERVAL_MS = 125

/**
 * Runs MediaPipe HandLandmarker (30-60 FPS) and FaceLandmarker Blendshapes (~8 Hz)
 * locally inside the browser for zero-latency 3D gestures and jitter-free facial emotion cues.
 */
export class BrowserHandGestureTracker {
  private landmarker: HandLandmarker | null = null
  private faceLandmarker: FaceLandmarker | null = null
  private initPromise: Promise<void> | null = null
  private readonly controller = new HandGestureController()
  private readonly emotionStabilizer = new FacialEmotionStabilizer()
  private rafId: number | null = null
  private lastVideoTime = -1
  private lastDetectTimestampMs = 0
  private lastDetectErrorLogMs = 0
  private lastFaceSampleMs = 0
  private lastMode: ActiveGestureMode = 'none'
  private disposed = false

  async init(): Promise<void> {
    if (this.landmarker || this.disposed) return
    if (this.initPromise) {
      return this.initPromise
    }
    this.initPromise = this.initInternal().finally(() => {
      this.initPromise = null
    })
    return this.initPromise
  }

  private async initInternal(): Promise<void> {
    const vision = await FilesetResolver.forVisionTasks(WASM_CDN)
    if (this.disposed) return

    let createdHand: HandLandmarker | null = null
    try {
      createdHand = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: HAND_MODEL_URL,
          delegate: 'GPU',
        },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      })
    } catch {
      // Fallback gracefully to CPU WASM on mobile GPUs that restrict WebGL2 delegates
      createdHand = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: HAND_MODEL_URL,
          delegate: 'CPU',
        },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      })
    }

    if (this.disposed) {
      createdHand?.close()
      return
    }
    if (this.landmarker) {
      this.landmarker.close()
    }
    this.landmarker = createdHand

    // Lazily mount FaceLandmarker (52 blendshapes) for stabilized facial emotion without blocking hand gestures
    if (!this.disposed && !this.faceLandmarker) {
      let createdFace: FaceLandmarker | null = null
      try {
        createdFace = await FaceLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: FACE_MODEL_URL,
            delegate: 'GPU',
          },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: true,
          minFaceDetectionConfidence: 0.55,
          minFacePresenceConfidence: 0.55,
          minTrackingConfidence: 0.55,
        })
      } catch {
        try {
          createdFace = await FaceLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: FACE_MODEL_URL,
              delegate: 'CPU',
            },
            runningMode: 'VIDEO',
            numFaces: 1,
            outputFaceBlendshapes: true,
            minFaceDetectionConfidence: 0.55,
            minFacePresenceConfidence: 0.55,
            minTrackingConfidence: 0.55,
          })
        } catch {
          createdFace = null
        }
      }
      if (this.disposed) {
        createdFace?.close()
        return
      }
      this.faceLandmarker = createdFace
    }
  }

  start(
    getVideo: () => HTMLVideoElement | null,
    onModeChange: (mode: ActiveGestureMode) => void,
  ): void {
    this.stop()
    this.controller.reset()
    this.emotionStabilizer.reset()
    resetGestureCameraDelta()
    this.lastVideoTime = -1
    this.lastFaceSampleMs = 0
    this.lastMode = 'none'

    const tick = () => {
      if (this.disposed) return
      const video = getVideo()
      if (
        this.landmarker &&
        video &&
        video.readyState >= 2 &&
        video.videoWidth > 0 &&
        video.currentTime !== this.lastVideoTime
      ) {
        this.lastVideoTime = video.currentTime
        // MediaPipe VIDEO mode requires strictly monotonically increasing timestamps
        const nowMs = Math.max(this.lastDetectTimestampMs + 1, performance.now())
        this.lastDetectTimestampMs = nowMs

        let result: ReturnType<HandLandmarker['detectForVideo']> | null = null
        try {
          result = this.landmarker.detectForVideo(video, nowMs)
        } catch (err) {
          if (nowMs - this.lastDetectErrorLogMs >= 5000) {
            this.lastDetectErrorLogMs = nowMs
            console.warn('[sera-gestures] transient HandLandmarker error recovered:', err)
          }
          this.rafId = window.requestAnimationFrame(tick)
          return
        }

        // Gentle ~8 Hz facial blendshape stabilization (zero FPS impact on 60 FPS particles)
        if (this.faceLandmarker && nowMs - this.lastFaceSampleMs >= FACE_SAMPLE_INTERVAL_MS) {
          const dtFaceSec =
            this.lastFaceSampleMs > 0 ? (nowMs - this.lastFaceSampleMs) / 1000 : FACE_SAMPLE_INTERVAL_MS / 1000
          this.lastFaceSampleMs = nowMs
          try {
            const faceRes = this.faceLandmarker.detectForVideo(video, nowMs)
            const categories = faceRes.faceBlendshapes?.[0]?.categories
            if (categories && categories.length > 0) {
              const map: Record<string, number> = {}
              for (const cat of categories) {
                map[cat.categoryName] = cat.score
              }
              publishFacialExpressionState(this.emotionStabilizer.update(map, dtFaceSec))
            }
          } catch {
            // Non-fatal face inference glitch: keep hand tracking running smoothly
          }
        }

        const hands: HandLandmarkPoint[][] = (result.landmarks ?? []).map((hand) =>
          hand.map((lm) => ({
            // Mirror X to match the horizontally flipped streamer <video>
            x: 1 - lm.x,
            y: lm.y,
            z: lm.z,
          })),
        )

        const cmd = this.controller.update(hands)
        publishTrackedHandsVisual(classifyHandVisuals(hands))
        publishDualPinchState(cmd.dualPinch)
        publishPrimaryHandState(cmd.primaryHand)
        publishTankControlState(cmd.tankControl)
        publishTwoPalmsUpState(cmd.twoPalmsUp)
        publishDjGestureState(cmd.djGesture)
        publishDjBoothCallState(cmd.djBoothCall)

        if (!isGameInputLocked()) {
          if (cmd.djVolumeDelta !== 0) {
            // Two-hand combo (✋ open palm up + ✌️ Victory V up/down) drives live volume fader up to 200%
            pushVictoryVolumeDelta(cmd.djVolumeDelta)
          } else if (cmd.deltaAzimuth !== 0 || cmd.deltaPolar !== 0 || cmd.deltaDolly !== 0) {
            pushGestureCameraDelta(cmd.deltaAzimuth, cmd.deltaPolar, isPartyZoomLocked() ? 0 : cmd.deltaDolly)
          }
        }

        if (cmd.mode !== this.lastMode) {
          this.lastMode = cmd.mode
          onModeChange(cmd.mode)
        }
      }

      this.rafId = window.requestAnimationFrame(tick)
    }

    this.rafId = window.requestAnimationFrame(tick)
  }

  stop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    this.controller.reset()
    this.emotionStabilizer.reset()
    resetGestureCameraDelta()
    resetDualPinchState()
    this.lastMode = 'none'
  }

  dispose(): void {
    this.disposed = true
    this.stop()
    this.landmarker?.close()
    this.landmarker = null
    this.faceLandmarker?.close()
    this.faceLandmarker = null
  }
}
