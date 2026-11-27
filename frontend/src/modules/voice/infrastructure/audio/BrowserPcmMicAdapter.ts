const TARGET_SAMPLE_RATE = 16000
const CHUNK_SAMPLES = 512 // 32 ms at 16 kHz (exact Silero VAD frame size)

const WORKLET_CODE = `
class Pcm16DownsampleProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / ${TARGET_SAMPLE_RATE};
    this.srcOffset = 0;
    this.outBuf = new Int16Array(${CHUNK_SAMPLES});
    this.outIdx = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) {
      return true;
    }
    const ch = input[0];
    let pos = this.srcOffset;
    while (pos < ch.length) {
      const i0 = Math.floor(pos);
      const i1 = Math.min(i0 + 1, ch.length - 1);
      const frac = pos - i0;
      const sample = ch[i0] + (ch[i1] - ch[i0]) * frac;
      const clamped = Math.max(-1, Math.min(1, sample));
      this.outBuf[this.outIdx++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;

      if (this.outIdx >= ${CHUNK_SAMPLES}) {
        const copy = this.outBuf.slice();
        this.port.postMessage(copy.buffer, [copy.buffer]);
        this.outIdx = 0;
      }
      pos += this.ratio;
    }
    this.srcOffset = pos - ch.length;
    return true;
  }
}
registerProcessor('pcm16-downsample-processor', Pcm16DownsampleProcessor);
`

/**
 * Captures browser microphone with hardware Acoustic Echo Cancellation (AEC),
 * noise suppression, and auto gain control, downsampling via AudioWorklet to
 * 16 kHz PCM16 frames for real-time Silero VAD + faster-whisper streaming.
 */
export class BrowserPcmMicAdapter {
  private stream: MediaStream | null = null
  private context: AudioContext | null = null
  private sourceNode: MediaStreamAudioSourceNode | null = null
  private workletNode: AudioWorkletNode | null = null
  private silentGain: GainNode | null = null
  private workletUrl: string | null = null
  private startSeq = 0

  async start(onFrame: (pcm16Buffer: ArrayBuffer) => void, onEnded?: () => void): Promise<void> {
    this.stop()
    const seq = ++this.startSeq

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Tu navegador no soporta captura de micrófono.')
    }

    let stream: MediaStream | null = null
    let context: AudioContext | null = null
    let sourceNode: MediaStreamAudioSourceNode | null = null
    let workletNode: AudioWorkletNode | null = null
    let silentGain: GainNode | null = null
    let workletUrl: string | null = null

    const cleanupLocal = () => {
      if (workletNode) {
        workletNode.port.onmessage = null
        workletNode.disconnect()
      }
      if (sourceNode) {
        sourceNode.disconnect()
      }
      if (silentGain) {
        silentGain.disconnect()
      }
      if (context) {
        void context.close()
      }
      if (stream) {
        for (const t of stream.getTracks()) {
          t.stop()
        }
      }
      if (workletUrl) {
        URL.revokeObjectURL(workletUrl)
      }
    }

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      })
      if (seq !== this.startSeq) {
        cleanupLocal()
        return
      }

      const [track] = stream.getAudioTracks()
      if (track && onEnded) {
        track.addEventListener('ended', () => {
          if (seq === this.startSeq) {
            onEnded()
          }
        })
      }

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      context = new AudioCtx()
      if (context.state === 'suspended') {
        await context.resume()
      }
      if (seq !== this.startSeq) {
        cleanupLocal()
        return
      }

      const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' })
      workletUrl = URL.createObjectURL(blob)
      await context.audioWorklet.addModule(workletUrl)
      if (seq !== this.startSeq) {
        cleanupLocal()
        return
      }

      sourceNode = context.createMediaStreamSource(stream)
      workletNode = new AudioWorkletNode(context, 'pcm16-downsample-processor')
      workletNode.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
        if (seq === this.startSeq && event.data) {
          onFrame(event.data)
        }
      }

      // Keep audio graph pulled without routing mic back to speakers (zero feedback loop)
      silentGain = context.createGain()
      silentGain.gain.value = 0

      sourceNode.connect(workletNode)
      workletNode.connect(silentGain)
      silentGain.connect(context.destination)

      this.stream = stream
      this.context = context
      this.sourceNode = sourceNode
      this.workletNode = workletNode
      this.silentGain = silentGain
      this.workletUrl = workletUrl
    } catch (err) {
      cleanupLocal()
      throw err
    }
  }

  stop(): void {
    this.startSeq++
    if (this.workletNode) {
      this.workletNode.port.onmessage = null
      this.workletNode.disconnect()
      this.workletNode = null
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect()
      this.sourceNode = null
    }
    if (this.silentGain) {
      this.silentGain.disconnect()
      this.silentGain = null
    }
    if (this.context) {
      void this.context.close()
      this.context = null
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop()
      }
      this.stream = null
    }
    if (this.workletUrl) {
      URL.revokeObjectURL(this.workletUrl)
      this.workletUrl = null
    }
  }
}
