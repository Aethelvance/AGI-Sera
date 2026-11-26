import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision'
import { HandGestureController } from '../../domain/HandGesture'
import type { ActiveGestureMode, HandLandmarkPoint } from '../../domain/HandGesture'
import {
  isGameInputLocked,
  isPartyZoomLocked,
  publishDjGestureState,
  publishDualPinchState,
  publishPrimaryHandState,
  publishTankControlState,
  publishTwoPalmsUpState,
  pushGestureCameraDelta,
  pushVictoryVolumeDelta,
  resetDualPinchState,
  resetGestureCameraDelta,
} from '../state/gestureBridge'

const WASM_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm'
const HAND_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task'

/**
 * Runs MediaPipe HandLandmarker locally inside the browser at 30-60 FPS over the
 * active <video> element for zero-latency 3D cloud orbiting (Pinch) and zooming (V / 2-hand Pinch).
 */
export class BrowserHandGestureTracker {
  private landmarker: HandLandmarker | null = null
  private readonly controller = new HandGestureController()
  private rafId: number | null = null
  private lastVideoTime = -1
  private lastMode: ActiveGestureMode = 'none'
  private disposed = false

  async init(): Promise<void> {
    if (this.landmarker || this.disposed) return
    const vision = await FilesetResolver.forVisionTasks(WASM_CDN)
    try {
      this.landmarker = await HandLandmarker.createFromOptions(vision, {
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
      this.landmarker = await HandLandmarker.createFromOptions(vision, {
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
  }

  start(
    getVideo: () => HTMLVideoElement | null,
    onModeChange: (mode: ActiveGestureMode) => void,
  ): void {
    this.stop()
    this.controller.reset()
    resetGestureCameraDelta()
    this.lastVideoTime = -1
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
        const result = this.landmarker.detectForVideo(video, performance.now())

        const hands: HandLandmarkPoint[][] = (result.landmarks ?? []).map((hand) =>
          hand.map((lm) => ({
            // Mirror X to match the horizontally flipped streamer <video>
            x: 1 - lm.x,
            y: lm.y,
            z: lm.z,
          })),
        )

        const cmd = this.controller.update(hands)
        publishDualPinchState(cmd.dualPinch)
        publishPrimaryHandState(cmd.primaryHand)
        publishTankControlState(cmd.tankControl)
        publishTwoPalmsUpState(cmd.twoPalmsUp)
        publishDjGestureState(cmd.djGesture)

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
    resetGestureCameraDelta()
    resetDualPinchState()
    this.lastMode = 'none'
  }

  dispose(): void {
    this.disposed = true
    this.stop()
    this.landmarker?.close()
    this.landmarker = null
  }
}
