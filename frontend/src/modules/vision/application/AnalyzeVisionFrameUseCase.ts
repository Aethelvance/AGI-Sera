import type {
  VisionAnalyzerPort,
  VisualPerceptionState,
} from '../domain/VisualPerceptionState'

export class AnalyzeVisionFrameUseCase {
  private readonly analyzer: VisionAnalyzerPort

  constructor(analyzer: VisionAnalyzerPort) {
    this.analyzer = analyzer
  }

  execute(jpegBlob: Blob, signal?: AbortSignal): Promise<VisualPerceptionState> {
    return this.analyzer.analyzeFrame(jpegBlob, signal)
  }

  reset(): Promise<void> {
    return this.analyzer.reset()
  }
}
