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

/**
 * Lock-free 60 FPS accumulator decoupling local MediaPipe hand gestures
 * from Three.js CameraControls without causing React re-renders.
 */
export function pushGestureCameraDelta(azimuth: number, polar: number, dolly: number): void {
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
