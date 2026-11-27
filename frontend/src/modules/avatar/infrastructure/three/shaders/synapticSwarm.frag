varying float vDensity;
varying float vPulse;
varying float vDepthAlpha;
varying float vColorHeat;
varying float vPeakEnergy;
varying vec3 vGameColor;
varying float vGameAlpha;
varying float vGameBlend;
varying vec3 vPartyColor;
varying float vPartyBlend;

uniform float uVoiceLevel;
uniform float uHaloBoost;
uniform vec3 uIdleColor;
uniform vec3 uCoreColor;
uniform vec3 uAccentColor;

void main() {
  vec2 centered = gl_PointCoord - vec2(0.5);
  float dist = length(centered);

  if (dist > 0.5) {
    discard;
  }

  // Crisp luminous core with smooth exponential halo falloff (boosted cleanly when post-process Bloom is off)
  float core = exp(-dist * dist * 24.0);
  float halo = smoothstep(0.5, 0.0, dist);
  float shape = core * (0.85 * min(1.18, uHaloBoost)) + halo * halo * (0.38 * uHaloBoost);

  // 3-layer emissive color physics for Sera's Synaptic Swarm
  vec3 haloTint = mix(uIdleColor, uCoreColor, vColorHeat);
  float incandescence = core * vColorHeat * (0.35 + vPeakEnergy * 0.55);
  vec3 particleColor = mix(haloTint, uAccentColor, clamp(incandescence, 0.0, 0.85));

  float whiteCoreBoost = (1.0 - vColorHeat) * smoothstep(1.15, 1.85, vPulse) * core;
  particleColor = mix(particleColor, vec3(1.0), clamp(whiteCoreBoost * 0.75, 0.0, 0.85));

  float maxLuminance = mix(1.88, 1.62, vColorHeat);
  float luminance = mix(0.74, 1.28, vDensity) * vPulse * (1.0 + uVoiceLevel * 0.15);
  vec3 cloudColor = particleColor * min(luminance, maxLuminance);
  // In Modo Fiesta, bathe the 14,000-particle cloud in reactive neon aurora colors
  vec3 partyCloud = vPartyColor * (0.72 + core * 0.78) * mix(0.8, 1.32, vDensity);
  cloudColor = mix(cloudColor, partyCloud, vPartyBlend);
  float cloudAlpha = shape * mix(0.28, 0.94, vDensity) * vDepthAlpha;

  // Vibrant incandescent neon ships, plasma bolts & 3D particle score
  vec3 gameColor = vGameColor * (0.88 + core * 0.72);
  float gameAlpha = shape * clamp(vGameAlpha, 0.0, 1.0);

  vec3 finalColor = mix(cloudColor, gameColor, vGameBlend);
  float alpha = mix(cloudAlpha, gameAlpha, vGameBlend);
  if (alpha < 0.004) {
    discard;
  }
  gl_FragColor = vec4(finalColor, alpha);
}
