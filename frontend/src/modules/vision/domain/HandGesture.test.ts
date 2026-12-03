import { describe, expect, it } from 'vitest'
import {
  classifyHandVisuals,
  HandGestureController,
  isInsideArcadeBounds,
} from './HandGesture'
import type { HandLandmarkPoint } from './HandGesture'

function makeHand(options: {
  cx: number
  cy: number
  pinch?: boolean
  fist?: boolean
  victory?: boolean
  rockHorns?: boolean
  thumbOut?: boolean
}): HandLandmarkPoint[] {
  const {
    cx,
    cy,
    pinch = false,
    fist = false,
    victory = false,
    rockHorns = false,
    thumbOut = false,
  } = options
  const pts: HandLandmarkPoint[] = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }))
  // Wrist (0) and Middle MCP (9) define palmSize = 0.15
  pts[0] = { x: cx, y: cy + 0.15, z: 0 }
  pts[9] = { x: cx, y: cy, z: 0 }

  if (fist) {
    // All four fingers tightly curled toward wrist
    pts[4] = { x: cx - 0.02, y: cy + 0.04, z: 0 }
    pts[6] = { x: cx - 0.04, y: cy - 0.02, z: 0 }
    pts[8] = { x: cx - 0.03, y: cy + 0.06, z: 0 }
    pts[10] = { x: cx, y: cy - 0.02, z: 0 }
    pts[12] = { x: cx, y: cy + 0.06, z: 0 }
    pts[14] = { x: cx + 0.04, y: cy - 0.02, z: 0 }
    pts[16] = { x: cx + 0.03, y: cy + 0.06, z: 0 }
    pts[18] = { x: cx + 0.07, y: cy, z: 0 }
    pts[20] = { x: cx + 0.06, y: cy + 0.07, z: 0 }
  } else if (rockHorns) {
    // Rock horns (🤘 / 🤟): index & pinky extended, middle & ring folded toward palm
    pts[4] = thumbOut ? { x: cx - 0.11, y: cy + 0.01, z: 0 } : { x: cx + 0.01, y: cy + 0.04, z: 0 }
    // Index extended
    pts[6] = { x: cx - 0.05, y: cy - 0.03, z: 0 }
    pts[8] = { x: cx - 0.06, y: cy - 0.14, z: 0 }
    // Middle folded
    pts[10] = { x: cx, y: cy - 0.02, z: 0 }
    pts[12] = { x: cx, y: cy + 0.05, z: 0 }
    // Ring folded
    pts[14] = { x: cx + 0.04, y: cy - 0.01, z: 0 }
    pts[16] = { x: cx + 0.04, y: cy + 0.06, z: 0 }
    // Pinky extended
    pts[18] = { x: cx + 0.08, y: cy - 0.02, z: 0 }
    pts[20] = { x: cx + 0.1, y: cy - 0.12, z: 0 }
  } else if (pinch) {
    pts[4] = { x: cx - 0.01, y: cy - 0.08, z: 0 }
    pts[6] = { x: cx - 0.02, y: cy - 0.03, z: 0 }
    pts[8] = { x: cx + 0.01, y: cy - 0.08, z: 0 }
    // Keep middle/ring/pinky relaxed/extended so pinch is clearly distinct from fist
    pts[10] = { x: cx + 0.02, y: cy - 0.04, z: 0 }
    pts[12] = { x: cx + 0.03, y: cy - 0.14, z: 0 }
    pts[14] = { x: cx + 0.05, y: cy - 0.03, z: 0 }
    pts[16] = { x: cx + 0.06, y: cy - 0.12, z: 0 }
    pts[18] = { x: cx + 0.08, y: cy - 0.01, z: 0 }
    pts[20] = { x: cx + 0.09, y: cy - 0.09, z: 0 }
  } else if (victory) {
    // Thumb away from index
    pts[4] = { x: cx - 0.09, y: cy + 0.02, z: 0 }
    // Index extended
    pts[6] = { x: cx - 0.04, y: cy - 0.02, z: 0 }
    pts[8] = { x: cx - 0.06, y: cy - 0.14, z: 0 }
    // Middle extended and separated from index
    pts[10] = { x: cx + 0.03, y: cy - 0.02, z: 0 }
    pts[12] = { x: cx + 0.05, y: cy - 0.15, z: 0 }
    // Ring and pinky curled toward wrist
    pts[14] = { x: cx + 0.04, y: cy + 0.02, z: 0 }
    pts[16] = { x: cx + 0.04, y: cy + 0.09, z: 0 }
    pts[18] = { x: cx + 0.07, y: cy + 0.04, z: 0 }
    pts[20] = { x: cx + 0.07, y: cy + 0.1, z: 0 }
  } else {
    // Open neutral palm
    pts[4] = { x: cx - 0.12, y: cy, z: 0 }
    pts[6] = { x: cx - 0.05, y: cy - 0.04, z: 0 }
    pts[8] = { x: cx - 0.05, y: cy - 0.14, z: 0 }
    pts[10] = { x: cx, y: cy - 0.05, z: 0 }
    pts[12] = { x: cx, y: cy - 0.15, z: 0 }
    pts[14] = { x: cx + 0.05, y: cy - 0.04, z: 0 }
    pts[16] = { x: cx + 0.05, y: cy - 0.13, z: 0 }
    pts[18] = { x: cx + 0.09, y: cy - 0.02, z: 0 }
    pts[20] = { x: cx + 0.09, y: cy - 0.1, z: 0 }
  }

  return pts
}

