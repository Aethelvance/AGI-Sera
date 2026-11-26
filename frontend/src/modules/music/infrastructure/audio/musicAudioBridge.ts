import type { MusicAudioSample } from '../../domain/MusicTypes'

const sample: MusicAudioSample = {
  bass: 0,
  mid: 0,
  treble: 0,
  rms: 0,
  active: false,
  musicMode: false,
  clapPulse: 0,
}

export function writeMusicAudioSample(
  bass: number,
  mid: number,
  treble: number,
  rms: number,
  active: boolean,
  musicMode: boolean,
): void {
  sample.bass = bass
  sample.mid = mid
  sample.treble = treble
  sample.rms = rms
  sample.active = active
  sample.musicMode = musicMode
}

export function triggerMusicClapPulse(strength = 1.0): void {
  sample.clapPulse = Math.max(sample.clapPulse, Math.min(1, strength))
}

export function readMusicAudioSample(decayDeltaSec = 0): MusicAudioSample {
  if (decayDeltaSec > 0 && sample.clapPulse > 0) {
    sample.clapPulse = Math.max(0, sample.clapPulse - decayDeltaSec * 2.8)
  }
  return sample
}
