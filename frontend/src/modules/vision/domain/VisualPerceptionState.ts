export interface GazeState {
  readonly lookingAtCamera: boolean
  readonly direction: string
  readonly confidence: number
  readonly yaw: number
  readonly pitch: number
}

export interface GarmentState {
  readonly primaryColor: string
  readonly primaryHex: string
  readonly secondaryColor?: string | null
  readonly secondaryHex?: string | null
}

export interface HatState {
  readonly present: boolean
  readonly color?: string | null
  readonly hex?: string | null
}

export interface GenderState {
  readonly label: 'hombre' | 'mujer' | 'indeterminado'
  readonly confidence: number
}

export interface DetectedItem {
  readonly label: string
  readonly confidence: number
}

export interface HoldingState {
  readonly left: readonly DetectedItem[]
  readonly right: readonly DetectedItem[]
}

export interface NormalizedBox {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

export interface GazeLineOverlay {
  readonly x1: number
  readonly y1: number
  readonly x2: number
  readonly y2: number
}

export interface HandOverlay extends NormalizedBox {
  readonly side: 'left' | 'right'
}

export interface DetectionBoxOverlay extends NormalizedBox {
  readonly label: string
  readonly category: 'glasses' | 'holding_left' | 'holding_right' | 'nearby'
  readonly confidence: number
}

export interface OverlayData {
  readonly faceBox: NormalizedBox | null
  readonly gazeLine: GazeLineOverlay | null
  readonly hands: readonly HandOverlay[]
  readonly boxes: readonly DetectionBoxOverlay[]
}

export interface VisualPerceptionState {
  readonly status: 'loading' | 'ready' | 'active' | 'offline'
  readonly modelsReady: boolean
  readonly detectorBackend: string
  readonly fps: number
  readonly personPresent: boolean
  readonly gaze: GazeState
  readonly gender: GenderState
  readonly upperGarment: GarmentState | null
  readonly hat: HatState | null
  readonly wearingGlasses: boolean
  readonly glassesConfidence: number
  readonly holding: HoldingState
  readonly nearbyObjects: readonly DetectedItem[]
  readonly overlay: OverlayData
}

export const EMPTY_OVERLAY: OverlayData = {
  faceBox: null,
  gazeLine: null,
  hands: [],
  boxes: [],
}

export const INITIAL_VISUAL_PERCEPTION: VisualPerceptionState = {
  status: 'offline',
  modelsReady: false,
  detectorBackend: '',
  fps: 0,
  personPresent: false,
  gaze: {
    lookingAtCamera: false,
    direction: 'ausente',
    confidence: 0,
    yaw: 0,
    pitch: 0,
  },
  gender: {
    label: 'indeterminado',
    confidence: 0,
  },
  upperGarment: null,
  hat: null,
  wearingGlasses: false,
  glassesConfidence: 0,
  holding: {
    left: [],
    right: [],
  },
  nearbyObjects: [],
  overlay: EMPTY_OVERLAY,
}

export interface VisionAnalyzerPort {
  analyzeFrame(jpegBlob: Blob, signal?: AbortSignal): Promise<VisualPerceptionState>
  reset(): Promise<void>
}
