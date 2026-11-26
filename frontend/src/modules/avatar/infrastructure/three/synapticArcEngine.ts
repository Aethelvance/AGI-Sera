import type { SwarmParticleField } from '../../domain/SwarmParticleField'

export const MAX_NEURAL_NODES = 16
export const BOLT_POOL_SIZE = 8
export const BOLT_SEGMENTS = 14
export const BOLT_SPINE_POINTS = BOLT_SEGMENTS + 1
export const BOLT_VERTICES_PER_SLOT = BOLT_SPINE_POINTS * 2
export const TOTAL_ARC_VERTICES = BOLT_POOL_SIZE * BOLT_VERTICES_PER_SLOT
export const TOTAL_ARC_INDICES = BOLT_POOL_SIZE * BOLT_SEGMENTS * 6

const STRIKE_RATIO = 0.44

interface BoltSlot {
  active: boolean
  fromNode: number
  toNode: number
  age: number
  duration: number
  baseHalfWidth: number
  opacity: number
  brightness: number
  jaggedness: number
  bowU: number
  bowV: number
  chainLeft: number
  impacted: boolean
  impactPower: number
  tier: 0 | 1 | 2
  flickerSeed: number
  restruck: boolean
  offU: Float32Array
  offV: Float32Array
  widthJitter: Float32Array
}

