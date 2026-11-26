import { DEFAULT_SWARM_CONFIG } from '../../avatar/domain/SwarmConfig'

const PARTICLE_COUNT = DEFAULT_SWARM_CONFIG.particleCount
const SCORE_START_IDX = PARTICLE_COUNT - 2500 // 1,100 particles for floating top score
const HEART_START_IDX = PARTICLE_COUNT - 1400 // 1,400 particles for broken heart & remaining lives

// Crisp 5x7 pixel font for digits 0-9 (zero DOM/Canvas dependency — pure domain math)
const DIGIT_FONT: Record<string, readonly string[]> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
}

/**
 * Pure-particle in-game feedback overlay borrowed strictly from tail starfield particles
 * (indices 11,500..13,999), never touching ships, paddles, tanks, cores, walls, or bullets:
 * 1. Ephemeral golden floating score at top edge whenever points are scored, fading after ~1.25s.
 * 2. Dramatic 3D crimson Broken Heart animation (splitting in two!) followed by remaining ruby hearts
 *    whenever a life/shield drops (3 -> 2 -> 1 -> 0).
 */
export class InGameParticleOverlay {
  private lastScore = -1
  private lastLives = -1
  private scoreTimer = 0
  private displayedScore = 0
  private heartAnimTime = -1
  private remainingLivesAfterHit = 0

  reset(): void {
    this.lastScore = -1
    this.lastLives = -1
    this.scoreTimer = 0
    this.displayedScore = 0
    this.heartAnimTime = -1
    this.remainingLivesAfterHit = 0
  }

  apply(
    dt: number,
    score: number,
    lives: number,
    outPos: Float32Array,
    outCol: Float32Array,
    outMeta: Float32Array,
  ): void {
    if (this.lastScore < 0) {
      this.lastScore = score
      this.lastLives = lives
      return
    }

    if (score > this.lastScore) {
      this.displayedScore = score
      this.scoreTimer = 1.25
    }
    this.lastScore = score

    if (lives < this.lastLives) {
      this.heartAnimTime = 0
      this.remainingLivesAfterHit = Math.max(0, lives)
    }
    this.lastLives = lives

    if (this.scoreTimer > 0) {
      this.scoreTimer = Math.max(0, this.scoreTimer - dt)
      this.renderFloatingScore(outPos, outCol, outMeta)
    }

    if (this.heartAnimTime >= 0) {
      this.heartAnimTime += dt
      if (this.heartAnimTime > 1.38) {
        this.heartAnimTime = -1
      } else {
        this.renderBrokenHeartSequence(outPos, outCol, outMeta)
      }
    }
  }

  private renderFloatingScore(
    outPos: Float32Array,
    outCol: Float32Array,
    outMeta: Float32Array,
  ): void {
    const str = String(this.displayedScore)
    const alphaFade = Math.min(1, this.scoreTimer / 0.35)
    const popScale = this.scoreTimer > 1.05 ? 1.12 : 1.0
    const cell = 0.056 * popScale
    const digitW = 6 * cell
    const totalW = str.length * digitW - cell
    const startX = -totalW * 0.5
    const baseY = 2.08

    let cursor = SCORE_START_IDX
    const maxCursor = HEART_START_IDX

    for (let d = 0; d < str.length; d++) {
      const glyph = DIGIT_FONT[str[d]]
      if (!glyph) continue
      const ox = startX + d * digitW
      for (let row = 0; row < 7; row++) {
        for (let col = 0; col < 5; col++) {
          if (glyph[row][col] !== '1') continue
          // Place 4 tightly clustered particles per lit pixel for crisp volumetric glow
          for (let sub = 0; sub < 4 && cursor < maxCursor; sub++) {
            const jx = ((sub % 2) - 0.5) * cell * 0.42
            const jy = (Math.floor(sub / 2) - 0.5) * cell * 0.42
            const i3 = cursor * 3
            const i2 = cursor * 2
            outPos[i3] = ox + col * cell + jx
            outPos[i3 + 1] = baseY + (3 - row) * cell + jy
            outPos[i3 + 2] = 0.28
            outCol[i3] = 1.25
            outCol[i3 + 1] = 0.94
            outCol[i3 + 2] = 0.34
            outMeta[i2] = 0.88 * popScale
            outMeta[i2 + 1] = 0.95 * alphaFade
            cursor++
          }
        }
      }
    }
  }

