import {
  GRAPHICS_SPECS,
  classifyGraphicsTier,
  type GraphicsQualitySpec,
  type GraphicsTier,
} from '../../domain/GraphicsQualityProfile'

function probeWebGLRenderer(): string {
  if (typeof document === 'undefined') return ''
  try {
    const canvas = document.createElement('canvas')
    const gl =
      (canvas.getContext('webgl2') as WebGL2RenderingContext | null) ||
      (canvas.getContext('webgl') as WebGLRenderingContext | null)
    if (!gl) return ''
    const ext = gl.getExtension('WEBGL_debug_renderer_info')
    const renderer = ext
      ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '')
      : String(gl.getParameter(gl.RENDERER) ?? '')
    const lose = gl.getExtension('WEBGL_lose_context')
    lose?.loseContext()
    return renderer
  } catch {
    return ''
  }
}

export function detectInitialGraphicsTier(): GraphicsTier {
  if (typeof window === 'undefined') return 'high'
  const ua = navigator.userAgent || ''
  const coarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false
  const viewportMinPx = Math.min(window.innerWidth || 1024, window.innerHeight || 768)
  const isMobile =
    coarsePointer || /android|iphone|ipad|ipod|mobile/i.test(ua) || viewportMinPx < 640
  const hardwareConcurrency = navigator.hardwareConcurrency || 4
  const deviceMemoryGb = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 0
  const renderer = probeWebGLRenderer()

  return classifyGraphicsTier({
    renderer,
    isMobile,
    hardwareConcurrency,
    deviceMemoryGb,
    viewportMinPx,
  })
}

export function getGraphicsSpec(tier: GraphicsTier): GraphicsQualitySpec {
  return GRAPHICS_SPECS[tier]
}
