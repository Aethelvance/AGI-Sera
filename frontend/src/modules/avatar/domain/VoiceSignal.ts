export interface VoiceSignal {
  readonly amplitude: number
  readonly lowBand: number
  readonly midBand: number
  readonly highBand: number
  readonly isSpeaking: boolean
}

export interface VoiceAnalysisConfig {
  readonly noiseFloor: number
  readonly speakingThreshold: number
  readonly rmsGain: number
  readonly bandGain: number
}

export const SILENT_VOICE_SIGNAL: VoiceSignal = {
  amplitude: 0,
  lowBand: 0,
  midBand: 0,
  highBand: 0,
  isSpeaking: false,
}

export const DEFAULT_VOICE_ANALYSIS_CONFIG: VoiceAnalysisConfig = {
  noiseFloor: 0.016,
  speakingThreshold: 0.055,
  rmsGain: 3.6,
  bandGain: 1.45,
}

function clamp01(value: number): number {
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

function averageBandEnergy(
  frequencyBins: Uint8Array,
  minHz: number,
  maxHz: number,
  sampleRate: number,
  fftSize: number,
): number {
  if (frequencyBins.length === 0 || sampleRate <= 0 || fftSize <= 0) {
    return 0
  }

  const hzPerBin = sampleRate / fftSize
  const startBin = Math.max(0, Math.floor(minHz / hzPerBin))
  const endBin = Math.min(frequencyBins.length - 1, Math.ceil(maxHz / hzPerBin))

  if (endBin < startBin) {
    return 0
  }

  let sum = 0
  for (let i = startBin; i <= endBin; i++) {
    sum += frequencyBins[i]
  }

  return sum / ((endBin - startBin + 1) * 255)
}

function shapeLevel(raw: number, noiseFloor: number, gain: number): number {
  const gated = Math.max(0, raw - noiseFloor) * gain
  return clamp01(Math.pow(clamp01(gated), 0.85))
}

/**
 * Pure domain analyzer mapping raw FFT frequency bins and time-domain PCM bytes
 * into normalized 0..1 vocal telemetry for real-time speaking animations.
 */
export function analyzeVoiceFrame(
  frequencyBins: Uint8Array,
  timeDomainSamples: Uint8Array,
  sampleRate: number,
  fftSize: number,
  config: VoiceAnalysisConfig = DEFAULT_VOICE_ANALYSIS_CONFIG,
): VoiceSignal {
  if (timeDomainSamples.length === 0) {
    return SILENT_VOICE_SIGNAL
  }

  let sumSquares = 0
  for (let i = 0; i < timeDomainSamples.length; i++) {
    const centered = (timeDomainSamples[i] - 128) / 128
    sumSquares += centered * centered
  }
  const rms = Math.sqrt(sumSquares / timeDomainSamples.length)

  const rawLow = averageBandEnergy(frequencyBins, 85, 300, sampleRate, fftSize)
  const rawMid = averageBandEnergy(frequencyBins, 300, 2400, sampleRate, fftSize)
  const rawHigh = averageBandEnergy(frequencyBins, 2400, 7500, sampleRate, fftSize)

  const amplitude = shapeLevel(rms, config.noiseFloor, config.rmsGain)
  const lowBand = shapeLevel(rawLow, config.noiseFloor * 1.4, config.bandGain)
  const midBand = shapeLevel(rawMid, config.noiseFloor * 1.3, config.bandGain * 1.15)
  const highBand = shapeLevel(rawHigh, config.noiseFloor * 1.2, config.bandGain * 1.3)

  const isSpeaking =
    amplitude >= config.speakingThreshold || midBand >= config.speakingThreshold * 1.25

  return {
    amplitude,
    lowBand,
    midBand,
    highBand,
    isSpeaking,
  }
}
