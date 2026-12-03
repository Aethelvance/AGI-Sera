export type ActiveGestureMode = 'none' | 'orbit' | 'zoom_v' | 'dual_pinch'

export type HandPoseLabel =
  | 'pinch'
  | 'fist'
  | 'victory_v'
  | 'rock_horns'
  | 'open_palm_up'
  | 'open_palm'
  | 'neutral'

export interface HandLandmarkPoint {
  readonly x: number
  readonly y: number
  readonly z: number
}

export interface TrackedHandVisual {
  readonly pose: HandPoseLabel
  readonly anchorX: number
  readonly anchorY: number
  readonly palmX: number
  readonly palmY: number
  readonly landmarks: readonly HandLandmarkPoint[]
}

/**
 * Exact normalized camera bounds used by the 3D particle mini-games and exit gestures:
 * - Space Shooter & Tank 1990 clamp normalized X/Y into [0.08..0.92]
 * - Neon Pong clamps normalized Y into [0.10..0.90]
 * - Two-palms-up exit requires raised open palms with middle fingertip above y=0.68
 */
export const GAME_TRACKING_BOUNDS = {
  arcadeBox: { xMin: 0.08, xMax: 0.92, yMin: 0.08, yMax: 0.92 },
  pongY: { yMin: 0.1, yMax: 0.9 },
  twoPalmsExitMaxTipY: 0.68,
} as const

export function isInsideArcadeBounds(x: number, y: number): boolean {
  const b = GAME_TRACKING_BOUNDS.arcadeBox
  return x >= b.xMin && x <= b.xMax && y >= b.yMin && y <= b.yMax
}

export interface PinchAnchor {
  readonly active: boolean
  readonly x: number
  readonly y: number
}

export interface DualPinchSnapshot {
  readonly left: PinchAnchor
  readonly right: PinchAnchor
  readonly activeCount: number
}

export interface TankControlSnapshot {
  readonly moveActive: boolean // Pinch hand guides tank along grid corridors
  readonly moveX: number
  readonly moveY: number
  readonly aimActive: boolean // Open hand or fist aims turret
  readonly aimX: number
  readonly aimY: number
  readonly burstFist: boolean // Closed fist triggers 6-shot rapid burst
}

export const IDLE_PINCH_ANCHOR: PinchAnchor = {
  active: false,
  x: 0.5,
  y: 0.5,
}

export const IDLE_DUAL_PINCH: DualPinchSnapshot = {
  left: IDLE_PINCH_ANCHOR,
  right: IDLE_PINCH_ANCHOR,
  activeCount: 0,
}

export const IDLE_TANK_CONTROL: TankControlSnapshot = {
  moveActive: false,
  moveX: 0.5,
  moveY: 0.5,
  aimActive: false,
  aimX: 0.5,
  aimY: 0.5,
  burstFist: false,
}

export interface TwoPalmsUpSnapshot {
  readonly active: boolean // Both open palms raised pointing upward (🙌 ↑)
  readonly avgY: number // Normalized camera Y (0=top, 1=bottom)
}

export type DjCrossfadeGesture = 'none' | 'next' | 'prev'

export const IDLE_TWO_PALMS_UP: TwoPalmsUpSnapshot = {
  active: false,
  avgY: 0.75,
}

export interface CameraGestureCommand {
  readonly mode: ActiveGestureMode
  readonly deltaAzimuth: number
  readonly deltaPolar: number
  readonly deltaDolly: number
  readonly dualPinch: DualPinchSnapshot
  readonly primaryHand: PinchAnchor
  readonly tankControl: TankControlSnapshot
  readonly twoPalmsUp: TwoPalmsUpSnapshot
  readonly djGesture: DjCrossfadeGesture
  readonly djBoothCall: boolean // Rock horns (🤘) + Open palm (✋) to summon Sera DJ Booth
  readonly djVolumeDelta: number // Raised palm + Victory V vertical fader delta (>0 louder, <0 quieter)
}

