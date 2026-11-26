import { describe, expect, it } from 'vitest'
import { DoubleClapStateMachine } from './DoubleClapDetector'

describe('DoubleClapStateMachine', () => {
  it('triggers double_clap for two clean high-mid claps within window', () => {
    const sm = new DoubleClapStateMachine()
    // Warm up quiet floor
    for (let t = 0; t < 200; t += 20) {
      expect(sm.step(t, 0.03, 0.03, 0.1)).toBe('none')
    }

    // First clap at 300ms
    expect(sm.step(300, 0.42, 0.08, 0.15)).toBe('first_clap')
    // Echo 60ms later is ignored
    expect(sm.step(360, 0.35, 0.08, 0.15)).toBe('none')
    // Quiet gap
    expect(sm.step(440, 0.04, 0.03, 0.15)).toBe('none')
    expect(sm.step(520, 0.04, 0.03, 0.15)).toBe('none')

    // Second clap at 580ms (280ms after first)
    expect(sm.step(580, 0.46, 0.09, 0.15)).toBe('none')

    // Quiet hold passes at 760ms -> fires double_clap
    expect(sm.step(660, 0.04, 0.03, 0.15)).toBe('none')
    expect(sm.step(760, 0.04, 0.03, 0.15)).toBe('double_clap')
  })

  it('rejects heavy bass thumps and periodic 3+ drum beats', () => {
    const sm = new DoubleClapStateMachine()
    for (let t = 0; t < 200; t += 20) {
      sm.step(t, 0.03, 0.03, 0.2)
    }

    // Low-frequency bass thump (low > high) must be ignored
    expect(sm.step(300, 0.32, 0.55, 0.2)).toBe('none')

    // Periodic snare burst (3 hits every 160ms) must be rejected as music rhythm
    expect(sm.step(600, 0.45, 0.09, 0.2)).toBe('first_clap')
    sm.step(680, 0.03, 0.03, 0.2)
    expect(sm.step(780, 0.45, 0.09, 0.2)).toBe('none') // 2nd hit arms hold until 950ms
    sm.step(840, 0.03, 0.03, 0.2)
    expect(sm.step(930, 0.45, 0.09, 0.2)).toBe('none') // 3rd hit within hold cancels trigger!
    expect(sm.step(1020, 0.03, 0.03, 0.2)).toBe('none')
    expect(sm.step(1150, 0.03, 0.03, 0.2)).toBe('none')
  })
})
