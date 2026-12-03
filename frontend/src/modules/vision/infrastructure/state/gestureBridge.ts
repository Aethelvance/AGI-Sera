import { NEUTRAL_FACIAL_EXPRESSION } from '../../domain/FacialEmotionStabilizer'
import type { FacialExpressionSnapshot } from '../../domain/FacialEmotionStabilizer'
import {
  IDLE_DUAL_PINCH,
  IDLE_PINCH_ANCHOR,
  IDLE_TANK_CONTROL,
  IDLE_TWO_PALMS_UP,
} from '../../domain/HandGesture'
import type {
  DjCrossfadeGesture,
  DualPinchSnapshot,
  PinchAnchor,
  TankControlSnapshot,
  TrackedHandVisual,
  TwoPalmsUpSnapshot,
} from '../../domain/HandGesture'

export interface GestureCameraDelta {
  azimuth: number
  polar: number
  dolly: number
}

const pendingDelta: GestureCameraDelta = {
  azimuth: 0,
  polar: 0,
  dolly: 0,
}

let gameInputLocked = false
let partyZoomLocked = false
let pendingVictoryVolumeDelta = 0
let latestDualPinch: DualPinchSnapshot = IDLE_DUAL_PINCH
let latestPrimaryHand: PinchAnchor = IDLE_PINCH_ANCHOR
let latestTankControl: TankControlSnapshot = IDLE_TANK_CONTROL
let latestTwoPalmsUp: TwoPalmsUpSnapshot = IDLE_TWO_PALMS_UP
let latestDjGesture: DjCrossfadeGesture = 'none'
let latestDjBoothCall = false
let latestFacialExpression: FacialExpressionSnapshot = NEUTRAL_FACIAL_EXPRESSION
let latestTrackedHands: readonly TrackedHandVisual[] = []

/**
 * Lock-free 60 FPS accumulator decoupling local MediaPipe hand gestures
 * from Three.js CameraControls and 3D particle mini-games without React re-renders.
 */
export function pushGestureCameraDelta(azimuth: number, polar: number, dolly: number): void {
  if (gameInputLocked) return
  pendingDelta.azimuth += azimuth
  pendingDelta.polar += polar
  pendingDelta.dolly += dolly
}

export function consumeGestureCameraDelta(): GestureCameraDelta {
  const out = {
    azimuth: pendingDelta.azimuth,
    polar: pendingDelta.polar,
    dolly: pendingDelta.dolly,
  }
  pendingDelta.azimuth = 0
  pendingDelta.polar = 0
  pendingDelta.dolly = 0
  return out
}

export function resetGestureCameraDelta(): void {
  pendingDelta.azimuth = 0
  pendingDelta.polar = 0
  pendingDelta.dolly = 0
}

export function setGameInputLocked(locked: boolean): void {
  gameInputLocked = locked
  if (locked) {
    resetGestureCameraDelta()
  }
}

export function isGameInputLocked(): boolean {
  return gameInputLocked
}

export function publishDualPinchState(snapshot: DualPinchSnapshot): void {
  latestDualPinch = snapshot
}

export function readDualPinchState(): DualPinchSnapshot {
  return latestDualPinch
}

export function publishPrimaryHandState(anchor: PinchAnchor): void {
  latestPrimaryHand = anchor
}

export function readPrimaryHandState(): PinchAnchor {
  return latestPrimaryHand
}

export function publishTankControlState(snapshot: TankControlSnapshot): void {
  latestTankControl = snapshot
}

export function readTankControlState(): TankControlSnapshot {
  return latestTankControl
}

export function publishTwoPalmsUpState(snapshot: TwoPalmsUpSnapshot): void {
  latestTwoPalmsUp = snapshot
}

export function readTwoPalmsUpState(): TwoPalmsUpSnapshot {
  return latestTwoPalmsUp
}

export function setPartyZoomLocked(locked: boolean): void {
  partyZoomLocked = locked
  pendingVictoryVolumeDelta = 0
}

export function isPartyZoomLocked(): boolean {
  return partyZoomLocked
}

export function pushVictoryVolumeDelta(delta: number): void {
  pendingVictoryVolumeDelta += delta
}

export function consumeVictoryVolumeDelta(): number {
  const out = pendingVictoryVolumeDelta
  pendingVictoryVolumeDelta = 0
  return out
}

export function publishDjGestureState(gesture: DjCrossfadeGesture): void {
  latestDjGesture = gesture
}

export function readDjGestureState(): DjCrossfadeGesture {
  return latestDjGesture
}

export function publishDjBoothCallState(active: boolean): void {
  latestDjBoothCall = active
}

export function readDjBoothCallState(): boolean {
  return latestDjBoothCall
}

export function publishFacialExpressionState(snapshot: FacialExpressionSnapshot): void {
  latestFacialExpression = snapshot
}

export function readFacialExpressionState(): FacialExpressionSnapshot {
  return latestFacialExpression
}

export function publishTrackedHandsVisual(hands: readonly TrackedHandVisual[]): void {
  latestTrackedHands = hands
}

export function readTrackedHandsVisual(): readonly TrackedHandVisual[] {
  return latestTrackedHands
}

export function resetDualPinchState(): void {
  latestDualPinch = IDLE_DUAL_PINCH
  latestPrimaryHand = IDLE_PINCH_ANCHOR
  latestTankControl = IDLE_TANK_CONTROL
  latestTwoPalmsUp = IDLE_TWO_PALMS_UP
  latestDjGesture = 'none'
  latestDjBoothCall = false
  latestFacialExpression = NEUTRAL_FACIAL_EXPRESSION
  latestTrackedHands = []
}
