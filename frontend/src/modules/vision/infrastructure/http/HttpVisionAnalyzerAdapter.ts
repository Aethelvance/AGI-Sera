import { EMPTY_OVERLAY } from '../../domain/VisualPerceptionState'
import type {
  DetectedItem,
  DetectionBoxOverlay,
  GarmentState,
  GazeLineOverlay,
  HandOverlay,
  NormalizedBox,
  VisionAnalyzerPort,
  VisualPerceptionState,
} from '../../domain/VisualPerceptionState'

interface RawVisionPayload {
  status?: string
  modelsReady?: boolean
  detectorBackend?: string
  fps?: number
  personPresent?: boolean
  gaze?: {
    lookingAtCamera?: boolean
    direction?: string
    confidence?: number
    yaw?: number
    pitch?: number
  }
  gender?: {
    label?: string
    confidence?: number
  }
  upperGarment?: {
    primaryColor?: string
    primaryHex?: string
    secondaryColor?: string | null
    secondaryHex?: string | null
  } | null
  hat?: {
    present?: boolean
    color?: string | null
    hex?: string | null
  } | null
  wearingGlasses?: boolean
  glassesConfidence?: number
  holding?: {
    left?: DetectedItem[]
    right?: DetectedItem[]
  }
  nearbyObjects?: DetectedItem[]
  overlay?: {
    faceBox?: NormalizedBox | null
    gazeLine?: GazeLineOverlay | null
    hands?: HandOverlay[]
    boxes?: DetectionBoxOverlay[]
  }
}

function mapPayloadToDomain(raw: RawVisionPayload): VisualPerceptionState {
  const validStatuses = new Set(['loading', 'ready', 'active', 'offline'])
  const status =
    raw.status && validStatuses.has(raw.status)
      ? (raw.status as VisualPerceptionState['status'])
      : 'offline'

  const upperGarment: GarmentState | null =
    raw.upperGarment && raw.upperGarment.primaryColor
      ? {
          primaryColor: raw.upperGarment.primaryColor,
          primaryHex: raw.upperGarment.primaryHex ?? '#888888',
          secondaryColor: raw.upperGarment.secondaryColor ?? null,
          secondaryHex: raw.upperGarment.secondaryHex ?? null,
        }
      : null

  return {
    status,
    modelsReady: Boolean(raw.modelsReady),
    detectorBackend: raw.detectorBackend ?? '',
    fps: typeof raw.fps === 'number' ? raw.fps : 0,
    personPresent: Boolean(raw.personPresent),
    gaze: {
      lookingAtCamera: Boolean(raw.gaze?.lookingAtCamera),
      direction: raw.gaze?.direction ?? 'ausente',
      confidence: typeof raw.gaze?.confidence === 'number' ? raw.gaze.confidence : 0,
      yaw: typeof raw.gaze?.yaw === 'number' ? raw.gaze.yaw : 0,
      pitch: typeof raw.gaze?.pitch === 'number' ? raw.gaze.pitch : 0,
    },
    gender: {
      label:
        raw.gender?.label === 'hombre' || raw.gender?.label === 'mujer'
          ? raw.gender.label
          : 'indeterminado',
      confidence: typeof raw.gender?.confidence === 'number' ? raw.gender.confidence : 0,
    },
    upperGarment,
    hat:
      raw.hat && raw.hat.present
        ? {
            present: true,
            color: raw.hat.color ?? null,
            hex: raw.hat.hex ?? null,
          }
        : null,
    wearingGlasses: Boolean(raw.wearingGlasses),
    glassesConfidence: typeof raw.glassesConfidence === 'number' ? raw.glassesConfidence : 0,
    holding: {
      left: Array.isArray(raw.holding?.left) ? raw.holding.left : [],
      right: Array.isArray(raw.holding?.right) ? raw.holding.right : [],
    },
    nearbyObjects: Array.isArray(raw.nearbyObjects) ? raw.nearbyObjects : [],
    overlay: raw.overlay
      ? {
          faceBox: raw.overlay.faceBox ?? null,
          gazeLine: raw.overlay.gazeLine ?? null,
          hands: Array.isArray(raw.overlay.hands) ? raw.overlay.hands : [],
          boxes: Array.isArray(raw.overlay.boxes) ? raw.overlay.boxes : [],
        }
      : EMPTY_OVERLAY,
  }
}

export class HttpVisionAnalyzerAdapter implements VisionAnalyzerPort {
  private readonly basePath: string

  constructor(basePath = '/api/v1/vision') {
    this.basePath = basePath
  }

  async analyzeFrame(jpegBlob: Blob, signal?: AbortSignal): Promise<VisualPerceptionState> {
    const response = await fetch(`${this.basePath}/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/jpeg' },
      body: jpegBlob,
      signal,
    })

    if (!response.ok) {
      throw new Error(`Vision analyze failed (HTTP ${response.status})`)
    }

    const raw = (await response.json()) as RawVisionPayload
    return mapPayloadToDomain(raw)
  }

  async reset(): Promise<void> {
    try {
      await fetch(`${this.basePath}/reset`, { method: 'POST' })
    } catch {
      // Best-effort reset
    }
  }
}
