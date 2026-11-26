export interface ShipBlueprint {
  readonly offsets: Float32Array // length = count * 3
  readonly roles: Uint8Array // 0 = hull, 1 = core/cockpit, 2 = thruster/wingtip
  readonly count: number
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state |= 0
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function sampleSegment(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  t: number,
  spread: number,
  rand: () => number,
): [number, number, number] {
  const x = ax + (bx - ax) * t + (rand() - 0.5) * spread
  const y = ay + (by - ay) * t + (rand() - 0.5) * spread
  const z = (rand() - 0.5) * spread * 1.4
  return [x, y, z]
}

/**
 * Sleek upward-pointing delta-wing starfighter with twin thrusters and glowing cockpit.
 */
export function buildPlayerShipBlueprint(count: number, seed = 101): ShipBlueprint {
  const rand = mulberry32(seed)
  const offsets = new Float32Array(count * 3)
  const roles = new Uint8Array(count)

  const segments: Array<[number, number, number, number, number]> = [
    // Main nose & swept delta wings
    [0, 0.34, -0.34, -0.22, 0.045],
    [0, 0.34, 0.34, -0.22, 0.045],
    // Inner hull spine & wing struts
    [0, 0.31, 0, -0.2, 0.055],
    [-0.34, -0.22, -0.1, -0.14, 0.04],
    [0.34, -0.22, 0.1, -0.14, 0.04],
    [-0.1, -0.14, 0.1, -0.14, 0.045],
    // Wingtip cannons
    [-0.29, -0.02, -0.29, -0.24, 0.032],
    [0.29, -0.02, 0.29, -0.24, 0.032],
  ]

  for (let i = 0; i < count; i++) {
    const u = i / count
    let x = 0
    let y = 0
    let z = 0
    let role = 0

    if (u < 0.72) {
      const seg = segments[Math.floor(rand() * segments.length)]
      ;[x, y, z] = sampleSegment(seg[0], seg[1], seg[2], seg[3], rand(), seg[4], rand)
      // Fill interior delta body slightly so ship reads solid from every angle
      if (rand() < 0.32) {
        const ty = rand()
        const maxHalfW = 0.28 * (1 - ty)
        x = (rand() * 2 - 1) * maxHalfW
        y = -0.15 + ty * 0.44
        z = (rand() - 0.5) * 0.08
      }
      role = 0
    } else if (u < 0.86) {
      // Glowing cockpit canopy
      const angle = rand() * Math.PI * 2
      const r = Math.sqrt(rand())
      x = Math.cos(angle) * 0.065 * r
      y = 0.06 + Math.sin(angle) * 0.11 * r
      z = 0.05 + (rand() - 0.5) * 0.04
      role = 1
    } else {
      // Twin ion thrusters
      const side = rand() < 0.5 ? -1 : 1
      const plume = rand()
      x = side * 0.11 + (rand() - 0.5) * 0.045 * (1 - plume * 0.4)
      y = -0.19 - plume * 0.18
      z = (rand() - 0.5) * 0.04
      role = 2
    }

    offsets[i * 3] = x
    offsets[i * 3 + 1] = y
    offsets[i * 3 + 2] = z
    roles[i] = role
  }

  return { offsets, roles, count }
}

/**
 * Enemy archetype 0: Fast downward-pointing dart scout.
 */
export function buildScoutBlueprint(count: number, seed = 202): ShipBlueprint {
  const rand = mulberry32(seed)
  const offsets = new Float32Array(count * 3)
  const roles = new Uint8Array(count)

  const segments: Array<[number, number, number, number, number]> = [
    [0, -0.26, -0.24, 0.2, 0.04],
    [0, -0.26, 0.24, 0.2, 0.04],
    [-0.24, 0.2, 0, 0.08, 0.038],
    [0.24, 0.2, 0, 0.08, 0.038],
    [0, -0.22, 0, 0.12, 0.045],
  ]

  for (let i = 0; i < count; i++) {
    const u = i / count
    let x = 0
    let y = 0
    let z = 0
    let role = 0
    if (u < 0.78) {
      const seg = segments[Math.floor(rand() * segments.length)]
      ;[x, y, z] = sampleSegment(seg[0], seg[1], seg[2], seg[3], rand(), seg[4], rand)
      role = 0
    } else {
      const a = rand() * Math.PI * 2
      const r = Math.sqrt(rand()) * 0.075
      x = Math.cos(a) * r
      y = -0.02 + Math.sin(a) * r
      z = 0.03 + (rand() - 0.5) * 0.05
      role = 1
    }
    offsets[i * 3] = x
    offsets[i * 3 + 1] = y
    offsets[i * 3 + 2] = z
    roles[i] = role
  }
  return { offsets, roles, count }
}

/**
 * Enemy archetype 1: Swept-wing zigzag interceptor (crescent/TIE silhouette).
 */
export function buildInterceptorBlueprint(count: number, seed = 303): ShipBlueprint {
  const rand = mulberry32(seed)
  const offsets = new Float32Array(count * 3)
  const roles = new Uint8Array(count)

  const segments: Array<[number, number, number, number, number]> = [
    // Left curved blade
    [-0.3, 0.22, -0.34, 0.0, 0.038],
    [-0.34, 0.0, -0.22, -0.26, 0.038],
    // Right curved blade
    [0.3, 0.22, 0.34, 0.0, 0.038],
    [0.34, 0.0, 0.22, -0.26, 0.038],
    // Central crossbar & nose
    [-0.3, 0.02, 0.3, 0.02, 0.042],
    [0, 0.16, 0, -0.22, 0.05],
  ]

  for (let i = 0; i < count; i++) {
    const u = i / count
    let x = 0
    let y = 0
    let z = 0
    let role = 0
    if (u < 0.76) {
      const seg = segments[Math.floor(rand() * segments.length)]
      ;[x, y, z] = sampleSegment(seg[0], seg[1], seg[2], seg[3], rand(), seg[4], rand)
      role = 0
    } else {
      const a = rand() * Math.PI * 2
      const r = Math.sqrt(rand()) * 0.1
      x = Math.cos(a) * r
      y = Math.sin(a) * r
      z = (rand() - 0.5) * 0.07
      role = 1
    }
    offsets[i * 3] = x
    offsets[i * 3 + 1] = y
    offsets[i * 3 + 2] = z
    roles[i] = role
  }
  return { offsets, roles, count }
}

/**
 * Enemy archetype 2: Wide armored heavy cruiser with twin prongs & pulsing reactor core.
 */
export function buildCruiserBlueprint(count: number, seed = 404): ShipBlueprint {
  const rand = mulberry32(seed)
  const offsets = new Float32Array(count * 3)
  const roles = new Uint8Array(count)

  const segments: Array<[number, number, number, number, number]> = [
    [-0.44, 0.22, 0.44, 0.22, 0.055],
    [-0.44, 0.22, -0.34, -0.24, 0.055],
    [0.44, 0.22, 0.34, -0.24, 0.055],
    [-0.34, -0.24, -0.14, -0.12, 0.048],
    [0.34, -0.24, 0.14, -0.12, 0.048],
    [-0.14, -0.12, 0.14, -0.12, 0.05],
    [-0.24, 0.06, 0.24, 0.06, 0.055],
  ]

  for (let i = 0; i < count; i++) {
    const u = i / count
    let x = 0
    let y = 0
    let z = 0
    let role = 0
    if (u < 0.72) {
      const seg = segments[Math.floor(rand() * segments.length)]
      ;[x, y, z] = sampleSegment(seg[0], seg[1], seg[2], seg[3], rand(), seg[4], rand)
      role = 0
    } else if (u < 0.9) {
      // Bright glowing reactor core
      const a = rand() * Math.PI * 2
      const r = Math.sqrt(rand()) * 0.13
      x = Math.cos(a) * r
      y = 0.03 + Math.sin(a) * r
      z = 0.05 + (rand() - 0.5) * 0.06
      role = 1
    } else {
      // Rear cruiser thrusters
      const side = rand() < 0.5 ? -1 : 1
      x = side * 0.22 + (rand() - 0.5) * 0.06
      y = 0.26 + rand() * 0.14
      z = (rand() - 0.5) * 0.05
      role = 2
    }
    offsets[i * 3] = x
    offsets[i * 3 + 1] = y
    offsets[i * 3 + 2] = z
    roles[i] = role
  }
  return { offsets, roles, count }
}
