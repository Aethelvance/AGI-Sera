export type ProactiveTrigger = 'approach_callout' | 'silent_stare_tease'

export type ProactiveStage = 'waiting_entry' | 'awaiting_reply' | 'engaged' | 'cooldown'

export interface ProactiveTickInput {
  readonly nowMs: number
  readonly enabled: boolean
  readonly personPresent: boolean
  readonly lookingAtCamera: boolean
  readonly assistantBusy: boolean
  readonly userSpeaking: boolean
}

const PERSON_STABLE_MS = 1250
const ABSENCE_RESET_MS = 5000
const STARE_SILENCE_MS = 4500
const MIN_POST_CALLOUT_MS = 5000
const COOLDOWN_IDLE_MS = 35_000

/**
 * Pure domain state machine governing Sera's two-stage autonomous callout:
 * 1. New person enters camera stably (while idle) -> `approach_callout`
 * 2. Person looks directly at Sera in silence after the callout finishes -> `silent_stare_tease`
 *
 * Critical invariant: ALL timers (presence, absence, stare-silence, cooldown) are strictly
 * frozen while Sera is thinking/speaking (`assistantBusy`) or while the user is speaking,
 * so Sera never interrupts or re-calls someone in the middle of a conversation.
 */
export class ProactiveCalloutEngine {
  private stage: ProactiveStage = 'waiting_entry'
  private presentSinceMs: number | null = null
  private absentSinceMs: number | null = null
  private calloutIdleSinceMs: number | null = null
  private stareAccumMs = 0
  private cooldownIdleElapsedMs = 0
  private lastTickMs: number | null = null

  getStage(): ProactiveStage {
    return this.stage
  }

  reset(): void {
    this.stage = 'waiting_entry'
    this.presentSinceMs = null
    this.absentSinceMs = null
    this.calloutIdleSinceMs = null
    this.stareAccumMs = 0
    this.cooldownIdleElapsedMs = 0
    this.lastTickMs = null
  }

  notifyUserInteracted(): void {
    this.stage = 'engaged'
    this.presentSinceMs = null
    this.absentSinceMs = null
    this.calloutIdleSinceMs = null
    this.stareAccumMs = 0
    this.cooldownIdleElapsedMs = 0
  }

  tick(input: ProactiveTickInput): ProactiveTrigger | null {
    const dtMs =
      this.lastTickMs !== null ? Math.max(0, Math.min(1000, input.nowMs - this.lastTickMs)) : 0
    this.lastTickMs = input.nowMs

    if (!input.enabled) {
      return null
    }

    if (input.userSpeaking) {
      this.notifyUserInteracted()
      return null
    }

    // Freeze and clear all proactive timers while Sera is thinking or speaking.
    // Timers ONLY start counting once Sera has completely finished talking.
    if (input.assistantBusy) {
      this.presentSinceMs = null
      this.absentSinceMs = null
      this.calloutIdleSinceMs = null
      this.stareAccumMs = 0
      return null
    }

    if (input.personPresent) {
      this.absentSinceMs = null
      if (this.presentSinceMs === null) {
        this.presentSinceMs = input.nowMs
      }
    } else {
      this.presentSinceMs = null
      if (this.absentSinceMs === null) {
        this.absentSinceMs = input.nowMs
      }
      // Re-arm for the next person only after >= 5s of absence WHILE Sera is idle
      if (input.nowMs - this.absentSinceMs >= ABSENCE_RESET_MS) {
        this.stage = 'waiting_entry'
        this.calloutIdleSinceMs = null
        this.stareAccumMs = 0
        this.cooldownIdleElapsedMs = 0
      }
      return null
    }

    if (this.stage === 'waiting_entry') {
      if (this.presentSinceMs !== null && input.nowMs - this.presentSinceMs >= PERSON_STABLE_MS) {
        this.stage = 'awaiting_reply'
        this.calloutIdleSinceMs = null
        this.stareAccumMs = 0
        return 'approach_callout'
      }
      return null
    }

    if (this.stage === 'awaiting_reply') {
      if (this.calloutIdleSinceMs === null) {
        this.calloutIdleSinceMs = input.nowMs
      }
      if (input.lookingAtCamera) {
        this.stareAccumMs += dtMs
      } else {
        this.stareAccumMs = Math.max(0, this.stareAccumMs - dtMs * 0.5)
      }

      const idleElapsed = input.nowMs - this.calloutIdleSinceMs
      if (idleElapsed >= MIN_POST_CALLOUT_MS && this.stareAccumMs >= STARE_SILENCE_MS) {
        this.stage = 'cooldown'
        this.cooldownIdleElapsedMs = 0
        this.calloutIdleSinceMs = null
        this.stareAccumMs = 0
        return 'silent_stare_tease'
      }
      return null
    }

    if (this.stage === 'cooldown') {
      this.cooldownIdleElapsedMs += dtMs
      if (this.cooldownIdleElapsedMs >= COOLDOWN_IDLE_MS) {
        this.stage = 'engaged'
        this.cooldownIdleElapsedMs = 0
      }
    }

    return null
  }
}
