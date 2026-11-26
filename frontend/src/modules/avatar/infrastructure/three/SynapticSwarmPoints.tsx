import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { easing } from 'maath'
import * as THREE from 'three'
import { GenerateSynapticSwarmUseCase } from '../../application/GenerateSynapticSwarmUseCase'
import { DEFAULT_SWARM_CONFIG } from '../../domain/SwarmConfig'
import { InGameParticleOverlay } from '../../../game/domain/InGameParticleOverlay'
import {
  getActiveGameEngine,
  readFallbackShipTargets,
  registerSwarmSeedPositions,
} from '../../../game/infrastructure/state/gameRuntime'
import { useGameStore } from '../../../game/infrastructure/state/useGameStore'
import { readMusicAudioSample } from '../../../music/infrastructure/audio/musicAudioBridge'
import {
  getKaraokeEngine,
  getMusicPlaybackTimeMs,
  getPartyExitProgress,
  useMusicStore,
} from '../../../music/infrastructure/state/useMusicStore'
import { particleHologram } from '../../../particles/infrastructure/ParticleHologramEngine'
import {
  readDualPinchState,
  readPrimaryHandState,
  readTankControlState,
} from '../../../vision/infrastructure/state/gestureBridge'
import { useAvatarStore } from '../state/useAvatarStore'
import arcFragmentShader from './shaders/synapticArcs.frag'
import arcVertexShader from './shaders/synapticArcs.vert'
import fragmentShader from './shaders/synapticSwarm.frag'
import vertexShader from './shaders/synapticSwarm.vert'
import {
  MAX_NEURAL_NODES,
  SynapticArcEngine,
  TOTAL_ARC_VERTICES,
  buildArcIndices,
} from './synapticArcEngine'

const SPEAKING_HANGOVER_SECONDS = 0.28
const INHALE_DURATION_SECONDS = 0.22
const INHALE_REARM_SILENCE_SECONDS = 0.35

