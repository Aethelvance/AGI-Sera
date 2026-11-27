import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebAudioStreamQueueAdapter } from './WebAudioStreamQueueAdapter'

class FakeAudioBufferSourceNode {
  buffer: AudioBuffer | null = null
  onended: (() => void) | null = null
  started = false
  stopped = false
  connect = vi.fn()
  disconnect = vi.fn()
  start = vi.fn(() => {
    this.started = true
  })
  stop = vi.fn(() => {
    this.stopped = true
  })
}

describe('WebAudioStreamQueueAdapter error recovery', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('recovers decodeChain after a corrupt WAV chunk so subsequent chunks still play', async () => {
    const createdSources: FakeAudioBufferSourceNode[] = []
    let decodeCall = 0

    class FakeAudioContext {
      state: AudioContextState = 'running'
      currentTime = 0
      destination = {} as AudioDestinationNode
      resume = vi.fn(async () => {})
      close = vi.fn(async () => {})
      createAnalyser = vi.fn(() => ({
        fftSize: 512,
        smoothingTimeConstant: 0.78,
        frequencyBinCount: 256,
        connect: vi.fn(),
        getByteFrequencyData: vi.fn(),
        getFloatTimeDomainData: vi.fn(),
      }))
      createBufferSource = vi.fn(() => {
        const node = new FakeAudioBufferSourceNode()
        createdSources.push(node)
        return node as unknown as AudioBufferSourceNode
      })
      decodeAudioData = vi.fn(async () => {
        decodeCall++
        if (decodeCall === 1) {
          throw new Error('corrupt wav chunk')
        }
        return { duration: 0.5 } as AudioBuffer
      })
    }

    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.stubGlobal('window', {
      AudioContext: FakeAudioContext,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    })

    const queue = new WebAudioStreamQueueAdapter()
    const rawBuf = new Uint8Array([0x01, 0x02, 0x03, 0x04]).buffer

    queue.enqueueWav(rawBuf, {
      index: 0,
      sentenceText: 'Frase corrupta',
      sentenceGapMs: 0,
      isSentenceStart: true,
      isSentenceEnd: true,
    })
    queue.enqueueWav(rawBuf, {
      index: 1,
      sentenceText: 'Frase valida',
      sentenceGapMs: 0,
      isSentenceStart: true,
      isSentenceEnd: true,
    })

    await new Promise((resolve) => setTimeout(resolve, 30))

    expect(decodeCall).toBe(2)
    expect(createdSources).toHaveLength(1)
    expect(createdSources[0].started).toBe(true)

    queue.stop()
  })
})
