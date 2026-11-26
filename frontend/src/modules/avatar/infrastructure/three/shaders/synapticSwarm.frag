varying float vDensity;
varying float vPulse;
varying float vDepthAlpha;
varying float vColorHeat;
varying float vPeakEnergy;

uniform float uVoiceLevel;
uniform vec3 uIdleColor;
uniform vec3 uCoreColor;
uniform vec3 uAccentColor;

void main() {
  vec2 centered = gl_PointCoord - vec2(0.5);
  float dist = length(centered);

  if (dist > 0.5) {
    discard;
  }

  // Crisp luminous core with smooth exponential halo falloff
  float core = exp(-dist * dist * 24.0);
  float halo = smoothstep(0.5, 0.0, dist);
  float shape = core * 0.85 + halo * halo * 0.38;

  // 3-layer emissive color physics:
  // - Idle & Thinking stay pure stellar white (uIdleColor -> #FFFFFF at active neural nodes)
  // - Speaking core & synaptic sparks ignite in Crimson Ruby (uCoreColor)
  // - Hottest pinpoint centers desaturate smoothly toward incandescent rose-white (uAccentColor)
  vec3 haloTint = mix(uIdleColor, uCoreColor, vColorHeat);
  float incandescence = core * vColorHeat * (0.35 + vPeakEnergy * 0.55);
  vec3 particleColor = mix(haloTint, uAccentColor, clamp(incandescence, 0.0, 0.85));

  // Pure-white node flashes push gently toward crisp white core so Bloom captures idea sparks cleanly
  float whiteCoreBoost = (1.0 - vColorHeat) * smoothstep(1.15, 1.85, vPulse) * core;
  particleColor = mix(particleColor, vec3(1.0), clamp(whiteCoreBoost * 0.75, 0.0, 0.85));

  float maxLuminance = mix(1.88, 1.62, vColorHeat);
  float luminance = mix(0.74, 1.28, vDensity) * vPulse * (1.0 + uVoiceLevel * 0.15);
  vec3 finalColor = particleColor * min(luminance, maxLuminance);

  float alpha = shape * mix(0.28, 0.94, vDensity) * vDepthAlpha;
  gl_FragColor = vec4(finalColor, alpha);
}
