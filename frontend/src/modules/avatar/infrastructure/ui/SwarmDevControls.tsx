import { useEffect, useState } from 'react'
import { Leva, useControls } from 'leva'
import { DEFAULT_SWARM_VISUAL } from '../../domain/SwarmState'
import { useAvatarStore } from '../state/useAvatarStore'

export function SwarmDevControls() {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        return
      }
      if (event.key === 'd' || event.key === 'D') {
        setVisible((prev) => !prev)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useControls('Núcleo & Color', {
    speakingCoreColor: {
      label: 'Carmesí núcleo',
      value: DEFAULT_SWARM_VISUAL.speakingCoreColor,
      onChange: (value: string) =>
        useAvatarStore.getState().setVisual({ speakingCoreColor: value }),
    },
    speakingAccentColor: {
      label: 'Pico incandescente',
      value: DEFAULT_SWARM_VISUAL.speakingAccentColor,
      onChange: (value: string) =>
        useAvatarStore.getState().setVisual({ speakingAccentColor: value }),
    },
    colorMix: {
      label: 'Mezcla color',
      value: DEFAULT_SWARM_VISUAL.colorMix,
      min: 0,
      max: 1.2,
      step: 0.05,
      onChange: (value: number) =>
        useAvatarStore.getState().setVisual({ colorMix: value }),
    },
    bloomIntensity: {
      label: 'Bloom',
      value: DEFAULT_SWARM_VISUAL.bloomIntensity,
      min: 0.1,
      max: 1.0,
      step: 0.02,
      onChange: (value: number) =>
        useAvatarStore.getState().setVisual({ bloomIntensity: value }),
    },
  })

  useControls('Coreografía Vocal', {
    inhaleStrength: {
      label: 'Contracción (inhale)',
      value: DEFAULT_SWARM_VISUAL.inhaleStrength,
      min: 0,
      max: 0.28,
      step: 0.01,
      onChange: (value: number) =>
        useAvatarStore.getState().setVisual({ inhaleStrength: value }),
    },
    vocalWaveStrength: {
      label: 'Onda acústica',
      value: DEFAULT_SWARM_VISUAL.vocalWaveStrength,
      min: 0.05,
      max: 0.65,
      step: 0.01,
      onChange: (value: number) =>
        useAvatarStore.getState().setVisual({ vocalWaveStrength: value }),
    },
    harmonicStrength: {
      label: 'Armónicos 3D',
      value: DEFAULT_SWARM_VISUAL.harmonicStrength,
      min: 0,
      max: 0.35,
      step: 0.01,
      onChange: (value: number) =>
        useAvatarStore.getState().setVisual({ harmonicStrength: value }),
    },
    followThroughLag: {
      label: 'Retardo capas',
      value: DEFAULT_SWARM_VISUAL.followThroughLag,
      min: 0,
      max: 1.4,
      step: 0.04,
      onChange: (value: number) =>
        useAvatarStore.getState().setVisual({ followThroughLag: value }),
    },
    sequenceGapMs: {
      label: 'Pausa 2 clips (ms)',
      value: DEFAULT_SWARM_VISUAL.sequenceGapMs,
      min: 0,
      max: 1000,
      step: 20,
      onChange: (value: number) =>
        useAvatarStore.getState().setVisual({ sequenceGapMs: value }),
    },
  })

  return (
    <Leva
      hidden={!visible}
      collapsed={false}
      titleBar={{ title: 'AGI-Sera · Calibración (D)' }}
      theme={{
        colors: {
          elevation1: '#07080d',
          elevation2: '#0d0f17',
          elevation3: '#151824',
          accent1: '#ff1f4b',
          accent2: '#ff1f4b',
          accent3: '#ff4d70',
          highlight1: '#8a94a6',
          highlight2: '#c5cddb',
          highlight3: '#f4f6fa',
        },
      }}
    />
  )
}