export const IDLE_GESTURE_COMMAND: CameraGestureCommand = {
  mode: 'none',
  deltaAzimuth: 0,
  deltaPolar: 0,
  deltaDolly: 0,
  dualPinch: IDLE_DUAL_PINCH,
  primaryHand: IDLE_PINCH_ANCHOR,
  tankControl: IDLE_TANK_CONTROL,
  twoPalmsUp: IDLE_TWO_PALMS_UP,
  djGesture: 'none',
  djBoothCall: false,
  djVolumeDelta: 0,
}

interface ClassifiedHand {
  readonly isPinching: boolean
  readonly isFist: boolean
  readonly isVictoryV: boolean
  readonly isRockHorns: boolean
  readonly isOpenPalm: boolean
  readonly isOpenPalmUp: boolean
  readonly anchorX: number
  readonly anchorY: number
  readonly palmX: number
  readonly palmY: number
}

function dist2D(a: HandLandmarkPoint, b: HandLandmarkPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function classifySingleHand(
  lms: readonly HandLandmarkPoint[],
  wasPinching: boolean,
  wasFist: boolean,
  wasRockHorns: boolean,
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

  const curlFactor = wasFist ? 1.18 : 1.07
  const indexCurled = dist2D(indexTip, wrist) < dist2D(indexPip, wrist) * curlFactor
  const middleCurled = dist2D(middleTip, wrist) < dist2D(middlePip, wrist) * curlFactor
  const ringCurled = dist2D(ringTip, wrist) < dist2D(ringPip, wrist) * curlFactor
  const pinkyCurled = dist2D(pinkyTip, wrist) < dist2D(pinkyPip, wrist) * curlFactor

  const curledOtherCount = (middleCurled ? 1 : 0) + (ringCurled ? 1 : 0) + (pinkyCurled ? 1 : 0)

  // Fist: index + all three remaining fingers folded toward palm (clearly distinct from pinch)
  const isFist = indexCurled && curledOtherCount === 3

  // Pinch: thumb & index tips touching while NOT making a closed fist
  const pinchThreshold = wasPinching ? palmSize * 0.62 : palmSize * 0.44
  const isPinching = !isFist && pinchDist < pinchThreshold

  const indexExtended = dist2D(indexTip, wrist) > dist2D(indexPip, wrist) * 1.12
  const middleExtended = dist2D(middleTip, wrist) > dist2D(middlePip, wrist) * 1.12
  const ringExtended = dist2D(ringTip, wrist) > dist2D(ringPip, wrist) * 1.08
  const pinkyExtended = dist2D(pinkyTip, wrist) > dist2D(pinkyPip, wrist) * 1.06
  const fingersSpread = dist2D(indexTip, middleTip) > palmSize * 0.2

  const isVictoryV =
    !isPinching &&
    !isFist &&
    pinchDist > palmSize * 0.48 &&
    indexExtended &&
    middleExtended &&
    ringCurled &&
    pinkyCurled &&
    fingersSpread

  // Rock Horns (🤘 / 🤟): index & pinky extended while middle & ring are folded (thumb free)
  const hornCurlFactor = wasRockHorns ? 1.24 : 1.15
  const hornMiddleFolded =
    !middleExtended &&
    (dist2D(middleTip, wrist) < dist2D(middlePip, wrist) * hornCurlFactor ||
      middleTip.y > middlePip.y - palmSize * 0.04)
  const hornRingFolded =
    !ringExtended &&
    (dist2D(ringTip, wrist) < dist2D(ringPip, wrist) * hornCurlFactor ||
      ringTip.y > ringPip.y - palmSize * 0.04)
  const hornPinkyExtended =
    dist2D(pinkyTip, wrist) > dist2D(pinkyPip, wrist) * (wasRockHorns ? 1.02 : 1.05)
  const isRockHorns =
    !isPinching &&
    !isFist &&
    pinchDist > palmSize * 0.42 &&
    indexExtended &&
    hornPinkyExtended &&
    hornMiddleFolded &&
    hornRingFolded

  // Open palm pointing upward (✋): full open hand usable at chest or shoulder height for DJ combos,
  // while isOpenPalmUp keeps the stricter upper-frame gate for two-palms-up Party Mode exit (🙌 ↑).
  const pointingUp = middleTip.y < wrist.y - palmSize * 0.58 && indexTip.y < wrist.y - palmSize * 0.45
  const isOpenPalm =
    !isPinching &&
    !isFist &&
    !isRockHorns &&
    indexExtended &&
    middleExtended &&
    ringExtended &&
    pinkyExtended &&
    pointingUp &&
    wrist.y < 0.94 &&
    middleTip.y < 0.84
  const isOpenPalmUp = isOpenPalm && wrist.y < 0.88 && middleTip.y < 0.68

  const anchorX = isPinching ? (thumbTip.x + indexTip.x) * 0.5 : (indexTip.x + middleTip.x) * 0.5
  const anchorY = isPinching ? (thumbTip.y + indexTip.y) * 0.5 : (indexTip.y + middleTip.y) * 0.5
  const palmX = (wrist.x + middleMcp.x) * 0.5
  const palmY = (wrist.y + middleMcp.y) * 0.5

  return {
    isPinching,
    isFist,
    isVictoryV,
    isRockHorns,
    isOpenPalm,
    isOpenPalmUp,
    anchorX,
    anchorY,
    palmX,
    palmY,
  }
}

/**
 * Classifies mirrored 21-point hand landmark sets into pure visual telemetry snapshots
 * for real-time HUD overlays without duplicating gesture geometry rules in UI components.
 */
export function classifyHandVisuals(
  hands: readonly (readonly HandLandmarkPoint[])[],
): readonly TrackedHandVisual[] {
  const out: TrackedHandVisual[] = []
  for (const lms of hands) {
    const c = classifySingleHand(lms, false, false, false)
    if (!c) continue
    let pose: HandPoseLabel = 'neutral'
    if (c.isPinching) pose = 'pinch'
    else if (c.isFist) pose = 'fist'
    else if (c.isRockHorns) pose = 'rock_horns'
    else if (c.isVictoryV) pose = 'victory_v'
    else if (c.isOpenPalmUp) pose = 'open_palm_up'
    else if (c.isOpenPalm) pose = 'open_palm'
    out.push({
      pose,
      anchorX: c.anchorX,
      anchorY: c.anchorY,
      palmX: c.palmX,
      palmY: c.palmY,
      landmarks: lms,
    })
  }
  return out
}

/**
 * Pure domain gesture state machine translating mirrored hand landmarks (x in [0..1] left->right,
 * y in [0..1] top->bottom) into:
 * - Independent dual-pinch anchors (Space Shooter twin ships)
 * - Open-hand primary anchor (Pong paddle)
 * - Tank 1990 split controls (Pinch hand = grid movement, Open/Fist hand = turret aim + 6-shot burst)
 * - Single-hand camera orbit (Pinch) and Victory V dolly zoom (outside gameplay)
 */
export class HandGestureController {
  private activeMode: ActiveGestureMode = 'none'
  private smoothX = 0
  private smoothY = 0
  private hasAnchor = false
  private djVolSmoothY = 0
  private hasDjVolAnchor = false
  private lastDjBoothCall = false
  private lastLeft: PinchAnchor = { active: false, x: 0.3, y: 0.72 }
  private lastRight: PinchAnchor = { active: false, x: 0.7, y: 0.72 }
  private lastPrimary: PinchAnchor = { active: false, x: 0.5, y: 0.5 }
  private lastTank: TankControlSnapshot = IDLE_TANK_CONTROL

  reset(): void {
    this.activeMode = 'none'
    this.hasAnchor = false
    this.smoothX = 0
    this.smoothY = 0
    this.djVolSmoothY = 0
    this.hasDjVolAnchor = false
    this.lastDjBoothCall = false
    this.lastLeft = { active: false, x: 0.3, y: 0.72 }
    this.lastRight = { active: false, x: 0.7, y: 0.72 }
    this.lastPrimary = { active: false, x: 0.5, y: 0.5 }
    this.lastTank = IDLE_TANK_CONTROL
  }

  private resolvePrimaryHand(classified: readonly ClassifiedHand[]): PinchAnchor {
    if (classified.length === 0) {
      this.lastPrimary = { ...this.lastPrimary, active: false }
      return IDLE_PINCH_ANCHOR
    }
    const chosen = classified[0]
    const next: PinchAnchor = {
      active: true,
      x: this.lastPrimary.active ? this.lastPrimary.x * 0.3 + chosen.palmX * 0.7 : chosen.palmX,
      y: this.lastPrimary.active ? this.lastPrimary.y * 0.3 + chosen.palmY * 0.7 : chosen.palmY,
    }
    this.lastPrimary = next
    return next
  }

  private resolveTankControl(classified: readonly ClassifiedHand[]): TankControlSnapshot {
    if (classified.length === 0) {
      this.lastTank = IDLE_TANK_CONTROL
      return IDLE_TANK_CONTROL
    }

    // Pinch hand drives movement; any other hand (open palm or closed fist) aims turret & triggers burst
    const moveHand = classified.find((h) => h.isPinching) ?? null
    const aimHand = classified.find((h) => h !== moveHand && !h.isPinching) ?? null

    const nextMoveActive = moveHand !== null
    const nextMoveX = moveHand
      ? this.lastTank.moveActive
        ? this.lastTank.moveX * 0.35 + moveHand.anchorX * 0.65
        : moveHand.anchorX
      : this.lastTank.moveX
    const nextMoveY = moveHand
      ? this.lastTank.moveActive
        ? this.lastTank.moveY * 0.35 + moveHand.anchorY * 0.65
        : moveHand.anchorY
      : this.lastTank.moveY

    const nextAimActive = aimHand !== null
    const nextAimX = aimHand
      ? this.lastTank.aimActive
        ? this.lastTank.aimX * 0.35 + aimHand.palmX * 0.65
        : aimHand.palmX
      : this.lastTank.aimX
    const nextAimY = aimHand
      ? this.lastTank.aimActive
        ? this.lastTank.aimY * 0.35 + aimHand.palmY * 0.65
        : aimHand.palmY
      : this.lastTank.aimY

    const snapshot: TankControlSnapshot = {
      moveActive: nextMoveActive,
      moveX: nextMoveX,
      moveY: nextMoveY,
      aimActive: nextAimActive,
      aimX: nextAimX,
      aimY: nextAimY,
      burstFist: aimHand ? aimHand.isFist : false,
    }
    this.lastTank = snapshot
    return snapshot
  }

  private resolveDualPinch(pinchingHands: readonly ClassifiedHand[]): DualPinchSnapshot {
    if (pinchingHands.length === 0) {
      this.lastLeft = { ...this.lastLeft, active: false }
      this.lastRight = { ...this.lastRight, active: false }
      return IDLE_DUAL_PINCH
    }

    if (pinchingHands.length >= 2) {
      const a = pinchingHands[0]
      const b = pinchingHands[1]

      let leftHand = a
      let rightHand = b
      if (this.lastLeft.active && this.lastRight.active) {
        const costDirect =
          Math.hypot(a.anchorX - this.lastLeft.x, a.anchorY - this.lastLeft.y) +
          Math.hypot(b.anchorX - this.lastRight.x, b.anchorY - this.lastRight.y)
        const costSwapped =
          Math.hypot(b.anchorX - this.lastLeft.x, b.anchorY - this.lastLeft.y) +
          Math.hypot(a.anchorX - this.lastRight.x, a.anchorY - this.lastRight.y)
        if (costSwapped < costDirect) {
          leftHand = b
          rightHand = a
        }
      } else if (a.anchorX > b.anchorX) {
        leftHand = b
        rightHand = a
      }

      const nextLeft: PinchAnchor = {
        active: true,
        x: this.lastLeft.active ? this.lastLeft.x * 0.35 + leftHand.anchorX * 0.65 : leftHand.anchorX,
        y: this.lastLeft.active ? this.lastLeft.y * 0.35 + leftHand.anchorY * 0.65 : leftHand.anchorY,
      }
      const nextRight: PinchAnchor = {
        active: true,
        x: this.lastRight.active
          ? this.lastRight.x * 0.35 + rightHand.anchorX * 0.65
          : rightHand.anchorX,
        y: this.lastRight.active
          ? this.lastRight.y * 0.35 + rightHand.anchorY * 0.65
          : rightHand.anchorY,
      }
      this.lastLeft = nextLeft
      this.lastRight = nextRight
      return { left: nextLeft, right: nextRight, activeCount: 2 }
    }

    const h = pinchingHands[0]
    let assignLeft: boolean
    if (this.lastLeft.active && !this.lastRight.active) {
      assignLeft = true
    } else if (!this.lastLeft.active && this.lastRight.active) {
      assignLeft = false
    } else {
      const distL = Math.hypot(h.anchorX - this.lastLeft.x, h.anchorY - this.lastLeft.y)
      const distR = Math.hypot(h.anchorX - this.lastRight.x, h.anchorY - this.lastRight.y)
      if (this.lastLeft.active || this.lastRight.active) {
        assignLeft = distL <= distR
      } else {
        assignLeft = h.anchorX < 0.5
      }
    }

    if (assignLeft) {
      const nextLeft: PinchAnchor = {
        active: true,
        x: this.lastLeft.active ? this.lastLeft.x * 0.35 + h.anchorX * 0.65 : h.anchorX,
        y: this.lastLeft.active ? this.lastLeft.y * 0.35 + h.anchorY * 0.65 : h.anchorY,
      }
      this.lastLeft = nextLeft
      this.lastRight = { ...this.lastRight, active: false }
      return { left: nextLeft, right: this.lastRight, activeCount: 1 }
    }

    const nextRight: PinchAnchor = {
      active: true,
      x: this.lastRight.active ? this.lastRight.x * 0.35 + h.anchorX * 0.65 : h.anchorX,
      y: this.lastRight.active ? this.lastRight.y * 0.35 + h.anchorY * 0.65 : h.anchorY,
    }
    this.lastRight = nextRight
    this.lastLeft = { ...this.lastLeft, active: false }
    return { left: this.lastLeft, right: nextRight, activeCount: 1 }
  }

  update(hands: readonly (readonly HandLandmarkPoint[])[]): CameraGestureCommand {
    if (hands.length === 0) {
      this.reset()
      return IDLE_GESTURE_COMMAND
    }

    const wasPinch =
      this.activeMode === 'orbit' ||
      this.activeMode === 'dual_pinch' ||
      this.lastLeft.active ||
      this.lastRight.active
    const wasFist = this.lastTank.burstFist
    const wasRockHorns = this.lastDjBoothCall

    const classified: ClassifiedHand[] = []
    for (const hand of hands) {
      const parsed = classifySingleHand(hand, wasPinch, wasFist, wasRockHorns)
      if (parsed) classified.push(parsed)
    }

    const pinchingHands = classified.filter((h) => h.isPinching)
    const rockHornsHands = classified.filter((h) => h.isRockHorns)
    const victoryHand = classified.find((h) => h.isVictoryV)
    const openPalms = classified.filter((h) => h.isOpenPalm)
    const openPalmsUp = classified.filter((h) => h.isOpenPalmUp)
    const djBoothCall =
      rockHornsHands.length >= 1 && openPalms.some((p) => p !== rockHornsHands[0])
    this.lastDjBoothCall = djBoothCall
    const twoPalmsUp: TwoPalmsUpSnapshot =
      openPalmsUp.length >= 2
        ? {
            active: true,
            avgY: (openPalmsUp[0].palmY + openPalmsUp[1].palmY) * 0.5,
          }
        : IDLE_TWO_PALMS_UP

    // DJ crossfade hand combo (mirrored screen coords: left hand has smaller X, right hand has larger X):
    // - Left open palm up + Right pinch -> NEXT track with crossfade
    // - Right open palm up + Left pinch -> PREVIOUS track with crossfade
    let djGesture: DjCrossfadeGesture = 'none'
    if (openPalmsUp.length === 1 && pinchingHands.length === 1) {
      const palm = openPalmsUp[0]
      const pinch = pinchingHands[0]
      if (palm.palmX < pinch.anchorX) {
        djGesture = 'next'
      } else {
        djGesture = 'prev'
      }
    }

    const dualPinch = this.resolveDualPinch(pinchingHands)
    const primaryHand = this.resolvePrimaryHand(classified)
    const tankControl = this.resolveTankControl(classified)

    // DJ Booth voice call combo (🤘 Rock Horns + ✋ Open Palm): zero pinch involvement, never orbits 3D lyrics
    if (djBoothCall) {
      this.activeMode = 'none'
      this.hasAnchor = false
      this.hasDjVolAnchor = false
      return {
        ...IDLE_GESTURE_COMMAND,
        dualPinch,
        primaryHand,
        tankControl,
        twoPalmsUp,
        djBoothCall: true,
      }
    }

    // DJ Volume Fader combo: one hand open palm up (✋) + the OTHER hand in Victory V (✌️) moving up/down
    const hasPalmPlusVictory =
      victoryHand !== undefined && openPalmsUp.some((h) => h !== victoryHand)
    if (hasPalmPlusVictory && victoryHand) {
      this.activeMode = 'none'
      this.hasAnchor = false
      if (!this.hasDjVolAnchor) {
        this.djVolSmoothY = victoryHand.anchorY
        this.hasDjVolAnchor = true
        return {
          ...IDLE_GESTURE_COMMAND,
          dualPinch,
          primaryHand,
          tankControl,
          twoPalmsUp,
          djGesture: 'none',
          djVolumeDelta: 0,
        }
      }
      const nextY = this.djVolSmoothY * 0.5 + victoryHand.anchorY * 0.5
      const dy = nextY - this.djVolSmoothY
      this.djVolSmoothY = nextY
      const djVolumeDelta = Math.abs(dy) > 0.002 ? -dy * 3.1 : 0
      return {
        ...IDLE_GESTURE_COMMAND,
        dualPinch,
        primaryHand,
        tankControl,
        twoPalmsUp,
        djGesture: 'none',
        djVolumeDelta,
      }
    }
    this.hasDjVolAnchor = false

    if (djGesture !== 'none') {
      this.activeMode = 'none'
      this.hasAnchor = false
      return {
        ...IDLE_GESTURE_COMMAND,
        dualPinch,
        primaryHand,
        tankControl,
        twoPalmsUp,
        djGesture,
        djVolumeDelta: 0,
      }
    }

    if (pinchingHands.length >= 2) {
      this.activeMode = 'dual_pinch'
      this.hasAnchor = false
      return {
        ...IDLE_GESTURE_COMMAND,
        mode: 'dual_pinch',
        dualPinch,
        primaryHand,
        tankControl,
        twoPalmsUp,
        djGesture,
      }
    }

    if (victoryHand) {
      if (this.activeMode !== 'zoom_v' || !this.hasAnchor) {
        this.activeMode = 'zoom_v'
        this.smoothY = victoryHand.anchorY
        this.hasAnchor = true
        return {
          ...IDLE_GESTURE_COMMAND,
          mode: 'zoom_v',
          dualPinch,
          primaryHand,
          tankControl,
          twoPalmsUp,
          djGesture,
        }
      }

      const nextY = this.smoothY * 0.55 + victoryHand.anchorY * 0.45
      const dy = nextY - this.smoothY
      this.smoothY = nextY

      const deltaDolly = Math.abs(dy) > 0.0022 ? -dy * 10.5 : 0
      return {
        ...IDLE_GESTURE_COMMAND,
        mode: 'zoom_v',
        deltaDolly,
        dualPinch,
        primaryHand,
        tankControl,
        twoPalmsUp,
        djGesture,
      }
    }

    if (pinchingHands.length === 1) {
      const hand = pinchingHands[0]
      if (this.activeMode !== 'orbit' || !this.hasAnchor) {
        this.activeMode = 'orbit'
        this.smoothX = hand.anchorX
        this.smoothY = hand.anchorY
        this.hasAnchor = true
        return {
          ...IDLE_GESTURE_COMMAND,
          mode: 'orbit',
          dualPinch,
          primaryHand,
          tankControl,
          twoPalmsUp,
          djGesture,
        }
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
        ...IDLE_GESTURE_COMMAND,
        mode: 'orbit',
        deltaAzimuth,
        deltaPolar,
        dualPinch,
        primaryHand,
        tankControl,
        twoPalmsUp,
        djGesture,
      }
    }

    this.activeMode = 'none'
    this.hasAnchor = false
    return {
      ...IDLE_GESTURE_COMMAND,
      dualPinch,
      primaryHand,
      tankControl,
      twoPalmsUp,
      djGesture,
      djVolumeDelta: 0,
    }
  }
}
