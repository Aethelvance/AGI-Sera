import { describe, expect, it } from 'vitest'
import { analyzeVoiceFrame } from './VoiceSignal'

describe('analyzeVoiceFrame', () => {
  it('returns silence when input is below the noise floor', () => {
    const frequencyBins = new Uint8Array(256).fill(2)
    const timeDomain = new Uint8Array(512).fill(128)

    const signal = analyzeVoiceFrame(frequencyBins, timeDomain, 48_000, 512)

    expect(signal.amplitude).toBe(0)
    expect(signal.lowBand).toBe(0)
    expect(signal.midBand).toBe(0)
    expect(signal.highBand).toBe(0)
    expect(signal.isSpeaking).toBe(false)
  })

  it('detects active speech and separates vocal frequency bands cleanly', () => {
    const fftSize = 512
    const sampleRate = 48_000
    const frequencyBins = new Uint8Array(fftSize / 2)
    const timeDomain = new Uint8Array(fftSize)

    // Populate mid vocal formant band (~500 Hz - 1800 Hz -> bins ~5..20)
    for (let i = 5; i <= 20; i++) {
      frequencyBins[i] = 180
    }
    // Populate slight high consonant band (~3500 Hz - 5500 Hz -> bins ~37..58)
    for (let i = 37; i <= 58; i++) {
      frequencyBins[i] = 90
    }
    // Oscillating waveform simulating normal voice energy
    for (let i = 0; i < timeDomain.length; i++) {
      timeDomain[i] = Math.round(128 + Math.sin(i * 0.2) * 34)
    }

    const signal = analyzeVoiceFrame(frequencyBins, timeDomain, sampleRate, fftSize)

    expect(signal.isSpeaking).toBe(true)
    expect(signal.amplitude).toBeGreaterThan(0.4)
    expect(signal.amplitude).toBeLessThanOrEqual(1)
    expect(signal.midBand).toBeGreaterThan(signal.highBand)
    expect(signal.highBand).toBeGreaterThan(0)
  })

  it('clamps extreme peaks safely to 1.0', () => {
    const frequencyBins = new Uint8Array(256).fill(255)
    const timeDomain = new Uint8Array(512)
    for (let i = 0; i < timeDomain.length; i++) {
      timeDomain[i] = i % 2 === 0 ? 255 : 0
    }

    const signal = analyzeVoiceFrame(frequencyBins, timeDomain, 48_000, 512)

    expect(signal.amplitude).toBe(1)
    expect(signal.lowBand).toBe(1)
    expect(signal.midBand).toBe(1)
    expect(signal.highBand).toBe(1)
    expect(signal.isSpeaking).toBe(true)
  })
})
