attribute float aClusterIndex;
attribute vec3 aSeed;
attribute float aScale;
attribute float aDensity;
attribute vec3 aGamePos;
attribute vec3 aGameColor;
attribute vec2 aGameMeta;

uniform float uTime;
uniform float uFlowTime;
uniform float uDriftTime;
uniform float uPixelRatio;
uniform float uTurbulence;
uniform float uBreathingAmplitude;
uniform float uPulseSpeed;
uniform float uBaseSize;
uniform float uParticleDensity;
uniform float uPointSizeBoost;
uniform float uGameBlend;
uniform float uPartyBlend;
uniform float uPartyExit;
uniform vec3 uAlbumPrimary;
uniform vec3 uAlbumAccent;
uniform float uAlbumPaletteBlend;

uniform float uVoiceLevel;
uniform float uVoiceLow;
uniform float uVoiceMid;
uniform float uVoiceHigh;
uniform float uVocalPhase;
uniform float uInhale;
uniform float uThinking;
uniform float uColorEnergy;
uniform float uNodeActivity[16];

uniform float uInhaleStrength;
uniform float uVocalWaveStrength;
uniform float uHarmonicStrength;
uniform float uFollowThroughLag;
uniform float uColorMix;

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

// Ashima 3D Simplex Noise for volumetric organic displacement
vec4 permute(vec4 x) {
  return mod(((x * 34.0) + 1.0) * x, 289.0);
}

vec4 taylorInvSqrt(vec4 r) {
  return 1.79284291400159 - 0.85373472095314 * r;
}

float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);

  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);

  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);

  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;

  i = mod(i, 289.0);
  vec4 p = permute(
    permute(
      permute(i.z + vec4(0.0, i1.z, i2.z, 1.0)) +
        i.y +
        vec4(0.0, i1.y, i2.y, 1.0)
    ) +
      i.x +
      vec4(0.0, i1.x, i2.x, 1.0)
  );

  float n_ = 1.0 / 7.0;
  vec3 ns = n_ * D.wyz - D.xzx;

  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);

  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);

  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);

  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);

  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));

  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;

  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);

  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x;
  p1 *= norm.y;
  p2 *= norm.z;
  p3 *= norm.w;

  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

float readNodeActivity(float clusterIdx) {
  float activity = 0.0;
  for (int k = 0; k < 16; k++) {
    float match = 1.0 - step(0.5, abs(clusterIdx - float(k)));
    activity += uNodeActivity[k] * match;
  }
  return activity;
}

