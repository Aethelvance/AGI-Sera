/**
 * Dependency-free runtime bridge between avatar, voice, and music stores so
 * live 7-second voice imitation never creates circular ESM module initialization cycles.
 */

type VoiceImitationStarter = (name: string, durationSec: number) => void

interface MusicPauseBridge {
  isPlaying: () => boolean
  pause: () => void
  resume: () => void
}

let voiceImitationStarter: VoiceImitationStarter | null = null
let musicPauseBridge: MusicPauseBridge | null = null

export function registerVoiceImitationStarter(starter: VoiceImitationStarter): void {
  voiceImitationStarter = starter
}

export function triggerVoiceImitationStart(name: string, durationSec: number): void {
  voiceImitationStarter?.(name, durationSec)
}

export function registerMusicPauseBridge(bridge: MusicPauseBridge): void {
  musicPauseBridge = bridge
}

export function pauseMusicIfPlayingForImitation(): boolean {
  if (!musicPauseBridge || !musicPauseBridge.isPlaying()) {
    return false
  }
  musicPauseBridge.pause()
  return true
}

export function resumeMusicAfterImitation(): void {
  musicPauseBridge?.resume()
}
