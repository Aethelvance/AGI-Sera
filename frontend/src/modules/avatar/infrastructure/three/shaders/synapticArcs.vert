attribute vec3 aTangent;
attribute vec4 aArcMeta; // x = u (0..1), y = side (-1 or +1), z = halfWidth, w = intensity

varying float vAcross;
varying float vIntensity;
varying float vDepthAlpha;

void main() {
  float side = aArcMeta.y;
  float halfWidth = aArcMeta.z;
  float intensity = aArcMeta.w;

  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  vec3 mvTangent = (modelViewMatrix * vec4(aTangent, 0.0)).xyz;
  float tanLen = length(mvTangent);
  vec3 safeTangent = tanLen > 0.0001 ? (mvTangent / tanLen) : vec3(0.0, 1.0, 0.0);

  vec3 viewDir = normalize(-mvPos.xyz);
  vec3 rawSide = cross(viewDir, safeTangent);
  float sideLen = length(rawSide);
  vec3 sideDir = sideLen > 0.001 ? (rawSide / sideLen) : vec3(1.0, 0.0, 0.0);

  mvPos.xyz += sideDir * (side * halfWidth);

  float depth = max(0.5, -mvPos.z);
  float nearFade = smoothstep(0.95, 2.2, depth);
  vAcross = side;
  vIntensity = intensity;
  vDepthAlpha = nearFade;

  gl_Position = projectionMatrix * mvPos;
}
