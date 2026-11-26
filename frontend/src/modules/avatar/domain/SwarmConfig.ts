export interface SwarmConfigProps {
  readonly particleCount: number
  readonly radius: number
  readonly clusterCount: number
  readonly seed: number
}

export const DEFAULT_SWARM_CONFIG: SwarmConfigProps = {
  particleCount: 14_000,
  radius: 2.15,
  clusterCount: 16,
  seed: 42,
}

export class SwarmConfig {
  readonly particleCount: number
  readonly radius: number
  readonly clusterCount: number
  readonly seed: number

  private constructor(props: SwarmConfigProps) {
    this.particleCount = props.particleCount
    this.radius = props.radius
    this.clusterCount = props.clusterCount
    this.seed = props.seed
  }

  static create(props: Partial<SwarmConfigProps> = {}): SwarmConfig {
    const resolved: SwarmConfigProps = {
      particleCount: props.particleCount ?? DEFAULT_SWARM_CONFIG.particleCount,
      radius: props.radius ?? DEFAULT_SWARM_CONFIG.radius,
      clusterCount: props.clusterCount ?? DEFAULT_SWARM_CONFIG.clusterCount,
      seed: props.seed ?? DEFAULT_SWARM_CONFIG.seed,
    }

    if (
      !Number.isInteger(resolved.particleCount) ||
      resolved.particleCount < 500 ||
      resolved.particleCount > 100_000
    ) {
      throw new RangeError(
        `particleCount must be an integer between 500 and 100000 (received ${resolved.particleCount})`,
      )
    }

    if (!Number.isFinite(resolved.radius) || resolved.radius <= 0) {
      throw new RangeError(
        `radius must be a positive finite number (received ${resolved.radius})`,
      )
    }

    if (
      !Number.isInteger(resolved.clusterCount) ||
      resolved.clusterCount < 1 ||
      resolved.clusterCount > 64
    ) {
      throw new RangeError(
        `clusterCount must be an integer between 1 and 64 (received ${resolved.clusterCount})`,
      )
    }

    if (!Number.isInteger(resolved.seed)) {
      throw new RangeError(`seed must be an integer (received ${resolved.seed})`)
    }

    return new SwarmConfig(resolved)
  }
}
