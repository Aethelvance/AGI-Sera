import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../../domain/MusicTypes'
import { WebAudioMusicEngine } from './WebAudioMusicEngine'

function makeTrack(id: string, title: string): MusicTrack {
  return {
    id,
    title,
    artist: 'Test Artist',
    durationSec: 180,
    fileName: `${id}.m4a`,
    source: 'spotify_local',
    hasLyrics: false,
    isBase: false,
    createdAt: new Date().toISOString(),
  }
}

describe('WebAudioMusicEngine dual-deck race guard', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('pauses and silences a superseded playTrack call when two rapid skips overlap', async () => {
    const audioInstances: Array<{
      src: string
      currentTime: number
      paused: boolean
      crossOrigin: string
      preload: string
      addEventListener: ReturnType<typeof vi.fn>
      play: ReturnType<typeof vi.fn>
      pause: ReturnType<typeof vi.fn>
    }> = []

    const pendingPlayResolvers: Array<() => void> = []

    class FakeAudio {
      src = ''
      currentTime = 0
      paused = true
      crossOrigin = ''
      preload = ''
      addEventListener = vi.fn()
      play = vi.fn(() => {
        this.paused = false
        return new Promise<void>((resolve) => {
          pendingPlayResolvers.push(resolve)
        })
      })
      pause = vi.fn(() => {
        this.paused = true
      })

      constructor() {
        audioInstances.push(this)
      }
    }

    const makeParam = () => ({
      value: 0,
      cancelScheduledValues: vi.fn(),
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
    })

    class FakeAudioContext {
      state: AudioContextState = 'running'
      currentTime = 1
      destination = {} as AudioDestinationNode
      resume = vi.fn(async () => {})
      close = vi.fn(async () => {})
      createBiquadFilter = vi.fn(() => ({
        type: 'peaking',
        frequency: makeParam(),
        Q: makeParam(),
        gain: makeParam(),
        connect: vi.fn(),
      }))
      createGain = vi.fn(() => ({
        gain: makeParam(),
        connect: vi.fn(),
      }))
      createDynamicsCompressor = vi.fn(() => ({
        threshold: makeParam(),
        knee: makeParam(),
        ratio: makeParam(),
        attack: makeParam(),
        release: makeParam(),
        connect: vi.fn(),
        disconnect: vi.fn(),
      }))
      createAnalyser = vi.fn(() => ({
        fftSize: 256,
        smoothingTimeConstant: 0.78,
        frequencyBinCount: 128,
        connect: vi.fn(),
        getByteFrequencyData: vi.fn(),
      }))
      createMediaElementSource = vi.fn(() => ({ connect: vi.fn() }))
    }

    vi.stubGlobal('Audio', FakeAudio)
    vi.stubGlobal('window', {
      AudioContext: FakeAudioContext,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      requestAnimationFrame: vi.fn(() => 1),
      cancelAnimationFrame: vi.fn(),
    })

    const engine = new WebAudioMusicEngine()
    const playA = engine.playTrack(makeTrack('trk_a', 'Song A'), '/stream/a', true)
    const playB = engine.playTrack(makeTrack('trk_b', 'Song B'), '/stream/b', true)

    // Both calls started awaiting play() before either resolved; resolve B first, then stale A!
    expect(pendingPlayResolvers).toHaveLength(2)
    pendingPlayResolvers[1]()
    const okB = await playB
    pendingPlayResolvers[0]()
    const okA = await playA

    expect(okB).toBe(true)
    expect(okA).toBe(false)

    // Exactly one deck is actively playing Song B (never zero, never two overlapping songs!)
    const playingDecks = audioInstances.filter((a) => !a.paused)
    expect(playingDecks).toHaveLength(1)
    expect(playingDecks[0].src).toBe('/stream/b')

    engine.dispose()
  })
})