export function SynapticSwarmPoints() {
  const groupRef = useRef<THREE.Group>(null)
  const materialRef = useRef<THREE.ShaderMaterial>(null)
  const arcMeshRef = useRef<THREE.Mesh>(null)
  const arcMaterialRef = useRef<THREE.ShaderMaterial>(null)
  const arcEngineRef = useRef<SynapticArcEngine | null>(null)
  const inGameOverlayRef = useRef<InGameParticleOverlay>(new InGameParticleOverlay())

  const dynamicsRef = useRef({
    level: 0,
    low: 0,
    mid: 0,
    high: 0,
    thinking: 0,
    flowTime: 0,
    driftTime: 0,
    colorEnergy: 0,
    vocalPhase: 0,
    inhaleElapsed: INHALE_DURATION_SECONDS,
    silenceElapsed: INHALE_REARM_SILENCE_SECONDS,
  })

  const swarmField = useMemo(() => {
    const useCase = new GenerateSynapticSwarmUseCase()
    return useCase.execute(DEFAULT_SWARM_CONFIG)
  }, [])

  const pointsGeometry = useMemo(() => {
    const buffer = new THREE.BufferGeometry()
    const count = DEFAULT_SWARM_CONFIG.particleCount
    const gamePosAttr = new THREE.BufferAttribute(new Float32Array(count * 3), 3)
    const gameColAttr = new THREE.BufferAttribute(new Float32Array(count * 3), 3)
    const gameMetaAttr = new THREE.BufferAttribute(new Float32Array(count * 2), 2)
    gamePosAttr.setUsage(THREE.DynamicDrawUsage)
    gameColAttr.setUsage(THREE.DynamicDrawUsage)
    gameMetaAttr.setUsage(THREE.DynamicDrawUsage)

    buffer.setAttribute('position', new THREE.BufferAttribute(swarmField.positions, 3))
    buffer.setAttribute('aClusterIndex', new THREE.BufferAttribute(swarmField.clusterIndices, 1))
    buffer.setAttribute('aSeed', new THREE.BufferAttribute(swarmField.seeds, 3))
    buffer.setAttribute('aScale', new THREE.BufferAttribute(swarmField.scales, 1))
    buffer.setAttribute('aDensity', new THREE.BufferAttribute(swarmField.densities, 1))
    buffer.setAttribute('aGamePos', gamePosAttr)
    buffer.setAttribute('aGameColor', gameColAttr)
    buffer.setAttribute('aGameMeta', gameMetaAttr)
    buffer.computeBoundingSphere()

    return buffer
  }, [swarmField])

  const arcsGeometry = useMemo(() => {
    const buffer = new THREE.BufferGeometry()
    const posAttr = new THREE.BufferAttribute(new Float32Array(TOTAL_ARC_VERTICES * 3), 3)
    const tanAttr = new THREE.BufferAttribute(new Float32Array(TOTAL_ARC_VERTICES * 3), 3)
    const metaAttr = new THREE.BufferAttribute(new Float32Array(TOTAL_ARC_VERTICES * 4), 4)
    posAttr.setUsage(THREE.DynamicDrawUsage)
    tanAttr.setUsage(THREE.DynamicDrawUsage)
    metaAttr.setUsage(THREE.DynamicDrawUsage)

    buffer.setAttribute('position', posAttr)
    buffer.setAttribute('aTangent', tanAttr)
    buffer.setAttribute('aArcMeta', metaAttr)
    buffer.setIndex(new THREE.BufferAttribute(buildArcIndices(), 1))
    return buffer
  }, [])

  const uniforms = useMemo(() => {
    const { motion, visual } = useAvatarStore.getState()
    return {
      uTime: { value: 0 },
      uFlowTime: { value: 0 },
      uDriftTime: { value: 0 },
      uPixelRatio: { value: 1 },
      uTurbulence: { value: motion.turbulence },
      uBreathingAmplitude: { value: motion.breathingAmplitude },
      uPulseSpeed: { value: motion.pulseSpeed },
      uBaseSize: { value: motion.pointBaseSize },
      uGameBlend: { value: 0 },
      uPartyBlend: { value: 0 },
      uPartyExit: { value: 0 },
      uVoiceLevel: { value: 0 },
      uVoiceLow: { value: 0 },
      uVoiceMid: { value: 0 },
      uVoiceHigh: { value: 0 },
      uVocalPhase: { value: 0 },
      uInhale: { value: 0 },
      uThinking: { value: 0 },
      uColorEnergy: { value: 0 },
      uNodeActivity: { value: new Float32Array(MAX_NEURAL_NODES) },
      uInhaleStrength: { value: visual.inhaleStrength },
      uVocalWaveStrength: { value: visual.vocalWaveStrength },
      uHarmonicStrength: { value: visual.harmonicStrength },
      uFollowThroughLag: { value: visual.followThroughLag },
      uColorMix: { value: visual.colorMix },
      uIdleColor: { value: new THREE.Color(visual.idleColor) },
      uCoreColor: { value: new THREE.Color(visual.speakingCoreColor) },
      uAccentColor: { value: new THREE.Color(visual.speakingAccentColor) },
    }
  }, [])

  const arcUniforms = useMemo(() => {
    const { visual } = useAvatarStore.getState()
    return {
      uArcColor: { value: new THREE.Color(visual.idleColor) },
    }
  }, [])

  useEffect(() => {
    registerSwarmSeedPositions(swarmField.positions)
    arcEngineRef.current = new SynapticArcEngine(swarmField)
    return () => {
      arcEngineRef.current = null
    }
  }, [swarmField])

  useEffect(() => {
    return () => {
      pointsGeometry.dispose()
      arcsGeometry.dispose()
    }
  }, [pointsGeometry, arcsGeometry])

  useFrame((state, delta) => {
    const shader = materialRef.current
    if (!shader) return

    const safeDelta = Math.min(delta, 0.05)
    const { motion, visual, stream, mode, isRequesting, sampleVoice, setMode } =
      useAvatarStore.getState()
    const signal = sampleVoice()
    const d = dynamicsRef.current

    const isPlayingAudio = stream.status === 'playing'
    const isThinking = !isPlayingAudio && (mode === 'thinking' || isRequesting)
    const music = readMusicAudioSample(safeDelta)

    if (signal.isSpeaking) {
      if (d.silenceElapsed >= INHALE_REARM_SILENCE_SECONDS) {
        d.inhaleElapsed = 0
      }
      d.silenceElapsed = 0
      setMode('speaking')
    } else {
      d.silenceElapsed += safeDelta
      if (d.silenceElapsed >= SPEAKING_HANGOVER_SECONDS && !isPlayingAudio) {
        setMode(isRequesting ? 'thinking' : 'idle')
      }
    }

    let inhalePulse = 0
    if (d.inhaleElapsed < INHALE_DURATION_SECONDS) {
      d.inhaleElapsed = Math.min(INHALE_DURATION_SECONDS, d.inhaleElapsed + safeDelta)
      const progress = d.inhaleElapsed / INHALE_DURATION_SECONDS
      inhalePulse = Math.sin(progress * Math.PI)
    }

    // Keep thinking 100% pure white (zero crimson tint) so it never looks like speaking
    const isActivelySpeaking =
      isPlayingAudio && d.silenceElapsed < SPEAKING_HANGOVER_SECONDS

    // When Sera is NOT speaking, let background music gently breathe the swarm (Ambient)
    // or drive a full 3-band 3D particle visualizer (Modo Música + clap flash!).
    let targetAmp = signal.amplitude
    let targetLow = signal.lowBand
    let targetMid = signal.midBand
    let targetHigh = signal.highBand
    if (!isActivelySpeaking && !isThinking && (music.active || music.clapPulse > 0.01)) {
      const weight = music.musicMode ? 0.92 : 0.24
      targetAmp = Math.min(1, Math.max(targetAmp, music.rms * weight + music.clapPulse * 0.75))
      targetLow = Math.min(1, Math.max(targetLow, music.bass * weight + music.clapPulse * 0.4))
      targetMid = Math.min(1, Math.max(targetMid, music.mid * weight + music.clapPulse * 0.5))
      targetHigh = Math.min(1, Math.max(targetHigh, music.treble * weight + music.clapPulse * 0.8))
    }

    const levelSmooth = targetAmp > d.level ? 0.055 : 0.17
    const bandSmooth = targetMid > d.mid ? 0.065 : 0.18
    const thinkingSmooth = isThinking ? 0.15 : 0.22
    easing.damp(d, 'level', targetAmp, levelSmooth, safeDelta)
    easing.damp(d, 'low', targetLow, bandSmooth, safeDelta)
    easing.damp(d, 'mid', targetMid, bandSmooth, safeDelta)
    easing.damp(d, 'high', targetHigh, 0.075, safeDelta)
    easing.damp(d, 'thinking', isThinking ? 1 : 0, thinkingSmooth, safeDelta)

    const targetColorEnergy = isActivelySpeaking
      ? Math.min(1, 0.55 + d.level * 0.65 + d.mid * 0.25)
      : music.active && music.musicMode && !isThinking
        ? Math.min(0.62, music.bass * 0.58 + music.mid * 0.22)
        : 0
    const colorSmooth = targetColorEnergy > d.colorEnergy ? 0.14 : 0.36
    easing.damp(d, 'colorEnergy', targetColorEnergy, colorSmooth, safeDelta)

    // Smoothly transition into cohesive river-like flow while thinking (integrated to avoid jumps)
    d.vocalPhase += safeDelta * (0.45 + d.level * 3.8 + d.mid * 1.45)
    d.flowTime += safeDelta * motion.flowSpeed * (1.0 + d.thinking * 1.55)
    d.driftTime += safeDelta * (1.0 + d.thinking * 1.2)

    const nextTime = (shader.uniforms.uTime.value as number) + safeDelta
    shader.uniforms.uTime.value = nextTime
    shader.uniforms.uFlowTime.value = d.flowTime
    shader.uniforms.uDriftTime.value = d.driftTime
    shader.uniforms.uPixelRatio.value = Math.min(state.gl.getPixelRatio(), 2)
    shader.uniforms.uTurbulence.value = motion.turbulence
    shader.uniforms.uBreathingAmplitude.value = motion.breathingAmplitude
    shader.uniforms.uPulseSpeed.value = motion.pulseSpeed
    shader.uniforms.uBaseSize.value = motion.pointBaseSize

    shader.uniforms.uVoiceLevel.value = d.level
    shader.uniforms.uVoiceLow.value = d.low
    shader.uniforms.uVoiceMid.value = d.mid
    shader.uniforms.uVoiceHigh.value = d.high
    shader.uniforms.uVocalPhase.value = d.vocalPhase
    shader.uniforms.uInhale.value = inhalePulse
    shader.uniforms.uThinking.value = d.thinking
    shader.uniforms.uColorEnergy.value = d.colorEnergy

    shader.uniforms.uInhaleStrength.value = visual.inhaleStrength
    shader.uniforms.uVocalWaveStrength.value = visual.vocalWaveStrength
    shader.uniforms.uHarmonicStrength.value = visual.harmonicStrength
    shader.uniforms.uFollowThroughLag.value = visual.followThroughLag
    shader.uniforms.uColorMix.value = visual.colorMix

    ;(shader.uniforms.uIdleColor.value as THREE.Color).set(visual.idleColor)
    ;(shader.uniforms.uCoreColor.value as THREE.Color).set(visual.speakingCoreColor)
    ;(shader.uniforms.uAccentColor.value as THREE.Color).set(visual.speakingAccentColor)

    // Step active 14k-particle mode (Priority: Mini-Game > 3D Particle Hologram > 3D Karaoke > Synaptic Cloud)
    const activeGame = getActiveGameEngine()
    const gameActive = activeGame.isActive()
    const hologramActive = !gameActive && particleHologram.isActive()
    const karaoke = getKaraokeEngine()
    const partyActive = music.musicMode && !gameActive
    const exitProgress = partyActive ? getPartyExitProgress() : 0
    const karaokeActive =
      partyActive && !hologramActive && (karaoke.hasLyrics() || karaoke.getVisualBlend() > 0.002)

    const currentPartyBlend = shader.uniforms.uPartyBlend.value as number
    const targetPartyBlend = partyActive && !isActivelySpeaking ? 1 : 0
    const nextPartyBlend =
      currentPartyBlend + (targetPartyBlend - currentPartyBlend) * Math.min(1, safeDelta * 4.5)
    shader.uniforms.uPartyBlend.value = Math.abs(nextPartyBlend) < 0.001 ? 0 : nextPartyBlend
    shader.uniforms.uPartyExit.value = exitProgress

    if (gameActive) {
      const gamePosAttr = pointsGeometry.getAttribute('aGamePos') as THREE.BufferAttribute
      const gameColAttr = pointsGeometry.getAttribute('aGameColor') as THREE.BufferAttribute
      const gameMetaAttr = pointsGeometry.getAttribute('aGameMeta') as THREE.BufferAttribute
      const posArr = gamePosAttr.array as Float32Array
      const colArr = gameColAttr.array as Float32Array
      const metaArr = gameMetaAttr.array as Float32Array
      activeGame.step(
        safeDelta,
        {
          dualPinch: readDualPinchState(),
          primaryHand: readPrimaryHandState(),
          tankControl: readTankControlState(),
          fallback: readFallbackShipTargets(),
        },
        posArr,
        colArr,
        metaArr,
      )
      useGameStore.getState().syncHudFromEngine()
      const liveHud = useGameStore.getState().hud
      if (liveHud.phase === 'playing') {
        inGameOverlayRef.current.apply(safeDelta, liveHud.score, liveHud.lives, posArr, colArr, metaArr)
      } else {
        inGameOverlayRef.current.reset()
      }
      gamePosAttr.needsUpdate = true
      gameColAttr.needsUpdate = true
      gameMetaAttr.needsUpdate = true
    } else {
      inGameOverlayRef.current.reset()
      if (hologramActive) {
        const gamePosAttr = pointsGeometry.getAttribute('aGamePos') as THREE.BufferAttribute
        const gameColAttr = pointsGeometry.getAttribute('aGameColor') as THREE.BufferAttribute
        const gameMetaAttr = pointsGeometry.getAttribute('aGameMeta') as THREE.BufferAttribute
        particleHologram.step(
          safeDelta,
          isActivelySpeaking || isThinking,
          music.bass,
          gamePosAttr.array as Float32Array,
          gameColAttr.array as Float32Array,
          gameMetaAttr.array as Float32Array,
        )
        if (particleHologram.getVisualBlend() > 0.002) {
          gamePosAttr.needsUpdate = true
          gameColAttr.needsUpdate = true
          gameMetaAttr.needsUpdate = true
        }
      } else if (karaokeActive) {
        const gamePosAttr = pointsGeometry.getAttribute('aGamePos') as THREE.BufferAttribute
        const gameColAttr = pointsGeometry.getAttribute('aGameColor') as THREE.BufferAttribute
        const gameMetaAttr = pointsGeometry.getAttribute('aGameMeta') as THREE.BufferAttribute
        karaoke.step(
          safeDelta,
          getMusicPlaybackTimeMs(),
          music.bass,
          music.mid,
          music.treble,
          exitProgress,
          gamePosAttr.array as Float32Array,
          gameColAttr.array as Float32Array,
          gameMetaAttr.array as Float32Array,
        )
        if (karaoke.getVisualBlend() > 0.002) {
          gamePosAttr.needsUpdate = true
          gameColAttr.needsUpdate = true
          gameMetaAttr.needsUpdate = true
        }
        useMusicStore.getState().syncKaraokePreview(karaoke.getPreview())
      }
    }

    const targetGameBlend = gameActive
      ? activeGame.getVisualBlend()
      : hologramActive
        ? particleHologram.getVisualBlend()
        : karaokeActive
          ? karaoke.getVisualBlend()
          : 0
    const currentGameBlend = shader.uniforms.uGameBlend.value as number
    const nextGameBlend =
      currentGameBlend + (targetGameBlend - currentGameBlend) * Math.min(1, safeDelta * 9.0)
    shader.uniforms.uGameBlend.value = Math.abs(nextGameBlend) < 0.001 ? 0 : nextGameBlend

    // Step the organic electric lightning engine & sync illuminated cluster flares into the cloud
    const engine = arcEngineRef.current
    const arcMesh = arcMeshRef.current
    if (engine && arcMesh) {
      if (nextGameBlend > 0.08) {
        arcMesh.visible = false
      } else {
        const arcGeo = arcMesh.geometry
        const posAttr = arcGeo.getAttribute('position') as THREE.BufferAttribute
        const tanAttr = arcGeo.getAttribute('aTangent') as THREE.BufferAttribute
        const metaAttr = arcGeo.getAttribute('aArcMeta') as THREE.BufferAttribute

        const hasArcs = engine.step(
          safeDelta,
          nextTime,
          motion.breathingAmplitude,
          isThinking,
          d.thinking,
          posAttr.array as Float32Array,
          tanAttr.array as Float32Array,
          metaAttr.array as Float32Array,
        )

        arcMesh.visible = hasArcs
        if (hasArcs) {
          posAttr.needsUpdate = true
          tanAttr.needsUpdate = true
          metaAttr.needsUpdate = true
        }

        ;(shader.uniforms.uNodeActivity.value as Float32Array).set(engine.nodeActivity)
      }
    }

    if (arcMaterialRef.current) {
      ;(arcMaterialRef.current.uniforms.uArcColor.value as THREE.Color).set(visual.idleColor)
    }

    if (groupRef.current) {
      if (nextGameBlend > 0.02) {
        // Lock arena & 3D particle score squarely facing the player camera
        const levelRate = 1 - Math.exp(-8.5 * safeDelta)
        groupRef.current.rotation.y += (0 - groupRef.current.rotation.y) * levelRate
        groupRef.current.rotation.x += (0 - groupRef.current.rotation.x) * levelRate
      } else {
        // Gentle energized rotation so cloud + electric arcs rotate in exact lockstep without feeling like a spinner
        const baseSpin = 0.045 + d.thinking * 0.048
        groupRef.current.rotation.y += safeDelta * (baseSpin + d.level * 0.12 + d.colorEnergy * 0.03)
        groupRef.current.rotation.x =
          Math.sin(nextTime * 0.16) * (0.06 + d.low * 0.045 + d.thinking * 0.025)
      }
    }
  })

  return (
    <group ref={groupRef}>
      <points geometry={pointsGeometry} frustumCulled={false}>
        <shaderMaterial
          ref={materialRef}
          vertexShader={vertexShader}
          fragmentShader={fragmentShader}
          uniforms={uniforms}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          toneMapped={false}
        />
      </points>
      <mesh ref={arcMeshRef} geometry={arcsGeometry} visible={false} frustumCulled={false}>
        <shaderMaterial
          ref={arcMaterialRef}
          vertexShader={arcVertexShader}
          fragmentShader={arcFragmentShader}
          uniforms={arcUniforms}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          side={THREE.DoubleSide}
          toneMapped={false}
        />
      </mesh>
    </group>
  )
}
