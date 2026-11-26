import { describe, expect, it } from 'vitest'
import { HandGestureController } from './HandGesture'
import type { HandLandmarkPoint } from './HandGesture'

function makeHand(options: {
  cx: number
  cy: number
  pinch?: boolean
  victory?: boolean
}): HandLandmarkPoint[] {
  const { cx, cy, pinch = false, victory = false } = options
  const pts: HandLandmarkPoint[] = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }))
  // Wrist (0) and Middle MCP (9) define palmSize = 0.15
  pts[0] = { x: cx, y: cy + 0.15, z: 0 }
  pts[9] = { x: cx, y: cy, z: 0 }

  if (pinch) {
    pts[4] = { x: cx - 0.01, y: cy - 0.08, z: 0 }
    pts[8] = { x: cx + 0.01, y: cy - 0.08, z: 0 }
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

  it('zooms with two pinched hands spreading apart or coming together', () => {
    const ctrl = new HandGestureController()
    ctrl.update([
      makeHand({ cx: 0.4, cy: 0.5, pinch: true }),
      makeHand({ cx: 0.6, cy: 0.5, pinch: true }),
    ])

    const spread = ctrl.update([
      makeHand({ cx: 0.3, cy: 0.5, pinch: true }),
      makeHand({ cx: 0.7, cy: 0.5, pinch: true }),
    ])
    expect(spread.mode).toBe('zoom_two_hands')
    expect(spread.deltaDolly).toBeGreaterThan(0)
  })
})