  private renderBrokenHeartSequence(
    outPos: Float32Array,
    outCol: Float32Array,
    outMeta: Float32Array,
  ): void {
    const t = this.heartAnimTime
    let cursor = HEART_START_IDX

    if (t < 0.52) {
      // Phase 1: Crimson 3D heart splits cleanly into left & right halves along a white lightning crack!
      const splitProgress = Math.max(0, (t - 0.1) / 0.42)
      const fade = 1 - splitProgress * 0.88
      const halfSpread = splitProgress * 0.48
      const dropY = splitProgress * splitProgress * 0.42
      const centerY = 1.38
      const scale = 0.036

      const heartParticles = 960
      for (let k = 0; k < heartParticles && cursor < PARTICLE_COUNT; k++) {
        const theta = (k / heartParticles) * Math.PI * 2
        const fill = 0.48 + ((k * 37) % 100) / 185 // volumetric filled heart shell
        // Classic parametric heart curve
        const hx = 16 * Math.pow(Math.sin(theta), 3) * scale * fill
        const hy =
          (13 * Math.cos(theta) -
            5 * Math.cos(2 * theta) -
            2 * Math.cos(3 * theta) -
            Math.cos(4 * theta)) *
          scale *
          fill

        const isRight = hx >= 0
        const sideSign = isRight ? 1 : -1
        const rot = sideSign * splitProgress * 0.35
        const cosR = Math.cos(rot)
        const sinR = Math.sin(rot)
        const rx = hx * cosR - hy * sinR + sideSign * halfSpread
        const ry = hx * sinR + hy * cosR + centerY - dropY

        const i3 = cursor * 3
        const i2 = cursor * 2
        outPos[i3] = rx
        outPos[i3 + 1] = ry
        outPos[i3 + 2] = 0.36
        // Highlight inner fracture edge white-hot, rest deep crimson ruby
        const nearCrack = Math.abs(hx) < 0.07
        outCol[i3] = nearCrack ? 1.35 : 1.35
        outCol[i3 + 1] = nearCrack ? 1.25 : 0.14
        outCol[i3 + 2] = nearCrack ? 1.25 : 0.32
        outMeta[i2] = nearCrack ? 1.05 : 0.92
        outMeta[i2 + 1] = fade
        cursor++
      }
      return
    }

    // Phase 2 (0.52 .. 1.38s): Display remaining intact ruby hearts (e.g. 2 or 1) cleanly in upper sky!
    const rem = this.remainingLivesAfterHit
    if (rem <= 0) return

    const phaseT = (t - 0.52) / 0.86
    const fade = phaseT < 0.18 ? phaseT / 0.18 : phaseT > 0.72 ? (1 - phaseT) / 0.28 : 1
    const spacing = 0.82
    const startX = -((rem - 1) * spacing) * 0.5
    const centerY = 1.48
    const scale = 0.022
    const perHeart = Math.floor((PARTICLE_COUNT - HEART_START_IDX) / rem)

    for (let h = 0; h < rem; h++) {
      const cx = startX + h * spacing
      for (let k = 0; k < perHeart && cursor < PARTICLE_COUNT; k++) {
        const theta = (k / perHeart) * Math.PI * 2
        const fill = 0.52 + ((k * 43) % 100) / 195
        const hx = 16 * Math.pow(Math.sin(theta), 3) * scale * fill
        const hy =
          (13 * Math.cos(theta) -
            5 * Math.cos(2 * theta) -
            2 * Math.cos(3 * theta) -
            Math.cos(4 * theta)) *
          scale *
          fill

        const i3 = cursor * 3
        const i2 = cursor * 2
        outPos[i3] = cx + hx
        outPos[i3 + 1] = centerY + hy
        outPos[i3 + 2] = 0.32
        outCol[i3] = 1.3
        outCol[i3 + 1] = 0.16
        outCol[i3 + 2] = 0.35
        outMeta[i2] = 0.86
        outMeta[i2 + 1] = 0.95 * Math.max(0, fade)
        cursor++
      }
    }
  }
}
