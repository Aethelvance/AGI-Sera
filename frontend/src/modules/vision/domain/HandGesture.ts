export type ActiveGestureMode = 'none' | 'orbit' | 'zoom_v' | 'zoom_two_hands'

export interface HandLandmarkPoint {
  readonly x: number
  readonly y: number
  readonly z: number
}

export interface CameraGestureCommand {
  readonly mode: ActiveGestureMode
  readonly deltaAzimuth: number
  readonly deltaPolar: number
  readonly deltaDolly: number
}

export const IDLE_GESTURE_COMMAND: CameraGestureCommand = {
  mode: 'none',
  deltaAzimuth: 0,
  deltaPolar: 0,
  deltaDolly: 0,
}

interface ClassifiedHand {
  readonly isPinching: boolean
  readonly isVictoryV: boolean
  readonly anchorX: number
  readonly anchorY: number
}

function dist2D(a: HandLandmarkPoint, b: HandLandmarkPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function classifySingleHand(
  lms: readonly HandLandmarkPoint[],
  wasPinching: boolean,
): ClassifiedHand | null {
  if (lms.length < 21) return null

  const wrist = lms[0]
  const thumbTip = lms[4]
  const indexPip = lms[6]
  const indexTip = lms[8]
  const middleMcp = lms[9]
  const middlePip = lms[10]
  const middleTip = lms[12]
  const ringPip = lms[14]
  const ringTip = lms[16]
  const pinkyPip = lms[18]
  const pinkyTip = lms[20]

  const palmSize = Math.max(0.04, dist2D(wrist, middleMcp))
  const pinchDist = dist2D(thumbTip, indexTip)

  // Hysteresis prevents pinch flicker during fast hand movement
  const pinchThreshold = wasPinching ? palmSize * 0.56 : palmSize * 0.42
  const isPinching = pinchDist < pinchThreshold

  const indexExtended = dist2D(indexTip, wrist) > dist2D(indexPip, wrist) * 1.16
  const middleExtended = dist2D(middleTip, wrist) > dist2D(middlePip, wrist) * 1.16
  const ringCurled = dist2D(ringTip, wrist) < dist2D(ringPip, wrist) * 1.07
  const pinkyCurled = dist2D(pinkyTip, wrist) < dist2D(pinkyPip, wrist) * 1.07
  const fingersSpread = dist2D(indexTip, middleTip) > palmSize * 0.2

  const isVictoryV =
    !isPinching &&
    pinchDist > palmSize * 0.48 &&
    indexExtended &&
    middleExtended &&
    ringCurled &&
    pinkyCurled &&
    fingersSpread

  const anchorX = isPinching ? (thumbTip.x + indexTip.x) * 0.5 : (indexTip.x + middleTip.x) * 0.5
  const anchorY = isPinching ? (thumbTip.y + indexTip.y) * 0.5 : (indexTip.y + middleTip.y) * 0.5

  return {
    isPinching,
    isVictoryV,
    anchorX,
    anchorY,
  }
}

/**
 * Pure domain gesture state machine translating mirrored hand landmarks (x in [0..1] left->right,
 * y in [0..1] top->bottom) into damped 3D orbit & zoom commands.
 */
export class HandGestureController {
  private activeMode: ActiveGestureMode = 'none'
  private smoothX = 0
  private smoothY = 0
  private smoothSpan = 0
  private hasAnchor = false

  reset(): void {
    this.activeMode = 'none'
    this.hasAnchor = false
    this.smoothX = 0
    this.smoothY = 0
    this.smoothSpan = 0
  }

  update(hands: readonly (readonly HandLandmarkPoint[])[]): CameraGestureCommand {
    if (hands.length === 0) {
      this.reset()
      return IDLE_GESTURE_COMMAND
    }

    const wasPinch = this.activeMode === 'orbit' || this.activeMode === 'zoom_two_hands'
    const classified: ClassifiedHand[] = []
    for (const hand of hands) {
      const parsed = classifySingleHand(hand, wasPinch)
      if (parsed) classified.push(parsed)
    }

    const pinchingHands = classified.filter((h) => h.isPinching)
    const victoryHand = classified.find((h) => h.isVictoryV)

    // 1. Priority: Two hands pinching -> spread apart to Zoom IN, bring together to Zoom OUT
    if (pinchingHands.length >= 2) {
      const a = pinchingHands[0]
      const b = pinchingHands[1]
      const rawSpan = Math.hypot(a.anchorX - b.anchorX, a.anchorY - b.anchorY)

      if (this.activeMode !== 'zoom_two_hands' || !this.hasAnchor) {
        this.activeMode = 'zoom_two_hands'
        this.smoothSpan = rawSpan
        this.hasAnchor = true
        return { mode: 'zoom_two_hands', deltaAzimuth: 0, deltaPolar: 0, deltaDolly: 0 }
      }

      const nextSpan = this.smoothSpan * 0.55 + rawSpan * 0.45
      const dSpan = nextSpan - this.smoothSpan
      this.smoothSpan = nextSpan

      const deltaDolly = Math.abs(dSpan) > 0.002 ? dSpan * 12.0 : 0
      return {
        mode: 'zoom_two_hands',
        deltaAzimuth: 0,
        deltaPolar: 0,
        deltaDolly,
      }
    }

    // 2. Single hand Victory "V" -> move hand UP to Zoom IN, DOWN to Zoom OUT (great for 1-hand phone use)
    if (victoryHand) {
      if (this.activeMode !== 'zoom_v' || !this.hasAnchor) {
        this.activeMode = 'zoom_v'
        this.smoothY = victoryHand.anchorY
        this.hasAnchor = true
        return { mode: 'zoom_v', deltaAzimuth: 0, deltaPolar: 0, deltaDolly: 0 }
      }

      const nextY = this.smoothY * 0.55 + victoryHand.anchorY * 0.45
      const dy = nextY - this.smoothY
      this.smoothY = nextY

      // Moving hand UP lowers Y -> positive dolly zooms IN closer to the swarm
      const deltaDolly = Math.abs(dy) > 0.0022 ? -dy * 10.5 : 0
      return {
        mode: 'zoom_v',
        deltaAzimuth: 0,
        deltaPolar: 0,
        deltaDolly,
      }
    }

    // 3. Single hand Pinch -> Orbit/Rotate the 3D swarm smoothly left/right and up/down
    if (pinchingHands.length === 1) {
      const hand = pinchingHands[0]
      if (this.activeMode !== 'orbit' || !this.hasAnchor) {
        this.activeMode = 'orbit'
        this.smoothX = hand.anchorX
        this.smoothY = hand.anchorY
        this.hasAnchor = true
        return { mode: 'orbit', deltaAzimuth: 0, deltaPolar: 0, deltaDolly: 0 }
      }

      const nextX = this.smoothX * 0.55 + hand.anchorX * 0.45
      const nextY = this.smoothY * 0.55 + hand.anchorY * 0.45
      const dx = nextX - this.smoothX
      const dy = nextY - this.smoothY
      this.smoothX = nextX
      this.smoothY = nextY

      const deltaAzimuth = Math.abs(dx) > 0.002 ? dx * 4.8 : 0
      const deltaPolar = Math.abs(dy) > 0.002 ? dy * 3.0 : 0
      return {
        mode: 'orbit',
        deltaAzimuth,
        deltaPolar,
        deltaDolly: 0,
      }
    }

    this.reset()
    return IDLE_GESTURE_COMMAND
  }
}
