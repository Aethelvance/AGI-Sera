attribute vec3 aSeed;
attribute float aScale;
attribute float aDensity;

uniform float uTime;
uniform float uFlowTime;
uniform float uPixelRatio;
uniform float uBaseSize;
uniform float uVoiceLevel;
uniform float uColorEnergy;
uniform float uThinking;
uniform float uGameBlend;
uniform float uPartyBlend;
uniform vec3 uAlbumPrimary;
uniform vec3 uAlbumAccent;
uniform float uAlbumPaletteBlend;

varying float vDensity;
varying float vHeat;
varying float vAlpha;
varying vec3 vPartyColor;
varying float vPartyBlend;

void main() {
  vec3 basePos = position;
  float radialDist = length(basePos);
  vec3 radialDir = basePos / max(radialDist, 0.0001);

  // Pure-GPU zero-CPU harmonic curl drift (super cheap trig -> < 0.3ms for 12,000 extra particles!)
  float t = uFlowTime * (0.78 + uThinking * 0.65);
  float p1 = basePos.x * 0.95 + t + aSeed.x * 6.2831;
  float p2 = basePos.y * 1.05 - t * 0.85 + aSeed.y * 6.2831;
  float p3 = basePos.z * 0.9 + t * 0.65 + aSeed.z * 6.2831;

  vec3 harmonicDrift = vec3(
    sin(p2) * cos(p3),
    sin(p3) * cos(p1),
    sin(p1) * cos(p2)
  ) * (0.24 + uVoiceLevel * 0.22 + uThinking * 0.14);

  // Subtle laminar stream tangent while thinking
  vec3 tangent = normalize(cross(vec3(0.18, 1.0, 0.24), basePos) + vec3(0.0001));
  vec3 thinkFlow = tangent * (sin(dot(basePos, vec3(0.8, 1.2, -0.5)) - t * 1.9) * 0.22 * uThinking);

  float breath = 1.0 + sin(uTime * 0.72 - radialDist * 0.58) * 0.055 + uVoiceLevel * 0.14;
  // Gently expand & quiet into deep stardust veil when foreground games/karaoke/boot title are active
  float fgQuiet = smoothstep(0.0, 1.0, clamp(uGameBlend, 0.0, 1.0));
  vec3 pos = (basePos * breath + harmonicDrift + thinkFlow) * mix(1.0, 1.68, fgQuiet);

  vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
  float depth = max(0.6, -mvPosition.z);

  float twinkle = 0.72 + 0.28 * sin(uTime * (1.5 + aSeed.y * 1.8) + aSeed.x * 12.0);
  float coreProx = 1.0 - smoothstep(0.35, 2.75, radialDist);

  vDensity = aDensity;
  vHeat = clamp(coreProx * (0.68 + aSeed.z * 0.45) * uColorEnergy, 0.0, 1.0);
  vAlpha = twinkle * mix(0.22, 0.72, aDensity) * mix(1.0, 0.16, fgQuiet);

  float auroraPhase = dot(pos, vec3(0.7, 0.9, 0.5)) + uTime * 1.2 + aSeed.x;
  vec3 neonWave = 0.55 + 0.45 * cos(auroraPhase + vec3(0.0, 2.094, 4.188));
  vec3 albumWave = mix(uAlbumPrimary, uAlbumAccent, 0.5 + 0.5 * sin(auroraPhase * 0.8));
  vPartyColor = mix(neonWave, albumWave, clamp(uAlbumPaletteBlend, 0.0, 0.75)) * (1.05 + uVoiceLevel * 0.35);
  vPartyBlend = clamp(uPartyBlend, 0.0, 1.0);

  float ptSize = uBaseSize * 0.86 * aScale * (1.0 + uVoiceLevel * 0.18) * uPixelRatio * (1.0 / max(1.7, depth));
  gl_PointSize = clamp(ptSize, 1.15 * uPixelRatio, 16.0);
  gl_Position = projectionMatrix * mvPosition;
}