describe('HandGestureController', () => {
  it('ignores open neutral hands without triggering false camera motion', () => {
    const ctrl = new HandGestureController()
    const cmd = ctrl.update([makeHand({ cx: 0.5, cy: 0.5 })])
    expect(cmd.mode).toBe('none')
    expect(cmd.deltaAzimuth).toBe(0)
    expect(cmd.deltaDolly).toBe(0)
  })

  it('orbits horizontally when moving a single pinched hand left or right', () => {
    const ctrl = new HandGestureController()
    const first = ctrl.update([makeHand({ cx: 0.4, cy: 0.5, pinch: true })])
    expect(first.mode).toBe('orbit')
    expect(first.deltaAzimuth).toBe(0)

    const movedRight = ctrl.update([makeHand({ cx: 0.55, cy: 0.5, pinch: true })])
    expect(movedRight.mode).toBe('orbit')
    expect(movedRight.deltaAzimuth).toBeGreaterThan(0)
    expect(movedRight.deltaDolly).toBe(0)
  })

  it('zooms in when raising a Victory V hand and zooms out when lowering it', () => {
    const ctrl = new HandGestureController()
    ctrl.update([makeHand({ cx: 0.5, cy: 0.6, victory: true })])

    const zoomIn = ctrl.update([makeHand({ cx: 0.5, cy: 0.45, victory: true })])
    expect(zoomIn.mode).toBe('zoom_v')
    expect(zoomIn.deltaDolly).toBeGreaterThan(0)

    const zoomOut = ctrl.update([makeHand({ cx: 0.5, cy: 0.65, victory: true })])
    expect(zoomOut.mode).toBe('zoom_v')
    expect(zoomOut.deltaDolly).toBeLessThan(0)
  })

  it('maps two pinched hands to independent left and right ship anchors without zooming camera', () => {
    const ctrl = new HandGestureController()
    const first = ctrl.update([
      makeHand({ cx: 0.3, cy: 0.6, pinch: true }),
      makeHand({ cx: 0.7, cy: 0.5, pinch: true }),
    ])
    expect(first.mode).toBe('dual_pinch')
    expect(first.deltaDolly).toBe(0)
    expect(first.dualPinch.activeCount).toBe(2)
    expect(first.dualPinch.left.active).toBe(true)
    expect(first.dualPinch.right.active).toBe(true)
    expect(first.dualPinch.left.x).toBeLessThan(first.dualPinch.right.x)

    const moved = ctrl.update([
      makeHand({ cx: 0.25, cy: 0.45, pinch: true }),
      makeHand({ cx: 0.78, cy: 0.65, pinch: true }),
    ])
    expect(moved.mode).toBe('dual_pinch')
    expect(moved.deltaDolly).toBe(0)
    expect(moved.dualPinch.left.x).toBeLessThan(first.dualPinch.left.x)
    expect(moved.dualPinch.right.x).toBeGreaterThan(first.dualPinch.right.x)
  })

  it('splits tank controls into pinch-to-move and open-hand/fist-to-aim-and-burst', () => {
    const ctrl = new HandGestureController()
    const openAim = ctrl.update([
      makeHand({ cx: 0.3, cy: 0.6, pinch: true }),
      makeHand({ cx: 0.75, cy: 0.35 }),
    ])
    expect(openAim.tankControl.moveActive).toBe(true)
    expect(openAim.tankControl.aimActive).toBe(true)
    expect(openAim.tankControl.burstFist).toBe(false)

    const fistBurst = ctrl.update([
      makeHand({ cx: 0.3, cy: 0.6, pinch: true }),
      makeHand({ cx: 0.75, cy: 0.35, fist: true }),
    ])
    expect(fistBurst.tankControl.moveActive).toBe(true)
    expect(fistBurst.tankControl.aimActive).toBe(true)
    expect(fistBurst.tankControl.burstFist).toBe(true)
  })

  it('detects two raised open palms for Party Mode exit and palm+pinch DJ crossfade gestures', () => {
    const ctrl = new HandGestureController()

    const exitCmd = ctrl.update([
      makeHand({ cx: 0.3, cy: 0.45 }),
      makeHand({ cx: 0.7, cy: 0.45 }),
    ])
    expect(exitCmd.twoPalmsUp.active).toBe(true)
    expect(exitCmd.djGesture).toBe('none')

    // Left open palm up + right pinch => next track (and does not orbit camera)
    const nextCmd = ctrl.update([
      makeHand({ cx: 0.28, cy: 0.45 }),
      makeHand({ cx: 0.72, cy: 0.48, pinch: true }),
    ])
    expect(nextCmd.djGesture).toBe('next')
    expect(nextCmd.deltaAzimuth).toBe(0)

    // Right open palm up + left pinch => previous track
    const prevCmd = ctrl.update([
      makeHand({ cx: 0.28, cy: 0.48, pinch: true }),
      makeHand({ cx: 0.72, cy: 0.45 }),
    ])
    expect(prevCmd.djGesture).toBe('prev')
    expect(prevCmd.deltaAzimuth).toBe(0)

    // Raised open palm + Victory V moving up => positive djVolumeDelta without zooming camera
    ctrl.update([makeHand({ cx: 0.28, cy: 0.45 }), makeHand({ cx: 0.72, cy: 0.58, victory: true })])
    const volUp = ctrl.update([
      makeHand({ cx: 0.28, cy: 0.45 }),
      makeHand({ cx: 0.72, cy: 0.44, victory: true }),
    ])
    expect(volUp.djVolumeDelta).toBeGreaterThan(0)
    expect(volUp.deltaDolly).toBe(0)
  })

  it('detects rock horns + open palm as DJ Booth call without triggering exit, skip, or camera orbit', () => {
    const ctrl = new HandGestureController()
    // Classic 🤘 (thumb tucked) + ✋ open palm
    const boothCmd = ctrl.update([
      makeHand({ cx: 0.28, cy: 0.5, rockHorns: true }),
      makeHand({ cx: 0.72, cy: 0.5 }),
    ])
    expect(boothCmd.djBoothCall).toBe(true)
    expect(boothCmd.djGesture).toBe('none')
    expect(boothCmd.twoPalmsUp.active).toBe(false)
    expect(boothCmd.mode).toBe('none')
    expect(boothCmd.deltaAzimuth).toBe(0)

    // 🤟 variant (thumb out) + ✋ open palm on opposite side also triggers cleanly
    const ilyBoothCmd = ctrl.update([
      makeHand({ cx: 0.28, cy: 0.52 }),
      makeHand({ cx: 0.72, cy: 0.48, rockHorns: true, thumbOut: true }),
    ])
    expect(ilyBoothCmd.djBoothCall).toBe(true)
    expect(ilyBoothCmd.mode).toBe('none')
    expect(ilyBoothCmd.deltaAzimuth).toBe(0)

    // Rock horns alone (single hand) must NOT trigger DJ Booth call or orbit camera
    const soloHorns = ctrl.update([makeHand({ cx: 0.5, cy: 0.5, rockHorns: true })])
    expect(soloHorns.djBoothCall).toBe(false)
    expect(soloHorns.mode).toBe('none')
    expect(soloHorns.deltaAzimuth).toBe(0)
  })

  it('classifies hand visuals and verifies exact 8%-92% arcade tracking bounds', () => {
    const visuals = classifyHandVisuals([
      makeHand({ cx: 0.25, cy: 0.5, pinch: true }),
      makeHand({ cx: 0.75, cy: 0.5, victory: true }),
    ])
    expect(visuals).toHaveLength(2)
    expect(visuals[0].pose).toBe('pinch')
    expect(visuals[1].pose).toBe('victory_v')
    expect(visuals[0].landmarks).toHaveLength(21)

    expect(isInsideArcadeBounds(0.5, 0.5)).toBe(true)
    expect(isInsideArcadeBounds(0.08, 0.92)).toBe(true)
    expect(isInsideArcadeBounds(0.04, 0.5)).toBe(false)
    expect(isInsideArcadeBounds(0.5, 0.96)).toBe(false)
  })
})
