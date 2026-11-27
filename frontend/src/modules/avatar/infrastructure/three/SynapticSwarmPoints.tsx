import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { easing } from 'maath'
import * as THREE from 'three'
import { GenerateSynapticSwarmUseCase } from '../../application/GenerateSynapticSwarmUseCase'
import type { GraphicsQualitySpec } from '../../domain/GraphicsQualityProfile'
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
  getAlbumArtEngine,
  getKaraokeEngine,
  getMusicPlaybackTimeMs,
  getPartyExitProgress,
  useMusicStore,
} from '../../../music/infrastructure/state/useMusicStore'
import { bootCinematic } from '../../../particles/infrastructure/BootCinematicEngine'
import { particleHologram } from '../../../particles/infrastructure/ParticleHologramEngine'
import {
  readDualPinchState,
  readPrimaryHandState,
  readTankControlState,
} from '../../../vision/infrastructure/state/gestureBridge'
import { useAvatarStore } from '../state/useAvatarStore'
import ambientFragmentShader from './shaders/ambientNebula.frag'
import ambientVertexShader from './shaders/ambientNebula.vert'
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
const MAX_AMBIENT_GPU_PARTICLES = 12_000

interface SynapticSwarmPointsProps {
  quality: GraphicsQualitySpec
}

export function SynapticSwarmPoints({ quality }: SynapticSwarmPointsProps) {
  const groupRef = useRef<THREE.Group>(null)
  const materialRef = useRef<THREE.ShaderMaterial>(null)
  const ambientMaterialRef = useRef<THREE.ShaderMaterial>(null)
  const arcMeshRef = useRef<THREE.Mesh>(null)
  const arcMaterialRef = useRef<THREE.ShaderMaterial>(null)
  const arcEngineRef = useRef<SynapticArcEngine | null>(null)
  const inGameOverlayRef = useRef<InGameParticleOverlay>(new InGameParticleOverlay())
  const prevParticleStageRef = useRef<'cloud' | 'boot' | 'game' | 'hologram' | 'karaoke' | 'album_art'>('cloud')
  const lastGameActiveAtRef = useRef<number>(-10)
  const gameSnapshotRef = useRef<{ pos: Float32Array; meta: Float32Array } | null>(null)
  const scratchRef = useRef({
    invGroupQ: new THREE.Quaternion(),
    relCamQ: new THREE.Quaternion(),
    right: new THREE.Vector3(),
    up: new THREE.Vector3(),
    forward: new THREE.Vector3(),
    camBasis: {
      rx: 1,
      ry: 0,
      rz: 0,
      ux: 0,
      uy: 1,
      uz: 0,
      fx: 0,
      fy: 0,
      fz: 1,
    },
  })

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

  // Extra 100% pure-GPU synaptic nebula layer (+6k on high, +12k on ultra -> up to 26,000 total particles, 0% CPU loop!)
  const hasAmbientGpuLayer = quality.ambientGpuParticles > 0
  const ambientGeometry = useMemo(() => {
    if (!hasAmbientGpuLayer) return null
    const useCase = new GenerateSynapticSwarmUseCase()
    const extraField = useCase.execute({
      particleCount: MAX_AMBIENT_GPU_PARTICLES,
      radius: 2.55,
      clusterCount: 16,
      seed: 1337,
    })
    const buffer = new THREE.BufferGeometry()
    buffer.setAttribute('position', new THREE.BufferAttribute(extraField.positions, 3))
    buffer.setAttribute('aSeed', new THREE.BufferAttribute(extraField.seeds, 3))
    buffer.setAttribute('aScale', new THREE.BufferAttribute(extraField.scales, 1))
    buffer.setAttribute('aDensity', new THREE.BufferAttribute(extraField.densities, 1))
    buffer.setDrawRange(0, MAX_AMBIENT_GPU_PARTICLES)
    buffer.computeBoundingSphere()
    return buffer
  }, [hasAmbientGpuLayer])

  useEffect(() => {
    if (ambientGeometry) {
      ambientGeometry.setDrawRange(
        0,
        Math.max(0, Math.min(MAX_AMBIENT_GPU_PARTICLES, quality.ambientGpuParticles)),
      )
    }
  }, [ambientGeometry, quality.ambientGpuParticles])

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
      uParticleDensity: { value: 1.0 },
      uPointSizeBoost: { value: 1.0 },
      uHaloBoost: { value: 1.0 },
      uGameBlend: { value: 0 },
      uPartyBlend: { value: 0 },
      uPartyExit: { value: 0 },
      uAlbumPrimary: { value: new THREE.Color('#52dcff') },
      uAlbumAccent: { value: new THREE.Color('#f257c7') },
      uAlbumPaletteBlend: { value: 0 },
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

  const ambientUniforms = useMemo(() => {
    const { motion, visual } = useAvatarStore.getState()
    return {
      uTime: { value: 0 },
      uFlowTime: { value: 0 },
      uPixelRatio: { value: 1 },
      uBaseSize: { value: motion.pointBaseSize },
      uHaloBoost: { value: 1.0 },
      uVoiceLevel: { value: 0 },
      uColorEnergy: { value: 0 },
      uThinking: { value: 0 },
      uGameBlend: { value: 0 },
      uPartyBlend: { value: 0 },
      uAlbumPrimary: { value: new THREE.Color('#52dcff') },
      uAlbumAccent: { value: new THREE.Color('#f257c7') },
      uAlbumPaletteBlend: { value: 0 },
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

  useEffect(() => {
    return () => {
      ambientGeometry?.dispose()
    }
  }, [ambientGeometry])

  useFrame((state, delta) => {
    const shader = materialRef.current
    if (!shader) return

    const safeDelta = Math.min(delta, 0.05)
    const {
      motion,
      visual,
      stream,
      mode,
      isRequesting,
      voiceImitationPhase,
      sampleVoice,
      setMode,
    } = useAvatarStore.getState()
    const signal = sampleVoice()
    const d = dynamicsRef.current

    const isPlayingAudio = stream.status === 'playing'
    const isCloningVoice = voiceImitationPhase === 'cloning'
    const isThinking = !isPlayingAudio && (mode === 'thinking' || isRequesting || isCloningVoice)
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
        setMode(isRequesting || isCloningVoice ? 'thinking' : 'idle')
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
    const effectivePixelRatio = Math.min(state.gl.getPixelRatio(), quality.maxDpr)
    shader.uniforms.uPixelRatio.value = effectivePixelRatio
    shader.uniforms.uTurbulence.value = motion.turbulence
    shader.uniforms.uBreathingAmplitude.value = motion.breathingAmplitude
    shader.uniforms.uPulseSpeed.value = motion.pulseSpeed
    shader.uniforms.uBaseSize.value = motion.pointBaseSize
    shader.uniforms.uParticleDensity.value = quality.coreDensity
    shader.uniforms.uPointSizeBoost.value = quality.pointSizeBoost
    shader.uniforms.uHaloBoost.value = quality.shaderHaloBoost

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

    // Step active 14k-particle mode (Priority: Boot Cinematic > Mini-Game > 3D Hologram > 3D Album Art > 3D Karaoke > Synaptic Cloud)
    const bootActive = bootCinematic.isActive()
    const activeGame = getActiveGameEngine()
    const gameActive = !bootActive && activeGame.isActive()
    let hologramActive = !bootActive && !gameActive && particleHologram.isActive()
    const karaoke = getKaraokeEngine()
    const albumArt = getAlbumArtEngine()
    const partyActive = !bootActive && music.musicMode && !gameActive
    const exitProgress = partyActive ? getPartyExitProgress() : 0
    const musicTimeMs = partyActive ? getMusicPlaybackTimeMs() : 0

    // Smoothly harmonize Party Aurora background nebula with the active album's real dominant colors
    const targetAlbumPalBlend = partyActive && albumArt.hasArtwork() ? 0.72 : 0
    const curAlbumPalBlend = shader.uniforms.uAlbumPaletteBlend.value as number
    shader.uniforms.uAlbumPaletteBlend.value =
      curAlbumPalBlend + (targetAlbumPalBlend - curAlbumPalBlend) * Math.min(1, safeDelta * 2.5)
    if (albumArt.hasArtwork()) {
      const pal = albumArt.getPalette()
      const pCol = shader.uniforms.uAlbumPrimary.value as THREE.Color
      const aCol = shader.uniforms.uAlbumAccent.value as THREE.Color
      const colorStep = Math.min(1, safeDelta * 3.0)
      pCol.r += (pal.primary[0] - pCol.r) * colorStep
      pCol.g += (pal.primary[1] - pCol.g) * colorStep
      pCol.b += (pal.primary[2] - pCol.b) * colorStep
      aCol.r += (pal.accent[0] - aCol.r) * colorStep
      aCol.g += (pal.accent[1] - aCol.g) * colorStep
      aCol.b += (pal.accent[2] - aCol.b) * colorStep
    }

    const albumArtWanted = partyActive && albumArt.hasArtwork() && karaoke.shouldShowAlbumArtAt(musicTimeMs)
    const karaokeHasStageGlyph = partyActive && !albumArtWanted && karaoke.hasVisibleGlyphAt(musicTimeMs)
    const karaokeReadyBehind =
      partyActive && !albumArtWanted && (karaoke.hasLyrics() || karaoke.getVisualBlend() > 0.002)
    let albumArtActive = !hologramActive && albumArtWanted
    let karaokeActive = !hologramActive && !albumArtActive && karaokeReadyBehind
    let directHandoffBlendLock = false

    const currentPartyBlend = shader.uniforms.uPartyBlend.value as number
    const targetPartyBlend = partyActive && !isActivelySpeaking ? 1 : 0
    const nextPartyBlend =
      currentPartyBlend + (targetPartyBlend - currentPartyBlend) * Math.min(1, safeDelta * 4.5)
    shader.uniforms.uPartyBlend.value = Math.abs(nextPartyBlend) < 0.001 ? 0 : nextPartyBlend
    shader.uniforms.uPartyExit.value = exitProgress

    const prevStage = prevParticleStageRef.current
    const currentGameBlend = shader.uniforms.uGameBlend.value as number

    if (bootActive) {
      const gamePosAttr = pointsGeometry.getAttribute('aGamePos') as THREE.BufferAttribute
      const gameColAttr = pointsGeometry.getAttribute('aGameColor') as THREE.BufferAttribute
      const gameMetaAttr = pointsGeometry.getAttribute('aGameMeta') as THREE.BufferAttribute
      const posArr = gamePosAttr.array as Float32Array
      const colArr = gameColAttr.array as Float32Array
      const metaArr = gameMetaAttr.array as Float32Array

      const sc = scratchRef.current
      if (groupRef.current) {
        sc.invGroupQ.copy(groupRef.current.quaternion).invert()
        sc.relCamQ.copy(sc.invGroupQ).multiply(state.camera.quaternion)
      } else {
        sc.relCamQ.copy(state.camera.quaternion)
      }
      sc.right.set(1, 0, 0).applyQuaternion(sc.relCamQ).normalize()
      sc.up.set(0, 1, 0).applyQuaternion(sc.relCamQ).normalize()
      sc.forward.set(0, 0, 1).applyQuaternion(sc.relCamQ).normalize()
      const camBasis = sc.camBasis
      camBasis.rx = sc.right.x
      camBasis.ry = sc.right.y
      camBasis.rz = sc.right.z
      camBasis.ux = sc.up.x
      camBasis.uy = sc.up.y
      camBasis.uz = sc.up.z
      camBasis.fx = sc.forward.x
      camBasis.fy = sc.forward.y
      camBasis.fz = sc.forward.z

      bootCinematic.step(safeDelta, posArr, colArr, metaArr, camBasis)
      if (bootCinematic.getVisualBlend() > 0.002) {
        gamePosAttr.needsUpdate = true
        gameColAttr.needsUpdate = true
        gameMetaAttr.needsUpdate = true
      }
      prevParticleStageRef.current = 'boot'
    } else if (gameActive) {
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
      // Keep a fresh snapshot while game visuals are opaque so Game -> Leaderboard morphs directly!
      if (activeGame.getVisualBlend() > 0.55) {
        if (!gameSnapshotRef.current) {
          gameSnapshotRef.current = {
            pos: new Float32Array(posArr.length),
            meta: new Float32Array(metaArr.length),
          }
        }
        gameSnapshotRef.current.pos.set(posArr)
        gameSnapshotRef.current.meta.set(metaArr)
        lastGameActiveAtRef.current = nextTime
      }
      gamePosAttr.needsUpdate = true
      gameColAttr.needsUpdate = true
      gameMetaAttr.needsUpdate = true
      prevParticleStageRef.current = 'game'
    } else {
      inGameOverlayRef.current.reset()
      if (hologramActive || albumArtActive || karaokeActive) {
        const gamePosAttr = pointsGeometry.getAttribute('aGamePos') as THREE.BufferAttribute
        const gameColAttr = pointsGeometry.getAttribute('aGameColor') as THREE.BufferAttribute
        const gameMetaAttr = pointsGeometry.getAttribute('aGameMeta') as THREE.BufferAttribute
        const posArr = gamePosAttr.array as Float32Array
        const colArr = gameColAttr.array as Float32Array
        const metaArr = gameMetaAttr.array as Float32Array

        // Compute current camera right/up/forward basis in groupRef's local 3D coordinate space
        const sc = scratchRef.current
        if (groupRef.current) {
          sc.invGroupQ.copy(groupRef.current.quaternion).invert()
          sc.relCamQ.copy(sc.invGroupQ).multiply(state.camera.quaternion)
        } else {
          sc.relCamQ.copy(state.camera.quaternion)
        }
        sc.right.set(1, 0, 0).applyQuaternion(sc.relCamQ).normalize()
        sc.up.set(0, 1, 0).applyQuaternion(sc.relCamQ).normalize()
        sc.forward.set(0, 0, 1).applyQuaternion(sc.relCamQ).normalize()
        const camBasis = sc.camBasis
        camBasis.rx = sc.right.x
        camBasis.ry = sc.right.y
        camBasis.rz = sc.right.z
        camBasis.ux = sc.up.x
        camBasis.uy = sc.up.y
        camBasis.uz = sc.up.z
        camBasis.fx = sc.forward.x
        camBasis.fy = sc.forward.y
        camBasis.fz = sc.forward.z

        // Direct incoming morph into Hologram from Karaoke, Album Art, or Game (Leaderboard)!
        if (hologramActive && prevStage !== 'hologram') {
          if ((prevStage === 'karaoke' || prevStage === 'album_art') && currentGameBlend > 0.2) {
            particleHologram.adoptExternalPositions(posArr, metaArr, camBasis, Math.max(0.96, currentGameBlend))
            directHandoffBlendLock = true
          } else if (
            gameSnapshotRef.current &&
            (prevStage === 'game' || nextTime - lastGameActiveAtRef.current <= 2.2)
          ) {
            particleHologram.adoptExternalPositions(
              gameSnapshotRef.current.pos,
              gameSnapshotRef.current.meta,
              camBasis,
              0.96,
            )
            gameSnapshotRef.current = null
            directHandoffBlendLock = true
          }
        }

        // Direct incoming morph between Karaoke <-> 3D Album Art (zero cloud bounce on intro & instrumental solos!)
        if (albumArtActive && prevStage === 'karaoke' && currentGameBlend > 0.2) {
          albumArt.adoptExternalPositions(posArr, metaArr, camBasis, Math.max(0.96, currentGameBlend))
          directHandoffBlendLock = true
        } else if (karaokeActive && prevStage === 'album_art' && currentGameBlend > 0.2) {
          karaoke.adoptExternalPositions(posArr, metaArr, camBasis, Math.max(0.96, currentGameBlend))
          directHandoffBlendLock = true
        }

        if (hologramActive) {
          if (karaokeReadyBehind || albumArtWanted) {
            karaoke.syncBackgroundClock(musicTimeMs)
            useMusicStore.getState().syncKaraokePreview(karaoke.getPreview())
          }

          const hasUnderlyingPartyStage = karaokeHasStageGlyph || albumArtWanted
          const handedOffToUnderlying = particleHologram.step(
            safeDelta,
            isActivelySpeaking || isThinking,
            music.bass,
            posArr,
            colArr,
            metaArr,
            camBasis,
            hasUnderlyingPartyStage,
          )

          if (handedOffToUnderlying && hasUnderlyingPartyStage) {
            // Zero-cloud-bounce handoff: Volume / Skip ▶▶ / Download Ring melts straight into Album Art or Karaoke!
            hologramActive = false
            if (albumArtWanted) {
              albumArtActive = true
              albumArt.adoptExternalPositions(posArr, metaArr, camBasis, Math.max(0.96, currentGameBlend))
            } else {
              karaokeActive = true
              karaoke.adoptExternalPositions(posArr, metaArr, camBasis, Math.max(0.96, currentGameBlend))
            }
            directHandoffBlendLock = true
          } else if (particleHologram.getVisualBlend() > 0.002) {
            gamePosAttr.needsUpdate = true
            gameColAttr.needsUpdate = true
            gameMetaAttr.needsUpdate = true
          }
        }

        if (albumArtActive) {
          karaoke.syncBackgroundClock(musicTimeMs)
          useMusicStore.getState().syncKaraokePreview(karaoke.getPreview())
          albumArt.step(
            safeDelta,
            true,
            music.bass,
            music.mid,
            music.treble,
            exitProgress,
            posArr,
            colArr,
            metaArr,
            camBasis,
          )
          if (albumArt.getVisualBlend() > 0.002) {
            gamePosAttr.needsUpdate = true
            gameColAttr.needsUpdate = true
            gameMetaAttr.needsUpdate = true
          }
        }

        if (karaokeActive) {
          karaoke.step(
            safeDelta,
            musicTimeMs,
            music.bass,
            music.mid,
            music.treble,
            exitProgress,
            posArr,
            colArr,
            metaArr,
            camBasis,
          )
          if (karaoke.getVisualBlend() > 0.002) {
            gamePosAttr.needsUpdate = true
            gameColAttr.needsUpdate = true
            gameMetaAttr.needsUpdate = true
          }
          useMusicStore.getState().syncKaraokePreview(karaoke.getPreview())
        }
      } else if (albumArt.getVisualBlend() > 0) {
        albumArt.resetBlend()
      }

      prevParticleStageRef.current = hologramActive
        ? 'hologram'
        : albumArtActive
          ? 'album_art'
          : karaokeActive
            ? 'karaoke'
            : 'cloud'
    }

    const targetGameBlend = bootActive
      ? bootCinematic.getVisualBlend()
      : gameActive
        ? activeGame.getVisualBlend()
        : hologramActive
          ? particleHologram.getVisualBlend()
          : albumArtActive
            ? albumArt.getVisualBlend()
            : karaokeActive
              ? karaoke.getVisualBlend()
              : 0
    const nextGameBlend = bootActive
      ? targetGameBlend
      : directHandoffBlendLock
        ? Math.max(currentGameBlend, targetGameBlend)
        : currentGameBlend + (targetGameBlend - currentGameBlend) * Math.min(1, safeDelta * 9.0)
    shader.uniforms.uGameBlend.value = Math.abs(nextGameBlend) < 0.001 ? 0 : nextGameBlend

    // Sync lightweight 100% pure-GPU ambient synaptic nebula uniforms (zero JS particle loop!)
    const amb = ambientMaterialRef.current
    if (amb) {
      amb.uniforms.uTime.value = nextTime
      amb.uniforms.uFlowTime.value = d.flowTime
      amb.uniforms.uPixelRatio.value = effectivePixelRatio
      amb.uniforms.uBaseSize.value = motion.pointBaseSize
      amb.uniforms.uHaloBoost.value = quality.shaderHaloBoost
      amb.uniforms.uVoiceLevel.value = d.level
      amb.uniforms.uColorEnergy.value = d.colorEnergy
      amb.uniforms.uThinking.value = d.thinking
      amb.uniforms.uGameBlend.value = shader.uniforms.uGameBlend.value
      amb.uniforms.uPartyBlend.value = shader.uniforms.uPartyBlend.value
      amb.uniforms.uAlbumPaletteBlend.value = shader.uniforms.uAlbumPaletteBlend.value
      ;(amb.uniforms.uAlbumPrimary.value as THREE.Color).copy(
        shader.uniforms.uAlbumPrimary.value as THREE.Color,
      )
      ;(amb.uniforms.uAlbumAccent.value as THREE.Color).copy(
        shader.uniforms.uAlbumAccent.value as THREE.Color,
      )
      ;(amb.uniforms.uIdleColor.value as THREE.Color).set(visual.idleColor)
      ;(amb.uniforms.uCoreColor.value as THREE.Color).set(visual.speakingCoreColor)
      ;(amb.uniforms.uAccentColor.value as THREE.Color).set(visual.speakingAccentColor)
    }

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
      if (bootActive || gameActive || hologramActive) {
        // Lock arcade games & 3D particle holograms squarely facing the camera
        const levelRate = 1 - Math.exp(-8.5 * safeDelta)
        groupRef.current.rotation.y += (0 - groupRef.current.rotation.y) * levelRate
        groupRef.current.rotation.x += (0 - groupRef.current.rotation.x) * levelRate
      } else if (karaokeActive && nextGameBlend > 0.02) {
        // Keep the 3D stage physically rock-solid while the camera orbits freely in 360° around anchored verses
        const settleRate = 1 - Math.exp(-3.5 * safeDelta)
        groupRef.current.rotation.y += (0 - groupRef.current.rotation.y) * settleRate
        groupRef.current.rotation.x += (0 - groupRef.current.rotation.x) * settleRate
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
      {ambientGeometry && quality.ambientGpuParticles > 0 && (
        <points geometry={ambientGeometry} frustumCulled={false}>
          <shaderMaterial
            ref={ambientMaterialRef}
            vertexShader={ambientVertexShader}
            fragmentShader={ambientFragmentShader}
            uniforms={ambientUniforms}
            transparent
            depthWrite={false}
            blending={THREE.AdditiveBlending}
            toneMapped={false}
          />
        </points>
      )}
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
