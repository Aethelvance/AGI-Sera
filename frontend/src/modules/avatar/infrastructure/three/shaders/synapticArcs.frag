varying float vAcross;
varying float vIntensity;
varying float vDepthAlpha;

uniform vec3 uArcColor;

void main() {
  if (vIntensity <= 0.003) {
    discard;
  }

  float crossDist = abs(vAcross);

  // Ultra-fine luminous electric filament core + delicate translucent plasma halo
  float core = exp(-crossDist * crossDist * 20.0);
  float sheath = pow(max(0.0, 1.0 - crossDist), 2.8) * 0.42;
  float profile = core + sheath;

  // Higher-opacity bolts burn pure crisp white; lower-opacity sparks remain airy and translucent
  vec3 color = mix(uArcColor, vec3(1.0), clamp(core * (0.45 + vIntensity * 0.55), 0.0, 1.0));
  vec3 finalColor = color * (0.62 + vIntensity * 1.15);
  float alpha = clamp(profile * vIntensity * vDepthAlpha, 0.0, 0.94);

  gl_FragColor = vec4(finalColor, alpha);
}
