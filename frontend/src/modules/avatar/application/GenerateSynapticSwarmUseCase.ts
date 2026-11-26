import { SwarmConfig } from '../domain/SwarmConfig'
import type { SwarmConfigProps } from '../domain/SwarmConfig'
import { buildSynapticSwarmField } from '../domain/SwarmParticleField'
import type { SwarmParticleField } from '../domain/SwarmParticleField'

export class GenerateSynapticSwarmUseCase {
  execute(input: Partial<SwarmConfigProps> = {}): SwarmParticleField {
    const config = SwarmConfig.create(input)
    return buildSynapticSwarmField(config)
  }
}
