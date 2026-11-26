import { describe, expect, it } from 'vitest'
import { GenerateSynapticSwarmUseCase } from '../application/GenerateSynapticSwarmUseCase'
import { SwarmConfig } from './SwarmConfig'

describe('SwarmConfig and Synaptic Swarm generation', () => {
  it('enforces domain invariants on particle count, radius, and cluster count', () => {
    expect(() => SwarmConfig.create({ particleCount: 100 })).toThrow(RangeError)
    expect(() => SwarmConfig.create({ particleCount: 200_000 })).toThrow(RangeError)
    expect(() => SwarmConfig.create({ radius: 0 })).toThrow(RangeError)
    expect(() => SwarmConfig.create({ radius: -2 })).toThrow(RangeError)
    expect(() => SwarmConfig.create({ clusterCount: 0 })).toThrow(RangeError)
  })

  it('generates deterministic, volumetric 3D coordinates and organic neural cluster anchors', () => {
    const useCase = new GenerateSynapticSwarmUseCase()
    const first = useCase.execute({ particleCount: 2000, radius: 2, clusterCount: 8, seed: 7 })
    const second = useCase.execute({ particleCount: 2000, radius: 2, clusterCount: 8, seed: 7 })

    expect(first.count).toBe(2000)
    expect(first.clusterCount).toBe(8)
    expect(first.positions).toEqual(second.positions)
    expect(first.clusterCenters).toEqual(second.clusterCenters)
    expect(first.clusterAdjacency).toEqual(second.clusterAdjacency)
    expect(first.clusterIndices).toEqual(second.clusterIndices)
    expect(first.scales).toEqual(second.scales)

    expect(first.clusterCenters.length).toBe(8 * 3)
    expect(first.clusterAdjacency.length).toBe(8)

    for (let c = 0; c < first.clusterCount; c++) {
      const neighbors = first.clusterAdjacency[c]
      expect(neighbors.length).toBeGreaterThanOrEqual(4)
      for (const n of neighbors) {
        expect(n).not.toBe(c)
        expect(n).toBeGreaterThanOrEqual(0)
        expect(n).toBeLessThan(first.clusterCount)
      }
    }

    let minZ = Infinity
    let maxZ = -Infinity
    let clusterParticles = 0

    for (let i = 0; i < first.count; i++) {
      const i3 = i * 3
      const z = first.positions[i3 + 2]
      expect(Number.isFinite(first.positions[i3])).toBe(true)
      expect(Number.isFinite(first.positions[i3 + 1])).toBe(true)
      expect(Number.isFinite(z)).toBe(true)
      expect(first.densities[i]).toBeGreaterThanOrEqual(0)
      expect(first.densities[i]).toBeLessThanOrEqual(1)
      expect(first.scales[i]).toBeGreaterThan(0)

      const cIdx = first.clusterIndices[i]
      if (cIdx >= 0) {
        clusterParticles++
        expect(cIdx).toBeLessThan(8)
      }

      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
    }

    expect(maxZ - minZ).toBeGreaterThan(2)
    expect(clusterParticles).toBeGreaterThan(900)
  })
})