void main() {
  // Adaptive hardware density gate: aSeed.z is strictly in [0..1] (aSeed.x is [0..2*PI]!).
  // Never cull a single particle when uParticleDensity >= 0.999.
  if (uParticleDensity < 0.999 && aSeed.z > uParticleDensity) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }

  float globalGame = smoothstep(0.0, 1.0, clamp(uGameBlend, 0.0, 1.0));
  float isCloudReserved = step(aGameMeta.y, -0.05);
  float smoothGame = globalGame * (1.0 - isCloudReserved);

  // Fast-path when particle is 100% locked into Boot Cinematic, 3D Games, or Holograms:
  // skips all 6 expensive 3D Simplex Noise evaluations (-80% vertex ALU cost!)
  if (smoothGame >= 0.995) {
    vec4 mvPosFast = modelViewMatrix * vec4(aGamePos, 1.0);
    float depthFast = max(0.5, -mvPosFast.z);
    vDensity = aDensity;
    vPulse = 1.0;
    vDepthAlpha = 1.0;
    vColorHeat = 0.0;
    vPeakEnergy = 0.0;
    vGameColor = aGameColor;
    vGameAlpha = aGameMeta.y;
    vGameBlend = 1.0;
    vPartyColor = vec3(0.0);
    vPartyBlend = 0.0;
    float gameSizeFast =
      uBaseSize * 1.18 * uPointSizeBoost * max(0.01, aGameMeta.x) * uPixelRatio * (1.0 / max(1.8, depthFast));
    gl_PointSize = clamp(gameSizeFast, aGameMeta.y <= 0.001 ? 0.0 : 1.45 * uPixelRatio, 24.0);
    gl_Position = projectionMatrix * mvPosFast;
    return;
  }

  vec3 basePos = position;
  float radialDist = length(basePos);
  vec3 radialDir = basePos / max(radialDist, 0.0001);

  // Seamless organic flow field (skip when 100% in thinking river -> saves 3x 3D snoise)
  float t = uFlowTime + uVocalPhase * 0.24;
  vec3 idleFlow = vec3(0.0);
  if (uThinking < 0.995) {
    vec3 sampleCoord = basePos * 0.48 + vec3(0.0, t * 0.6, t * 0.35);
    idleFlow = vec3(
      snoise(sampleCoord),
      snoise(sampleCoord + vec3(19.3, -7.1, 11.7)),
      snoise(sampleCoord + vec3(-13.7, 23.4, -5.9))
    );
  }

  // Cohesive river-like laminar currents during thinking (skip when uThinking == 0 -> saves 3x 3D snoise!)
  float riverWave = 0.0;
  vec3 riverCurrent = vec3(0.0);
  if (uThinking > 0.005) {
    vec3 riverDir = normalize(vec3(0.92, 0.22, -0.32));
    vec3 riverCoord = basePos * 0.31 - riverDir * (uFlowTime * 1.18) + vec3(0.0, sin(uFlowTime * 0.4) * 0.35, 0.0);
    vec3 rawRiver = vec3(
      snoise(riverCoord),
      snoise(riverCoord + vec3(11.4, -17.2, 6.8)),
      snoise(riverCoord + vec3(-8.6, 14.9, -12.3))
    );
    vec3 streamAxis = normalize(vec3(0.18, 1.0, 0.24));
    vec3 tangentRaw = cross(streamAxis, basePos);
    float tangentLen = length(tangentRaw);
    vec3 riverTangent = tangentLen > 0.001 ? (tangentRaw / tangentLen) : vec3(1.0, 0.0, 0.0);
    riverWave = sin(dot(basePos, vec3(0.85, 1.35, -0.55)) - uDriftTime * 2.15);
    riverCurrent =
      rawRiver * 0.68 +
      cross(riverDir, rawRiver) * 0.46 +
      riverTangent * (0.48 * riverWave + 0.36 * rawRiver.y);
  }

  vec3 flow = mix(idleFlow, riverCurrent, uThinking);

  // Calm per-particle random jitter slightly while thinking so the cohesive river currents read crisply
  float phase =
    aSeed.x +
    uDriftTime * (0.35 + aSeed.y * 0.35) +
    uVocalPhase * (0.7 + aSeed.z * 0.55);
  vec3 microDrift = vec3(
    sin(phase),
    cos(phase * 0.87 + aSeed.z * 6.2831),
    sin(phase * 0.73 - aSeed.x)
  ) * (0.065 + uVoiceHigh * 0.14 + uVoiceLevel * 0.05) * (1.0 - uThinking * 0.42);

  // 1. Speaking anticipation (inhale contraction on phrase onset)
  float coreProximity = 1.0 - smoothstep(0.25, 2.5, radialDist);
  float inhalePull = -uInhale * uInhaleStrength * mix(0.45, 1.28, coreProximity);

  // 2. Layered follow-through acoustic ripple radiating from the core outward
  float laggedPhase = uVocalPhase * 5.2 - radialDist * (3.8 + uFollowThroughLag * 2.4);
  float acousticWave = sin(laggedPhase);
  float vocalRipple =
    acousticWave * uVocalWaveStrength * (uVoiceMid * 0.78 + uVoiceLevel * 0.42) * mix(0.6, 1.25, aDensity);

  // 3. Subtle 3D harmonic prosody sculpting the cloud silhouette per vocal formant
  float harmonicY = sin(radialDir.y * 3.14159 + uVocalPhase * 2.3) * uVoiceLow;
  float harmonicX = cos(radialDir.x * 3.14159 - uVocalPhase * 2.9) * uVoiceMid;
  float harmonicZ = sin(radialDir.z * 3.14159 + uVocalPhase * 3.6) * uVoiceHigh;
  float harmonicOffset = (harmonicY + harmonicX * 0.85 + harmonicZ * 0.6) * uHarmonicStrength;

  // 4. Illuminated neural anchor points inside the organic cloud when sparks fire/land
  float rawNodeGlow = aClusterIndex >= 0.0 ? readNodeActivity(aClusterIndex) : 0.0;
  float clusterFocus = pow(clamp(aDensity, 0.0, 1.0), 1.35);
  float nodeFlash = rawNodeGlow * clusterFocus * uThinking;
  vec3 sparkPop = radialDir * (nodeFlash * 0.042);

  // 5. Gentle inward concentration while thinking (gathers points closer without collapsing into a solid core)
  float thinkCompact = 1.0 - uThinking * mix(0.18, 0.27, smoothstep(0.6, 2.8, radialDist));

  // Idle breath + low-band vocal swell + anticipation contraction
  float idleBreath = sin(uTime * 0.75 - radialDist * 0.65) * uBreathingAmplitude;
  float vocalSwell = uVoiceLevel * 0.18 + uVoiceLow * 0.16;
  float breathScale = (1.0 + idleBreath + vocalSwell + inhalePull) * thinkCompact;

  float flowWeight = mix(1.18, 0.72, aDensity);
  float dynamicTurbulence =
    uTurbulence * (1.0 + uVoiceLevel * 1.1 + uVoiceMid * 0.45 + uThinking * 0.42);

  vec3 cloudPos =
    basePos * breathScale +
    radialDir * (vocalRipple + harmonicOffset) +
    flow * (dynamicTurbulence * flowWeight) +
    microDrift +
    sparkPop;

  // Per-particle cloud reservation: aGameMeta.y < -0.05 keeps a particle inside Sera's living 3D synaptic cloud
  // while other particles sculpt 3D Karaoke lyrics. Expands into a deep rimless nebula (no stacked shell!)
  // and softly quiets particles inside the camera-to-text reading corridor so lyrics stay razor clean.
  float lyricClearMask = isCloudReserved * globalGame;
  vec3 expandedCloudPos = cloudPos * mix(1.0, 1.62, lyricClearMask);

  vec3 camDir = normalize(cameraPosition + vec3(0.0001));
  float alongCam = dot(expandedCloudPos, camDir);
  vec3 perpToSight = expandedCloudPos - camDir * alongCam;
  float sightDist = length(perpToSight);
  float inFrontMask = smoothstep(-0.7, 0.85, alongCam);
  float sightCorridor = (1.0 - smoothstep(1.35, 3.35, sightDist)) * mix(0.68, 0.96, inFrontMask);
  float centerCoreQuiet = 1.0 - smoothstep(1.5, 3.2, length(expandedCloudPos));
  float quietFactor = clamp(max(sightCorridor, centerCoreQuiet * 0.85), 0.0, 0.96) * lyricClearMask;

  float cloudCenterDim = mix(1.0, 0.62, lyricClearMask) * (1.0 - quietFactor);
  float cloudSizeScale = mix(1.0, 0.84, lyricClearMask) * (1.0 - quietFactor * 0.45);

  vec3 pos = mix(expandedCloudPos, aGamePos, smoothGame);

  // Traveling synaptic light wave + river current shimmer + pure-white neural node flashes
  float idleWave = sin(dot(cloudPos, vec3(0.75, 0.55, 0.45)) * 1.6 - uTime * uPulseSpeed);
  float idleFlash = smoothstep(0.35, 1.0, idleWave);
  float riverShimmer = smoothstep(0.25, 0.98, riverWave) * uThinking * 0.28 * aDensity;
  float vocalCrest = smoothstep(-0.1, 0.95, acousticWave) * (uVoiceMid * 0.52 + uVoiceLevel * 0.28);
  float highSparkle = uVoiceHigh * 0.38 * smoothstep(0.55, 1.0, sin(phase * 2.2 + aSeed.z * 12.0));
  float twinkle = 0.85 + 0.15 * sin(uDriftTime * (1.8 + aSeed.y * 1.4) + aSeed.x * 3.0);

  // Gentle contrast dim on resting areas while thinking so illuminated nodes & thin electric rays stand out
  float restingDim = mix(1.0, 0.76, uThinking * (1.0 - clamp(rawNodeGlow, 0.0, 1.0)));

  // Crimson Ruby core ignition ONLY during speaking (uColorEnergy == 0 while thinking -> 100% pure white)
  float innerSparkMask = step(0.82, aSeed.z) * smoothstep(2.4, 0.5, radialDist);
  float coreField = coreProximity * mix(0.45, 1.0, aDensity);
  float waveTint = smoothstep(0.05, 0.95, acousticWave) * (uVoiceMid * 0.65 + uVoiceLevel * 0.35) * smoothstep(2.9, 0.7, radialDist);
  float rawHeat = coreField * 0.85 + waveTint * 0.65 + innerSparkMask * (0.55 + uVoiceLevel * 0.65);

  vDensity = clamp(aDensity + nodeFlash * 0.34, 0.15, 1.0);
  vPulse = clamp(
    ((0.76 + idleFlash * 0.5 * aDensity + riverShimmer + vocalCrest + highSparkle + uInhale * 0.22 * coreProximity) * restingDim + nodeFlash * 1.18) * twinkle,
    0.36,
    1.88
  );
  vColorHeat = clamp(rawHeat * uColorEnergy * uColorMix, 0.0, 1.0);
  vPeakEnergy = clamp((uVoiceLevel * 0.65 + vocalCrest * 0.7 + highSparkle * 0.5) * aDensity, 0.0, 1.0);
  vGameColor = aGameColor;
  vGameAlpha = aGameMeta.y;
  vGameBlend = smoothGame;

  // Dynamic 3D Party Aurora palette (blends toward the active album's real dominant colors!)
  float auroraPhase =
    dot(cloudPos, vec3(0.75, 0.95, 0.55)) +
    uTime * (1.25 + uVoiceMid * 1.4) +
    aSeed.x * 0.55;
  vec3 neonWave = 0.55 + 0.48 * cos(auroraPhase + vec3(0.0, 2.094, 4.188));
  float palMix = 0.5 + 0.5 * sin(auroraPhase * 0.85);
  vec3 albumWave = mix(uAlbumPrimary, uAlbumAccent, palMix);
  vec3 blendedParty = mix(neonWave, albumWave, clamp(uAlbumPaletteBlend, 0.0, 0.78));
  // Boost vibrant neon saturation and shift cleanly toward white during 🙌 exit hold
  blendedParty = pow(clamp(blendedParty, 0.0, 1.0), vec3(0.82)) * (1.15 + uVoiceLow * 0.45 + uVoiceHigh * 0.35);
  vPartyColor = mix(blendedParty, vec3(1.25), clamp(uPartyExit, 0.0, 1.0));
  vPartyBlend = clamp(uPartyBlend, 0.0, 1.0);

  vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
  float depth = max(0.5, -mvPosition.z);

  // Soft near-camera fade prevents close-up whiteout while preserving 3D depth separation
  float nearFade = smoothstep(0.85, 2.35, depth);
  float cameraDist = length(cameraPosition);
  float relativeDepth = (depth - (cameraDist - 2.2)) / 4.4;
  float farFade = clamp(1.12 - relativeDepth * 0.62, 0.32, 1.0);
  vDepthAlpha = mix(nearFade * farFade * cloudCenterDim, 1.0, smoothGame);

  float vocalSizeBoost =
    1.0 + uVoiceLevel * 0.22 + uVoiceHigh * 0.14 * aSeed.z + innerSparkMask * uColorEnergy * 0.18;
  float nodeSizeBoost = 1.0 + nodeFlash * 0.42;
  float cloudPointSize =
    uBaseSize * uPointSizeBoost * aScale * vocalSizeBoost * nodeSizeBoost * cloudSizeScale * uPixelRatio * (1.0 / max(1.6, depth));
  float gamePointSize =
    uBaseSize * 1.18 * uPointSizeBoost * max(0.01, aGameMeta.x) * uPixelRatio * (1.0 / max(1.8, depth));
  float pointSize = mix(cloudPointSize, gamePointSize, smoothGame);
  gl_PointSize = clamp(pointSize, smoothGame > 0.5 && aGameMeta.y <= 0.001 ? 0.0 : 1.45 * uPixelRatio, 24.0);
  gl_Position = projectionMatrix * mvPosition;
}
