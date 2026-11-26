import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { easing } from 'maath'
import * as THREE from 'three'
import { GenerateSynapticSwarmUseCase } from '../../application/GenerateSynapticSwarmUseCase'
import { DEFAULT_SWARM_CONFIG } from '../../domain/SwarmConfig'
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
    buffer.setAttribute('position', new THREE.BufferAttribute(swarmField.positions, 3))
    buffer.setAttribute('aClusterIndex', new THREE.BufferAttribute(swarmField.clusterIndices, 1))
    buffer.setAttribute('aSeed', new THREE.BufferAttribute(swarmField.seeds, 3))
    buffer.setAttribute('aScale', new THREE.BufferAttribute(swarmField.scales, 1))
    buffer.setAttribute('aDensity', new THREE.BufferAttribute(swarmField.densities, 1))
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

    const levelSmooth = signal.amplitude > d.level ? 0.055 : 0.17
    const bandSmooth = signal.midBand > d.mid ? 0.065 : 0.18
    const thinkingSmooth = isThinking ? 0.15 : 0.22
    easing.damp(d, 'level', signal.amplitude, levelSmooth, safeDelta)
    easing.damp(d, 'low', signal.lowBand, bandSmooth, safeDelta)
    easing.damp(d, 'mid', signal.midBand, bandSmooth, safeDelta)
    easing.damp(d, 'high', signal.highBand, 0.075, safeDelta)
    easing.damp(d, 'thinking', isThinking ? 1 : 0, thinkingSmooth, safeDelta)

    // Keep thinking 100% pure white (zero crimson tint) so it never looks like speaking
    const isActivelySpeaking =
      isPlayingAudio && d.silenceElapsed < SPEAKING_HANGOVER_SECONDS
    const targetColorEnergy = isActivelySpeaking
      ? Math.min(1, 0.55 + d.level * 0.65 + d.mid * 0.25)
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

    // Step the organic electric lightning engine & sync illuminated cluster flares into the cloud
    const engine = arcEngineRef.current
    const arcMesh = arcMeshRef.current
    if (engine && arcMesh) {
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

    if (arcMaterialRef.current) {
      ;(arcMaterialRef.current.uniforms.uArcColor.value as THREE.Color).set(visual.idleColor)
    }

    if (groupRef.current) {
      // Gentle energized rotation so cloud + electric arcs rotate in exact lockstep without feeling like a spinner
      const baseSpin = 0.045 + d.thinking * 0.048
      groupRef.current.rotation.y += safeDelta * (baseSpin + d.level * 0.12 + d.colorEnergy * 0.03)
      groupRef.current.rotation.x =
        Math.sin(nextTime * 0.16) * (0.06 + d.low * 0.045 + d.thinking * 0.025)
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
