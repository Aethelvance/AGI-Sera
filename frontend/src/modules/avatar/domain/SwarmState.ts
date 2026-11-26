export type AvatarMode = 'idle' | 'listening' | 'thinking' | 'speaking' | 'game'

export interface SwarmMotionParams {
  readonly flowSpeed: number
  readonly turbulence: number
  readonly breathingAmplitude: number
  readonly pulseSpeed: number
  readonly pointBaseSize: number
}

export interface SwarmVisualConfig {
  readonly idleColor: string
  readonly speakingCoreColor: string
  readonly speakingAccentColor: string
  readonly colorMix: number
  readonly inhaleStrength: number
  readonly vocalWaveStrength: number
  readonly harmonicStrength: number
  readonly followThroughLag: number
  readonly bloomIntensity: number
  readonly sequenceGapMs: number
}

export const DEFAULT_SWARM_MOTION: SwarmMotionParams = {
  flowSpeed: 0.28,
  turbulence: 0.42,
  breathingAmplitude: 0.08,
  pulseSpeed: 1.15,
  pointBaseSize: 18,
}

export const DEFAULT_SWARM_VISUAL: SwarmVisualConfig = {
  idleColor: '#f4f7ff',
  speakingCoreColor: '#ff1f4b',
  speakingAccentColor: '#ffe4ec',
  colorMix: 0.85,
  inhaleStrength: 0.11,
  vocalWaveStrength: 0.28,
  harmonicStrength: 0.14,
  followThroughLag: 0.52,
  bloomIntensity: 0.38,
  sequenceGapMs: 320,
}
