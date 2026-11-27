varying float vDensity;
varying float vHeat;
varying float vAlpha;
varying vec3 vPartyColor;
varying float vPartyBlend;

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

  float core = exp(-dist * dist * 24.0);
  float halo = smoothstep(0.5, 0.0, dist);
  float shape = core * 0.82 + halo * halo * (0.36 * uHaloBoost);

  vec3 tint = mix(uIdleColor, uCoreColor, vHeat);
  vec3 color = mix(tint, uAccentColor, clamp(core * vHeat * 0.55, 0.0, 0.75));
  color *= mix(0.72, 1.24, vDensity);
  color = mix(color, vPartyColor * (0.72 + core * 0.65), vPartyBlend);

  float alpha = shape * vAlpha;
  if (alpha < 0.004) {
    discard;
  }
  gl_FragColor = vec4(color, alpha);
}