function createBoltSlot(): BoltSlot {
  return {
    active: false,
    fromNode: 0,
    toNode: 1,
    age: 0,
    duration: 0.34,
    baseHalfWidth: 0.01,
    opacity: 0.7,
    brightness: 1.0,
    jaggedness: 0.11,
    bowU: 0,
    bowV: 0,
    chainLeft: 0,
    impacted: false,
    impactPower: 0.95,
    tier: 1,
    flickerSeed: 0,
    restruck: false,
    offU: new Float32Array(BOLT_SPINE_POINTS),
    offV: new Float32Array(BOLT_SPINE_POINTS),
    widthJitter: new Float32Array(BOLT_SPINE_POINTS),
  }
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

/**
 * Generates static triangle indices for the camera-facing quad strips of all bolt slots.
 */
export function buildArcIndices(): Uint16Array {
  const indices = new Uint16Array(TOTAL_ARC_INDICES)
  let ptr = 0

  for (let slot = 0; slot < BOLT_POOL_SIZE; slot++) {
    const baseVertex = slot * BOLT_VERTICES_PER_SLOT
    for (let seg = 0; seg < BOLT_SEGMENTS; seg++) {
      const v0 = baseVertex + seg * 2
      const v1 = v0 + 1
      const v2 = v0 + 2
      const v3 = v0 + 3

      indices[ptr++] = v0
      indices[ptr++] = v1
      indices[ptr++] = v2
      indices[ptr++] = v2
      indices[ptr++] = v1
      indices[ptr++] = v3
    }
  }

  return indices
}

/**
 * Zero-allocation procedural engine driving fine, varied-opacity organic electric neural bolts
 * and node flares synchronized with the concentrated thinking cloud.
 */
export class SynapticArcEngine {
  readonly nodeActivity = new Float32Array(MAX_NEURAL_NODES)

  private readonly clusterCenters: Float32Array
  private readonly clusterAdjacency: readonly (readonly number[])[]
  private readonly activeNodeCount: number
  private readonly bolts: BoltSlot[]
  private readonly spineX = new Float32Array(BOLT_SPINE_POINTS)
  private readonly spineY = new Float32Array(BOLT_SPINE_POINTS)
  private readonly spineZ = new Float32Array(BOLT_SPINE_POINTS)
  private spawnCooldown = 0
  private wasThinking = false
  private prngState = 0x9e3779b9

  constructor(field: SwarmParticleField) {
    this.clusterCenters = field.clusterCenters
    this.clusterAdjacency = field.clusterAdjacency
    this.activeNodeCount = Math.min(field.clusterCount, MAX_NEURAL_NODES)
    this.bolts = Array.from({ length: BOLT_POOL_SIZE }, () => createBoltSlot())
  }

  private rand(): number {
    let s = (this.prngState + 0x6d2b79f5) >>> 0
    this.prngState = s
    s = Math.imul(s ^ (s >>> 15), 1 | s)
    s = (s + Math.imul(s ^ (s >>> 7), 61 | s)) ^ s
    return ((s ^ (s >>> 14)) >>> 0) / 4294967296
  }

  private randRange(min: number, max: number): number {
    return min + (max - min) * this.rand()
  }

  private fillLightningOffsets(slot: BoltSlot, intensityScale: number): void {
    const { offU, offV, widthJitter } = slot
    offU.fill(0)
    offV.fill(0)

    // 3-octave 1D fractal midpoint displacement for authentic jagged electric kinks
    // Pinned strictly to 0 at endpoints so bolts connect dead-center into illuminated clusters
    const mid = Math.floor(BOLT_SEGMENTS / 2)
    const coarse = slot.jaggedness * intensityScale
    offU[mid] = (this.rand() - 0.5) * 2 * coarse
    offV[mid] = (this.rand() - 0.5) * 2 * coarse

    const q1 = Math.floor(mid / 2)
    const q3 = mid + Math.floor((BOLT_SEGMENTS - mid) / 2)
    const med = coarse * 0.6
    offU[q1] = (offU[0] + offU[mid]) * 0.5 + (this.rand() - 0.5) * 2 * med
    offV[q1] = (offV[0] + offV[mid]) * 0.5 + (this.rand() - 0.5) * 2 * med
    offU[q3] = (offU[mid] + offU[BOLT_SEGMENTS]) * 0.5 + (this.rand() - 0.5) * 2 * med
    offV[q3] = (offV[mid] + offV[BOLT_SEGMENTS]) * 0.5 + (this.rand() - 0.5) * 2 * med

    // Interpolate and apply fine electric crackle across all interior vertices
    const anchors = [0, q1, mid, q3, BOLT_SEGMENTS]
    const fine = coarse * 0.32
    for (let a = 0; a < anchors.length - 1; a++) {
      const i0 = anchors[a]
      const i1 = anchors[a + 1]
      const span = i1 - i0
      for (let k = i0 + 1; k < i1; k++) {
        const f = (k - i0) / span
        offU[k] = offU[i0] + (offU[i1] - offU[i0]) * f + (this.rand() - 0.5) * 2 * fine
        offV[k] = offV[i0] + (offV[i1] - offV[i0]) * f + (this.rand() - 0.5) * 2 * fine
      }
    }

    // Subtle organic thickness variation along the bolt segments
    for (let k = 0; k < BOLT_SPINE_POINTS; k++) {
      widthJitter[k] = this.rand()
    }
  }

  private pickNeighbor(fromNode: number, avoidNode: number): number {
    const neighbors = this.clusterAdjacency[fromNode]
    if (!neighbors || neighbors.length === 0) {
      return (fromNode + 1) % Math.max(1, this.activeNodeCount)
    }

    let candidateCount = 0
    for (let i = 0; i < neighbors.length; i++) {
      const n = neighbors[i]
      if (n !== avoidNode && n < this.activeNodeCount) {
        candidateCount++
      }
    }

    if (candidateCount === 0) {
      return neighbors[0] % Math.max(1, this.activeNodeCount)
    }

    let pick = Math.floor(this.rand() * candidateCount)
    for (let i = 0; i < neighbors.length; i++) {
      const n = neighbors[i]
      if (n !== avoidNode && n < this.activeNodeCount) {
        if (pick === 0) return n
        pick--
      }
    }

    return neighbors[0] % Math.max(1, this.activeNodeCount)
  }

  private acquireFreeSlot(): BoltSlot | null {
    for (let i = 0; i < BOLT_POOL_SIZE; i++) {
      if (!this.bolts[i].active) {
        return this.bolts[i]
      }
    }
    return null
  }

  private spawnBolt(
    fromNode: number,
    toNode: number,
    chainLeft: number,
    forcedTier?: 0 | 1 | 2,
  ): boolean {
    if (this.activeNodeCount < 2 || fromNode === toNode) return false
    const slot = this.acquireFreeSlot()
    if (!slot) return false

    let tier: 0 | 1 | 2
    if (forcedTier !== undefined) {
      tier = forcedTier
    } else {
      const roll = this.rand()
      tier = roll < 0.5 ? 0 : roll < 0.84 ? 1 : 2
    }

    slot.active = true
    slot.fromNode = fromNode
    slot.toNode = toNode
    slot.age = 0
    slot.chainLeft = chainLeft
    slot.impacted = false
    slot.restruck = false
    slot.tier = tier
    slot.flickerSeed = this.rand() * Math.PI * 2

    // Thinner, sleeker rays with distinct opacities for layered 3D depth:
    // - Tier 0: gossamer hair-thin translucent sparks
    // - Tier 1: delicate medium synaptic arcs with mid-high opacity
    // - Tier 2: crisp primary lightning bolts with higher visibility and subtle bloom
    if (tier === 0) {
      slot.baseHalfWidth = this.randRange(0.0042, 0.0082)
      slot.opacity = this.randRange(0.26, 0.56)
      slot.brightness = this.randRange(0.85, 1.15)
      slot.jaggedness = this.randRange(0.08, 0.12)
      slot.duration = this.randRange(0.24, 0.36)
      slot.impactPower = 0.68
    } else if (tier === 1) {
      slot.baseHalfWidth = this.randRange(0.009, 0.0148)
      slot.opacity = this.randRange(0.55, 0.86)
      slot.brightness = this.randRange(1.05, 1.38)
      slot.jaggedness = this.randRange(0.1, 0.145)
      slot.duration = this.randRange(0.28, 0.42)
      slot.impactPower = 0.96
    } else {
      slot.baseHalfWidth = this.randRange(0.0155, 0.0235)
      slot.opacity = this.randRange(0.82, 1.0)
      slot.brightness = this.randRange(1.38, 1.75)
      slot.jaggedness = this.randRange(0.115, 0.155)
      slot.duration = this.randRange(0.32, 0.48)
      slot.impactPower = 1.24
    }

    slot.bowU = (this.rand() - 0.5) * 0.22
    slot.bowV = (this.rand() - 0.5) * 0.22
    this.fillLightningOffsets(slot, 1.0)

    // Illuminate the launching neural cluster proportionally to the bolt's energy
    this.nodeActivity[fromNode] = Math.min(
      1.3,
      Math.max(this.nodeActivity[fromNode], slot.impactPower * 0.8),
    )

    return true
  }

  private spawnRandomBolt(forcedTier?: 0 | 1 | 2): boolean {
    if (this.activeNodeCount < 2) return false
    const fromNode = Math.floor(this.rand() * this.activeNodeCount)
    const toNode = this.pickNeighbor(fromNode, -1)
    const chainLeft = this.rand() < 0.55 ? (this.rand() < 0.35 ? 2 : 1) : 0
    return this.spawnBolt(fromNode, toNode, chainLeft, forcedTier)
  }

  private computeAnchor(
    nodeIndex: number,
    time: number,
    breathingAmplitude: number,
    thinkingEnergy: number,
    out: [number, number, number],
  ): void {
    const c3 = nodeIndex * 3
    const x = this.clusterCenters[c3]
    const y = this.clusterCenters[c3 + 1]
    const z = this.clusterCenters[c3 + 2]
    const radialDist = Math.hypot(x, y, z)

    // Match the exact inward concentration + breathing curve in synapticSwarm.vert
    const outerMix = smoothstep(0.6, 2.8, radialDist)
    const thinkCompact = 1.0 - thinkingEnergy * (0.18 + (0.27 - 0.18) * outerMix)
    const idleBreath = Math.sin(time * 0.75 - radialDist * 0.65) * breathingAmplitude
    const scale = (1.0 + idleBreath) * thinkCompact

    out[0] = x * scale
    out[1] = y * scale
    out[2] = z * scale
  }

  step(
    delta: number,
    time: number,
    breathingAmplitude: number,
    isThinking: boolean,
    thinkingEnergy: number,
    positions: Float32Array,
    tangents: Float32Array,
    arcMeta: Float32Array,
  ): boolean {
    // 1. Decay illuminated neural clusters smoothly
    const nodeDecay = Math.exp(-delta * (isThinking ? 3.2 : 7.0))
    for (let i = 0; i < MAX_NEURAL_NODES; i++) {
      this.nodeActivity[i] *= nodeDecay
      if (this.nodeActivity[i] < 0.002) {
        this.nodeActivity[i] = 0
      }
    }

    // 2. Deliberate opening pair on thinking onset (1 clear arc + 1 faint fine spark)
    if (isThinking && !this.wasThinking) {
      this.spawnRandomBolt(1)
      this.spawnRandomBolt(0)
      this.spawnCooldown = 0.16
    }
    this.wasThinking = isThinking

    // 3. Advance active bolts and trigger chain hops (A -> B -> C) + occasional delicate fork
    let activeCount = 0
    for (let i = 0; i < BOLT_POOL_SIZE; i++) {
      const bolt = this.bolts[i]
      if (!bolt.active) continue

      bolt.age += delta
      if (bolt.age >= bolt.duration || thinkingEnergy <= 0.004) {
        bolt.active = false
        continue
      }

      activeCount++
      const progress = bolt.age / bolt.duration

      if (!bolt.impacted && progress >= STRIKE_RATIO) {
        bolt.impacted = true
        this.nodeActivity[bolt.toNode] = Math.min(
          1.32,
          Math.max(this.nodeActivity[bolt.toNode], bolt.impactPower),
        )

        if (isThinking && bolt.chainLeft > 0) {
          const nextTarget = this.pickNeighbor(bolt.toNode, bolt.fromNode)
          const nextTier: 0 | 1 | 2 = bolt.tier === 2 && this.rand() < 0.5 ? 1 : 0
          if (this.spawnBolt(bolt.toNode, nextTarget, bolt.chainLeft - 1, nextTier)) {
            activeCount++
          }

          // Primary bolts occasionally fork a subtle low-opacity micro-spark to another neighbor
          if (bolt.tier === 2 && this.rand() < 0.35) {
            const forkTarget = this.pickNeighbor(bolt.toNode, nextTarget)
            if (forkTarget !== bolt.fromNode && this.spawnBolt(bolt.toNode, forkTarget, 0, 0)) {
              activeCount++
            }
          }
        }
      }

      // Subtle restrike micro-crackle during afterglow
      if (!bolt.restruck && progress >= 0.72) {
        bolt.restruck = true
        this.fillLightningOffsets(bolt, 0.84)
      }
    }

    // 4. Calmer, intentional frequency: keep 2-3 concurrent thin rays with varied opacities
    if (isThinking) {
      this.spawnCooldown -= delta
      if (this.spawnCooldown <= 0) {
        if (activeCount < 3) {
          this.spawnRandomBolt()
        }
        this.spawnCooldown = this.randRange(0.18, 0.36)
      }
    }

    // 5. Write billboarded ribbon geometry directly into pre-allocated typed arrays
    const anchorA: [number, number, number] = [0, 0, 0]
    const anchorB: [number, number, number] = [0, 0, 0]

    for (let s = 0; s < BOLT_POOL_SIZE; s++) {
      const bolt = this.bolts[s]
      const baseVertex = s * BOLT_VERTICES_PER_SLOT

      if (!bolt.active) {
        for (let k = 0; k < BOLT_SPINE_POINTS; k++) {
          const v0 = (baseVertex + k * 2) * 4
          const v1 = v0 + 4
          arcMeta[v0 + 2] = 0
          arcMeta[v0 + 3] = 0
          arcMeta[v1 + 2] = 0
          arcMeta[v1 + 3] = 0
        }
        continue
      }

      this.computeAnchor(bolt.fromNode, time, breathingAmplitude, thinkingEnergy, anchorA)
      this.computeAnchor(bolt.toNode, time, breathingAmplitude, thinkingEnergy, anchorB)

      const dx = anchorB[0] - anchorA[0]
      const dy = anchorB[1] - anchorA[1]
      const dz = anchorB[2] - anchorA[2]
      const length = Math.max(0.001, Math.hypot(dx, dy, dz))
      const dirX = dx / length
      const dirY = dy / length
      const dirZ = dz / length

      const refX = Math.abs(dirY) < 0.9 ? 0 : 1
      const refY = Math.abs(dirY) < 0.9 ? 1 : 0
      const refZ = 0

      let ux = dirY * refZ - dirZ * refY
      let uy = dirZ * refX - dirX * refZ
      let uz = dirX * refY - dirY * refX
      const uLen = Math.max(0.0001, Math.hypot(ux, uy, uz))
      ux /= uLen
      uy /= uLen
      uz /= uLen

      const vx = dirY * uz - dirZ * uy
      const vy = dirZ * ux - dirX * uz
      const vz = dirX * uy - dirY * ux

      const progress = Math.min(1, bolt.age / bolt.duration)
      const headU = Math.min(1, progress / STRIKE_RATIO)
      const afterProgress =
        progress <= STRIKE_RATIO ? 0 : (progress - STRIKE_RATIO) / (1 - STRIKE_RATIO)
      const afterFlicker =
        afterProgress === 0
          ? 1
          : Math.pow(1 - afterProgress, 1.65) *
            (0.76 + 0.24 * Math.sin(afterProgress * 26.0 + bolt.flickerSeed))

      for (let k = 0; k < BOLT_SPINE_POINTS; k++) {
        const u = k / BOLT_SEGMENTS
        const envelope = Math.sin(u * Math.PI)
        const dispU = (bolt.offU[k] + bolt.bowU * envelope) * length
        const dispV = (bolt.offV[k] + bolt.bowV * envelope) * length

        this.spineX[k] = anchorA[0] + dx * u + ux * dispU + vx * dispV
        this.spineY[k] = anchorA[1] + dy * u + uy * dispU + vy * dispV
        this.spineZ[k] = anchorA[2] + dz * u + uz * dispU + vz * dispV
      }

      for (let k = 0; k < BOLT_SPINE_POINTS; k++) {
        const u = k / BOLT_SEGMENTS
        const prev = Math.max(0, k - 1)
        const next = Math.min(BOLT_SEGMENTS, k + 1)

        let tx = this.spineX[next] - this.spineX[prev]
        let ty = this.spineY[next] - this.spineY[prev]
        let tz = this.spineZ[next] - this.spineZ[prev]
        const tLen = Math.max(0.0001, Math.hypot(tx, ty, tz))
        tx /= tLen
        ty /= tLen
        tz /= tLen

        let localIntensity = 0
        if (progress <= STRIKE_RATIO) {
          if (u <= headU + 0.04) {
            const distBehindHead = Math.max(0, headU - u)
            const headSpark = Math.exp(-distBehindHead * distBehindHead * 36.0)
            const trail = Math.max(0.24, 1.0 - distBehindHead * 0.78)
            localIntensity = (trail + headSpark * 0.75) * bolt.brightness * bolt.opacity
          }
        } else {
          const bodyWeight = 0.62 + 0.38 * Math.sin(u * Math.PI)
          localIntensity = afterFlicker * bodyWeight * bolt.brightness * bolt.opacity
        }

        const finalIntensity = localIntensity * thinkingEnergy

        const endTaper = Math.pow(Math.max(0, Math.sin(u * Math.PI)), 0.48)
        const headSwell =
          progress <= STRIKE_RATIO
            ? 1.0 + 0.5 * Math.exp(-Math.pow((u - headU) * 6.5, 2))
            : 0.9 - afterProgress * 0.36
        const crackleMod = 0.72 + 0.56 * bolt.widthJitter[k]
        const halfWidth =
          finalIntensity > 0.003
            ? bolt.baseHalfWidth * (0.24 + 0.76 * endTaper) * headSwell * crackleMod
            : 0

        const px = this.spineX[k]
        const py = this.spineY[k]
        const pz = this.spineZ[k]

        const vIdx0 = baseVertex + k * 2
        const vIdx1 = vIdx0 + 1

        const p0 = vIdx0 * 3
        const p1 = vIdx1 * 3
        positions[p0] = px
        positions[p0 + 1] = py
        positions[p0 + 2] = pz
        positions[p1] = px
        positions[p1 + 1] = py
        positions[p1 + 2] = pz

        tangents[p0] = tx
        tangents[p0 + 1] = ty
        tangents[p0 + 2] = tz
        tangents[p1] = tx
        tangents[p1 + 1] = ty
        tangents[p1 + 2] = tz

        const m0 = vIdx0 * 4
        const m1 = vIdx1 * 4
        arcMeta[m0] = u
        arcMeta[m0 + 1] = -1
        arcMeta[m0 + 2] = halfWidth
        arcMeta[m0 + 3] = finalIntensity

        arcMeta[m1] = u
        arcMeta[m1 + 1] = 1
        arcMeta[m1 + 2] = halfWidth
        arcMeta[m1 + 3] = finalIntensity
      }
    }

    return activeCount > 0 || thinkingEnergy > 0.004
  }
}
