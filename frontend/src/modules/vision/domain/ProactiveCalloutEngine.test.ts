import { describe, expect, it } from 'vitest'
import { ProactiveCalloutEngine } from './ProactiveCalloutEngine'

describe('ProactiveCalloutEngine', () => {
  it('calls out a newly arrived person and teases them only after Sera finishes speaking', () => {
    const engine = new ProactiveCalloutEngine()

    expect(
      engine.tick({
        nowMs: 0,
        enabled: true,
        personPresent: true,
        lookingAtCamera: false,
        assistantBusy: false,
        userSpeaking: false,
      }),
    ).toBeNull()

    expect(
      engine.tick({
        nowMs: 1400,
        enabled: true,
        personPresent: true,
        lookingAtCamera: false,
        assistantBusy: false,
        userSpeaking: false,
      }),
    ).toBe('approach_callout')

    // Sera speaks for 20 seconds while user stares — timer MUST stay frozen during speech
    for (let t = 2000; t <= 22_000; t += 1000) {
      expect(
        engine.tick({
          nowMs: t,
          enabled: true,
          personPresent: true,
          lookingAtCamera: true,
          assistantBusy: true,
          userSpeaking: false,
        }),
      ).toBeNull()
    }

    // Right after Sera stops at t=22_500, it must NOT fire immediately (needs ~5s post-speech silence)
    expect(
      engine.tick({
        nowMs: 22_500,
        enabled: true,
        personPresent: true,
        lookingAtCamera: true,
        assistantBusy: false,
        userSpeaking: false,
      }),
    ).toBeNull()

    let teaseFiredAt = -1
    for (let t = 23_000; t <= 30_000; t += 500) {
      const trigger = engine.tick({
        nowMs: t,
        enabled: true,
        personPresent: true,
        lookingAtCamera: true,
        assistantBusy: false,
        userSpeaking: false,
      })
      if (trigger === 'silent_stare_tease') {
        teaseFiredAt = t
        break
      }
    }
    expect(teaseFiredAt).toBeGreaterThanOrEqual(27_500)
    expect(engine.getStage()).toBe('cooldown')
  })

  it('never re-calls or resets to waiting_entry during an active conversation while Sera speaks', () => {
    const engine = new ProactiveCalloutEngine()
    engine.notifyUserInteracted()
    expect(engine.getStage()).toBe('engaged')

    // Even if person briefly leaves camera for 10s WHILE Sera is talking, stage stays engaged
    for (let t = 0; t <= 25_000; t += 1000) {
      expect(
        engine.tick({
          nowMs: t,
          enabled: true,
          personPresent: t > 10_000,
          lookingAtCamera: true,
          assistantBusy: true,
          userSpeaking: false,
        }),
      ).toBeNull()
    }
    expect(engine.getStage()).toBe('engaged')

    // Once Sera finishes talking, user stays present -> NEVER fires approach_callout mid-conversation
    for (let t = 26_000; t <= 35_000; t += 500) {
      expect(
        engine.tick({
          nowMs: t,
          enabled: true,
          personPresent: true,
          lookingAtCamera: true,
          assistantBusy: false,
          userSpeaking: false,
        }),
      ).toBeNull()
    }

    // Only after person actually leaves for >= 5s while Sera is idle does it re-arm
    engine.tick({
      nowMs: 36_000,
      enabled: true,
      personPresent: false,
      lookingAtCamera: false,
      assistantBusy: false,
      userSpeaking: false,
    })
    engine.tick({
      nowMs: 41_500,
      enabled: true,
      personPresent: false,
      lookingAtCamera: false,
      assistantBusy: false,
      userSpeaking: false,
    })
    expect(engine.getStage()).toBe('waiting_entry')
  })
})
