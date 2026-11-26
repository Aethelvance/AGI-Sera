import { describe, expect, it } from 'vitest'
import { FacialEmotionStabilizer } from './FacialEmotionStabilizer'

describe('FacialEmotionStabilizer', () => {
  it('calibrates personal resting brow baseline and ignores millisecond noise spikes', () => {
    const stab = new FacialEmotionStabilizer()

    // 3 seconds of resting face with slightly furrowed natural brow (common when reading screen)
    for (let i = 0; i < 24; i++) {
      const snap = stab.update(
        { browDownLeft: 0.32, browDownRight: 0.34, mouthFrownLeft: 0.14, mouthFrownRight: 0.14 },
        0.125,
      )
      expect(snap.state).toBe('neutro')
    }

    // Single brief 250ms frown spike must NOT trigger 'desanimado'
    stab.update({ mouthFrownLeft: 0.72, mouthFrownRight: 0.72, browInnerUp: 0.65 }, 0.125)
    const afterBriefSpike = stab.update(
      { mouthFrownLeft: 0.72, mouthFrownRight: 0.72, browInnerUp: 0.65 },
      0.125,
    )
    expect(afterBriefSpike.calibrated).toBe(true)
    expect(afterBriefSpike.state).toBe('neutro')
  })

  it('stabilizes a sustained genuine smile and suppresses talking-mouth false surprise', () => {
    const stab = new FacialEmotionStabilizer()

    // Calibrate neutral baseline
    for (let i = 0; i < 24; i++) {
      stab.update({ mouthSmileLeft: 0.05, mouthSmileRight: 0.05, jawOpen: 0.02 }, 0.125)
    }

    // Rapid jaw oscillation while talking with raised eyebrows must NOT trigger false 'sorprendido'
    let talkSnap = stab.update({ jawOpen: 0.38, browInnerUp: 0.55, eyeWideLeft: 0.4, eyeWideRight: 0.4 }, 0.125)
    for (let i = 0; i < 16; i++) {
      talkSnap = stab.update(
        {
          jawOpen: i % 2 === 0 ? 0.05 : 0.42,
          browInnerUp: 0.52,
          eyeWideLeft: 0.42,
          eyeWideRight: 0.42,
        },
        0.125,
      )
    }
    expect(talkSnap.state).toBe('neutro')

    // Sustained genuine smile for ~2.2 seconds -> smoothly enters 'alegre' with high confidence
    let smileSnap = talkSnap
    for (let i = 0; i < 18; i++) {
      smileSnap = stab.update(
        {
          mouthSmileLeft: 0.68,
          mouthSmileRight: 0.72,
          cheekSquintLeft: 0.45,
          cheekSquintRight: 0.48,
          jawOpen: 0.06,
        },
        0.125,
      )
    }
    expect(smileSnap.state).toBe('alegre')
    expect(smileSnap.confidence).toBeGreaterThanOrEqual(0.68)
    expect(smileSnap.sustainedSec).toBeGreaterThanOrEqual(0.8)
  })
})
