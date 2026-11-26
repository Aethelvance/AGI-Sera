import type { SwarmConfig } from './SwarmConfig'

export interface SwarmParticleField {
  readonly count: number
  readonly clusterCount: number
  readonly positions: Float32Array
  /** Flat [x, y, z] coordinates of the organic neural cluster centers inside the cloud. */
  readonly clusterCenters: Float32Array
  /** Nearest organic neighbor indices for each cluster center (for neural spark routing). */
  readonly clusterAdjacency: readonly (readonly number[])[]
  /** Per-particle cluster index (0..clusterCount-1) for cluster knots, or -1 for filaments/halo. */
  readonly clusterIndices: Float32Array
  readonly seeds: Float32Array
  readonly scales: Float32Array
  readonly densities: Float32Array
}

interface Vec3Tuple {
  readonly x: number
  readonly y: number
  readonly z: number
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function gaussianRandom(rand: () => number): number {
  const u1 = Math.max(rand(), 1e-7)
  const u2 = rand()
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
}

function randomUnitVector(rand: () => number): Vec3Tuple {
  const u = rand() * 2 - 1
  const theta = rand() * Math.PI * 2
  const r = Math.sqrt(Math.max(0, 1 - u * u))
  return {
    x: r * Math.cos(theta),
    y: u,
    z: r * Math.sin(theta),
  }
}

function generateClusterCenters(
  clusterCount: number,
  radius: number,
  rand: () => number,
): Vec3Tuple[] {
  const centers: Vec3Tuple[] = []
  const goldenAngle = Math.PI * (3 - Math.sqrt(5))

  for (let i = 0; i < clusterCount; i++) {
    const t = clusterCount === 1 ? 0.5 : (i + 0.5) / clusterCount
    const y = 1 - 2 * t
    const ringRadius = Math.sqrt(Math.max(0, 1 - y * y))
    const angle = goldenAngle * i + (rand() - 0.5) * 0.45
    const dist = radius * (0.28 + 0.54 * Math.cbrt(rand()))

    centers.push({
      x: Math.cos(angle) * ringRadius * dist,
      y: y * dist * 0.88,
      z: Math.sin(angle) * ringRadius * dist,
    })
  }

  return centers
}

/**
 * Builds an organic spatial adjacency list connecting each cluster to its nearest
 * neighbors plus one mid-range bridge so neural sparks hop locally and occasionally leap across the cloud.
 */
function buildClusterAdjacency(centers: readonly Vec3Tuple[]): readonly (readonly number[])[] {
  const count = centers.length
  if (count <= 1) {
    return centers.map(() => [])
  }

  const localNeighborCount = Math.min(4, count - 1)
  return centers.map((origin, idx) => {
    const ranked: { index: number; dist: number }[] = []
    for (let j = 0; j < count; j++) {
      if (j === idx) continue
      const target = centers[j]
      const dist = Math.hypot(origin.x - target.x, origin.y - target.y, origin.z - target.z)
      ranked.push({ index: j, dist })
    }
    ranked.sort((a, b) => a.dist - b.dist)

    const neighbors = ranked.slice(0, localNeighborCount).map((entry) => entry.index)
    // Include one mid-range partner so some bold arcs span deeper across the nebula
    const midBridgeIndex = Math.min(ranked.length - 1, Math.floor(ranked.length * 0.62))
    if (midBridgeIndex >= localNeighborCount) {
      neighbors.push(ranked[midBridgeIndex].index)
    }

    return neighbors
  })
}

/**
 * Generates a volumetric 3D organic synaptic swarm:
 * - 55% neural cluster knots anchored around organic 3D cluster centers
 * - 30% curved inter-cluster synaptic filaments
 * - 15% wide ambient halo dust
 */
export function buildSynapticSwarmField(config: SwarmConfig): SwarmParticleField {
  const { particleCount, radius, clusterCount, seed } = config
  const rand = createMulberry32(seed)

  const positions = new Float32Array(particleCount * 3)
  const clusterCenters = new Float32Array(clusterCount * 3)
  const clusterIndices = new Float32Array(particleCount)
  const seeds = new Float32Array(particleCount * 3)
  const scales = new Float32Array(particleCount)
  const densities = new Float32Array(particleCount)

  const centers = generateClusterCenters(clusterCount, radius, rand)
  const clusterAdjacency = buildClusterAdjacency(centers)

  for (let c = 0; c < clusterCount; c++) {
    const c3 = c * 3
    clusterCenters[c3] = centers[c].x
    clusterCenters[c3 + 1] = centers[c].y
    clusterCenters[c3 + 2] = centers[c].z
  }

  const clusterBoundary = Math.floor(particleCount * 0.55)
  const filamentBoundary = Math.floor(particleCount * 0.85)

  for (let i = 0; i < particleCount; i++) {
    const i3 = i * 3
    let x = 0
    let y = 0
    let z = 0
    let clusterIdx = -1
    let density = 0.5
    let scale = 1.0

    if (i < clusterBoundary) {
      clusterIdx = i % clusterCount
      const cluster = centers[clusterIdx]
      const spread = radius * (0.15 + 0.14 * rand())
      const ox = gaussianRandom(rand) * spread
      const oy = gaussianRandom(rand) * spread
      const oz = gaussianRandom(rand) * spread

      x = cluster.x + ox
      y = cluster.y + oy
      z = cluster.z + oz

      const offsetNorm = Math.min(1, Math.hypot(ox, oy, oz) / (spread * 2.4))
      density = 1 - offsetNorm * 0.65
      scale = 0.55 + Math.pow(rand(), 2.2) * 1.65
    } else if (i < filamentBoundary) {
      const indexA = Math.floor(rand() * clusterCount)
      const indexB =
        (indexA + 1 + Math.floor(rand() * Math.max(1, clusterCount - 1))) % clusterCount
      const a = centers[indexA]
      const b = centers[indexB]
      const t = rand()

      const midX = a.x + (b.x - a.x) * t
      const midY = a.y + (b.y - a.y) * t
      const midZ = a.z + (b.z - a.z) * t
      const arc = Math.sin(t * Math.PI) * radius * 0.12
      const jitter = radius * 0.085

      x = midX * (1 + arc * 0.18) + gaussianRandom(rand) * jitter
      y = midY * (1 + arc * 0.18) + gaussianRandom(rand) * jitter
      z = midZ * (1 + arc * 0.18) + gaussianRandom(rand) * jitter

      density = 0.45 + Math.sin(t * Math.PI) * 0.3
      scale = 0.45 + rand() * 0.9
    } else {
      const dir = randomUnitVector(rand)
      const dist = radius * (0.75 + Math.pow(rand(), 0.7) * 0.95)
      x = dir.x * dist
      y = dir.y * dist * 0.9
      z = dir.z * dist

      density = 0.18 + rand() * 0.28
      scale = 0.35 + rand() * 0.75
    }

    positions[i3] = x
    positions[i3 + 1] = y
    positions[i3 + 2] = z

    clusterIndices[i] = clusterIdx

    seeds[i3] = rand() * Math.PI * 2
    seeds[i3 + 1] = 0.5 + rand() * 1.5
    seeds[i3 + 2] = rand()

    scales[i] = scale
    densities[i] = density
  }

  return {
    count: particleCount,
    clusterCount,
    positions,
    clusterCenters,
    clusterAdjacency,
    clusterIndices,
    seeds,
    scales,
    densities,
  }
}
