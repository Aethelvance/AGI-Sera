import type { GameHudSnapshot, GameOverSummary, GamePhase } from './LeaderboardTypes'
import { buildScoreParticleTargets } from './ScoreDigitCloud'
import type { GameEngineCallbacks, GameFrameInput, SwarmMiniGame } from './SwarmMiniGame'
import { TOTAL_GAME_PARTICLES } from './SwarmGameEngine'

const PLAYER_PADDLE_COUNT = 900
const PLAYER_PADDLE_START = 0

const SERA_PADDLE_COUNT = 900
const SERA_PADDLE_START = PLAYER_PADDLE_START + PLAYER_PADDLE_COUNT // 900

const BALL_CORE_COUNT = 220
const BALL_TRAIL_SEGMENTS = 40
const BALL_TRAIL_PER_SEG = 12
const BALL_TOTAL_COUNT = BALL_CORE_COUNT + BALL_TRAIL_SEGMENTS * BALL_TRAIL_PER_SEG // 700
const BALL_START = SERA_PADDLE_START + SERA_PADDLE_COUNT // 1800

const BURST_COUNT = 1800
const BURST_START = BALL_START + BALL_TOTAL_COUNT // 2500

const ARENA_RAILS_COUNT = 2600
const ARENA_RAILS_START = BURST_START + BURST_COUNT // 4300

const AMBIENT_START = ARENA_RAILS_START + ARENA_RAILS_COUNT // 6900
const AMBIENT_COUNT = TOTAL_GAME_PARTICLES - AMBIENT_START // 7100

const COURT_HALF_W = 3.72
const COURT_HALF_H = 2.18
const PLAYER_X = -3.28
const SERA_X = 3.28
const PADDLE_HALF_H = 0.64
const PADDLE_HALF_W = 0.1
const BALL_RADIUS = 0.15

const MAX_SHIELDS = 3
const SCORE_REVEAL_SECONDS = 4.6
const RETURN_TO_CLOUD_SECONDS = 1.15

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

/**
 * Pure 14,000-particle Survival Pong vs Sera domain engine.
 * - Left Cyan paddle follows a single hand vertically (open palm OR pinch — zero finger fatigue).
 * - Right Crimson Ruby paddle is Sera herself with fair reactive AI you can outplay with angles.
 * - Every return rally (+50 * level) and every goal past Sera (+350 * level) builds your score
 *   as survival speed escalates until 3 shields break -> giant 3D particle score reveal!
 */
export class NeonPongEngine implements SwarmMiniGame {
  readonly gameId = 'neon_pong' as const

  private readonly particleCount: number
  private readonly simPos: Float32Array
  private readonly burstPos: Float32Array
  private readonly burstVel: Float32Array
  private readonly burstCol: Float32Array
  private readonly burstLife: Float32Array
  private readonly trailX: Float32Array
  private readonly trailY: Float32Array
  private readonly scorePos: Float32Array
  private readonly scoreCol: Float32Array
  private readonly scoreMeta: Float32Array
  private readonly ambientSeeds: Float32Array

  private phase: GamePhase = 'idle'
  private playerName = ''
  private topScore = 0
  private score = 0
  private level = 1
  private lives = MAX_SHIELDS
  private ralliesAndGoals = 0
  private elapsed = 0
  private phaseTimer = 0
  private serveTimer = 0.6
  private screenShake = 0
  private rngState = 4242
  private finishedSummary: GameOverSummary | null = null

  private playerY = 0
  private playerTargetY = 0
  private playerHandActive = false
  private playerHitFlash = 0

  private seraY = 0
  private seraHitFlash = 0
  private seraErrorOffset = 0
  private seraErrorTimer = 0
  private difficultyBoost = 0

  private ballX = 0
  private ballY = 0
  private ballVx = 3.4
  private ballVy = 1.4
  private ballOwner: 'player' | 'sera' | 'neutral' = 'neutral'
  private trailWriteTimer = 0

  private callbacks: GameEngineCallbacks = {}

  constructor(particleCount = TOTAL_GAME_PARTICLES) {
    this.particleCount = particleCount
    this.simPos = new Float32Array(particleCount * 3)
    this.burstPos = new Float32Array(BURST_COUNT * 3)
    this.burstVel = new Float32Array(BURST_COUNT * 3)
    this.burstCol = new Float32Array(BURST_COUNT * 3)
    this.burstLife = new Float32Array(BURST_COUNT)
    this.trailX = new Float32Array(BALL_TRAIL_SEGMENTS)
    this.trailY = new Float32Array(BALL_TRAIL_SEGMENTS)
    this.scorePos = new Float32Array(particleCount * 3)
    this.scoreCol = new Float32Array(particleCount * 3)
    this.scoreMeta = new Float32Array(particleCount * 2)
    this.ambientSeeds = new Float32Array(AMBIENT_COUNT * 4)

    for (let i = 0; i < AMBIENT_COUNT; i++) {
      this.ambientSeeds[i * 4] = (this.nextRand() * 2 - 1) * (COURT_HALF_W + 1.3)
      this.ambientSeeds[i * 4 + 1] = (this.nextRand() * 2 - 1) * (COURT_HALF_H + 1.1)
      this.ambientSeeds[i * 4 + 2] = -0.8 - this.nextRand() * 2.4
      this.ambientSeeds[i * 4 + 3] = this.nextRand() * Math.PI * 2
    }
  }

  private nextRand(): number {
    this.rngState = (this.rngState * 1664525 + 1013904223) >>> 0
    return this.rngState / 4294967296
  }

  setCallbacks(callbacks: GameEngineCallbacks): void {
    this.callbacks = callbacks
  }

  getPhase(): GamePhase {
    return this.phase
  }

  isActive(): boolean {
    return this.phase !== 'idle'
  }

  getVisualBlend(): number {
    if (this.phase === 'idle') return 0
    if (this.phase === 'playing') return Math.min(1, this.elapsed / 0.8)
    if (this.phase === 'score_reveal') return 1
    return Math.max(0, 1 - this.phaseTimer / RETURN_TO_CLOUD_SECONDS)
  }

  getHudSnapshot(): GameHudSnapshot {
    return {
      gameId: this.gameId,
      phase: this.phase,
      playerName: this.playerName,
      score: this.score,
      wave: this.level,
      lives: this.lives,
      maxLives: MAX_SHIELDS,
      shipsDestroyed: this.ralliesAndGoals,
      topScore: Math.max(this.topScore, this.score),
      leftPinchActive: this.playerHandActive,
      rightPinchActive: true, // Sera AI paddle is always active on right
      isNewHighScore: this.score > this.topScore && this.score > 0,
    }
  }

  start(
    playerName: string,
    currentTopScore = 0,
    seedPositions?: Float32Array,
    difficultyBoost = 0,
  ): void {
    this.phase = 'playing'
    this.playerName = playerName.trim() || 'Piloto'
    this.topScore = Math.max(0, currentTopScore)
    this.difficultyBoost = clamp(difficultyBoost, 0, 1)
    this.score = 0
    this.level = 1
    this.lives = MAX_SHIELDS
    this.ralliesAndGoals = 0
    this.elapsed = 0
    this.phaseTimer = 0
    this.screenShake = 0
    this.finishedSummary = null

    this.playerY = 0
    this.playerTargetY = 0
    this.playerHandActive = false
    this.playerHitFlash = 0
    this.seraY = 0
    this.seraHitFlash = 0
    this.seraErrorOffset = 0
    this.seraErrorTimer = 0

    this.burstLife.fill(0)
    this.resetServe(true)

    if (seedPositions && seedPositions.length >= this.particleCount * 3) {
      this.simPos.set(seedPositions.subarray(0, this.particleCount * 3))
    } else {
      for (let i = 0; i < this.particleCount; i++) {
        this.simPos[i * 3] = (this.nextRand() - 0.5) * 3.0
        this.simPos[i * 3 + 1] = (this.nextRand() - 0.5) * 3.0
        this.simPos[i * 3 + 2] = (this.nextRand() - 0.5) * 2.0
      }
    }
  }

  private resetServe(towardSera: boolean): void {
    this.ballX = 0
    this.ballY = (this.nextRand() - 0.5) * 0.9
    const baseSpeed = 3.6 + (this.level - 1) * 0.45
    const angle = (this.nextRand() - 0.5) * 0.7
    const dir = towardSera ? 1 : -1
    this.ballVx = Math.cos(angle) * baseSpeed * dir
    this.ballVy = Math.sin(angle) * baseSpeed
    this.ballOwner = 'neutral'
    this.serveTimer = 0.72
    this.trailX.fill(this.ballX)
    this.trailY.fill(this.ballY)
  }

  private spawnBurst(x: number, y: number, r: number, g: number, b: number, count: number, power: number): void {
    let spawned = 0
    for (let i = 0; i < BURST_COUNT && spawned < count; i++) {
      if (this.burstLife[i] <= 0.02) {
        const ang = this.nextRand() * Math.PI * 2
        const spd = (0.8 + this.nextRand() * 2.8) * power
        this.burstPos[i * 3] = x
        this.burstPos[i * 3 + 1] = y
        this.burstPos[i * 3 + 2] = 0.25 + (this.nextRand() - 0.5) * 0.12
        this.burstVel[i * 3] = Math.cos(ang) * spd
        this.burstVel[i * 3 + 1] = Math.sin(ang) * spd
        this.burstVel[i * 3 + 2] = (this.nextRand() - 0.5) * spd * 0.5
        this.burstCol[i * 3] = r
        this.burstCol[i * 3 + 1] = g
        this.burstCol[i * 3 + 2] = b
        this.burstLife[i] = 0.45 + this.nextRand() * 0.45
        spawned++
      }
    }
  }

  abortToCloud(): void {
    if (this.phase === 'idle') return
    this.finishedSummary = null
    this.phase = 'returning'
    this.phaseTimer = 0
  }

  triggerGameOver(): void {
    if (this.phase !== 'playing') return
    const isNewHighScore = this.score > this.topScore && this.score > 0
    this.finishedSummary = {
      gameId: this.gameId,
      playerName: this.playerName,
      score: this.score,
      wave: this.level,
      shipsDestroyed: this.ralliesAndGoals,
      isNewHighScore,
    }
    this.phase = 'score_reveal'
    this.phaseTimer = 0

    buildScoreParticleTargets(
      this.score,
      isNewHighScore,
      this.particleCount,
      this.scorePos,
      this.scoreCol,
      this.scoreMeta,
    )
    this.callbacks.onScoreReveal?.(this.finishedSummary)
  }

  step(
    dt: number,
    input: GameFrameInput,
    outPos?: Float32Array,
    outCol?: Float32Array,
    outMeta?: Float32Array,
  ): void {
    if (this.phase === 'idle') return
    const safeDt = Math.min(Math.max(dt, 0.001), 0.05)

    if (this.phase === 'playing') {
      this.stepPlaying(safeDt, input)
      if (outPos && outCol && outMeta) {
        this.renderPlayingParticles(safeDt, outPos, outCol, outMeta)
      }
      return
    }

    if (this.phase === 'score_reveal') {
      this.phaseTimer += safeDt
      if (outPos && outCol && outMeta) {
        this.renderScoreRevealParticles(safeDt, outPos, outCol, outMeta)
      }
      if (this.phaseTimer >= SCORE_REVEAL_SECONDS) {
        this.phase = 'returning'
        this.phaseTimer = 0
      }
      return
    }

    if (this.phase === 'returning') {
      this.phaseTimer += safeDt
      if (outPos && outCol && outMeta) {
        this.renderReturningParticles(safeDt, outPos, outCol, outMeta)
      }
      if (this.phaseTimer >= RETURN_TO_CLOUD_SECONDS) {
        const summary = this.finishedSummary
        this.phase = 'idle'
        this.finishedSummary = null
        this.callbacks.onReturnedToCloud?.(summary)
      }
    }
  }

  private stepPlaying(dt: number, input: GameFrameInput): void {
    this.elapsed += dt
    if (this.playerHitFlash > 0) this.playerHitFlash = Math.max(0, this.playerHitFlash - dt * 4)
    if (this.seraHitFlash > 0) this.seraHitFlash = Math.max(0, this.seraHitFlash - dt * 4)
    if (this.screenShake > 0) this.screenShake = Math.max(0, this.screenShake - dt * 3)

    // Escalate survival level every 16 seconds
    const nextLevel = 1 + Math.floor(this.elapsed / 16)
    if (nextLevel > this.level) {
      this.level = nextLevel
      this.callbacks.onWaveUp?.(this.level)
    }

    // 1. Steer Player Cyan Paddle with ANY visible hand (open palm OR pinch -> effortless!)
    const maxPaddleY = COURT_HALF_H - PADDLE_HALF_H - 0.08
    if (input.primaryHand.active) {
      const uy = clamp((input.primaryHand.y - 0.1) / 0.8, 0, 1)
      this.playerTargetY = (1 - uy * 2) * maxPaddleY
      this.playerHandActive = true
    } else if (input.fallback?.left) {
      this.playerTargetY = clamp(input.fallback.left.y, -maxPaddleY, maxPaddleY)
      this.playerHandActive = true
    } else {
      this.playerHandActive = false
    }
    this.playerY += (this.playerTargetY - this.playerY) * (1 - Math.exp(-16 * dt))

    // 2. Sera AI Paddle on the right: reactive, lifelike, and scales up when Sera's competitive pique rises!
    this.seraErrorTimer -= dt
    if (this.seraErrorTimer <= 0) {
      this.seraErrorTimer = 0.55 + this.nextRand() * 0.55
      const errorSpread = (0.52 * (1 - this.difficultyBoost * 0.42)) / (1 + (this.level - 1) * 0.12)
      this.seraErrorOffset = (this.nextRand() - 0.5) * errorSpread
    }
    const desiredSeraY = this.ballVx > 0 ? this.ballY + this.seraErrorOffset : this.ballY * 0.35
    const seraMaxSpeed =
      (2.95 + Math.min(2.6, (this.level - 1) * 0.36)) * (1 + this.difficultyBoost * 0.24)
    const diff = clamp(desiredSeraY, -maxPaddleY, maxPaddleY) - this.seraY
    this.seraY += clamp(diff, -seraMaxSpeed * dt, seraMaxSpeed * dt)

    // 3. Advance bursts
    const drag = Math.exp(-2.8 * dt)
    for (let i = 0; i < BURST_COUNT; i++) {
      if (this.burstLife[i] <= 0) continue
      this.burstLife[i] = Math.max(0, this.burstLife[i] - dt)
      this.burstVel[i * 3] *= drag
      this.burstVel[i * 3 + 1] *= drag
      this.burstVel[i * 3 + 2] *= drag
      this.burstPos[i * 3] += this.burstVel[i * 3] * dt
      this.burstPos[i * 3 + 1] += this.burstVel[i * 3 + 1] * dt
      this.burstPos[i * 3 + 2] += this.burstVel[i * 3 + 2] * dt
    }

    if (this.serveTimer > 0) {
      this.serveTimer = Math.max(0, this.serveTimer - dt)
      return
    }

    // 4. Advance plasma ball & collisions
    this.ballX += this.ballVx * dt
    this.ballY += this.ballVy * dt

    // Update comet trail history
    this.trailWriteTimer += dt
    if (this.trailWriteTimer >= 0.012) {
      this.trailWriteTimer = 0
      for (let i = BALL_TRAIL_SEGMENTS - 1; i > 0; i--) {
        this.trailX[i] = this.trailX[i - 1]
        this.trailY[i] = this.trailY[i - 1]
      }
      this.trailX[0] = this.ballX
      this.trailY[0] = this.ballY
    }

    // Top / Bottom rail bounce
    if (this.ballY + BALL_RADIUS >= COURT_HALF_H && this.ballVy > 0) {
      this.ballY = COURT_HALF_H - BALL_RADIUS
      this.ballVy = -this.ballVy
      this.spawnBurst(this.ballX, COURT_HALF_H, 0.85, 0.92, 1.15, 70, 0.8)
      this.callbacks.onShoot?.()
    } else if (this.ballY - BALL_RADIUS <= -COURT_HALF_H && this.ballVy < 0) {
      this.ballY = -COURT_HALF_H + BALL_RADIUS
      this.ballVy = -this.ballVy
      this.spawnBurst(this.ballX, -COURT_HALF_H, 0.85, 0.92, 1.15, 70, 0.8)
      this.callbacks.onShoot?.()
    }

    // Left Player Paddle collision
    if (
      this.ballVx < 0 &&
      this.ballX - BALL_RADIUS <= PLAYER_X + PADDLE_HALF_W &&
      this.ballX >= PLAYER_X - 0.35 &&
      Math.abs(this.ballY - this.playerY) <= PADDLE_HALF_H + BALL_RADIUS + 0.08
    ) {
      const hitNorm = clamp((this.ballY - this.playerY) / PADDLE_HALF_H, -1, 1)
      const nextSpeed = Math.min(8.6, Math.hypot(this.ballVx, this.ballVy) * 1.055 + 0.14)
      const bounceAngle = hitNorm * 0.88
      this.ballX = PLAYER_X + PADDLE_HALF_W + BALL_RADIUS
      this.ballVx = Math.cos(bounceAngle) * nextSpeed
      this.ballVy = Math.sin(bounceAngle) * nextSpeed
      this.ballOwner = 'player'
      this.playerHitFlash = 1
      this.score += 50 * this.level
      this.ralliesAndGoals += 1
      this.spawnBurst(this.ballX, this.ballY, 0.3, 0.88, 1.25, 160, 1.1)
      this.callbacks.onEnemyHit?.()
    }

    // Right Sera Paddle collision
    if (
      this.ballVx > 0 &&
      this.ballX + BALL_RADIUS >= SERA_X - PADDLE_HALF_W &&
      this.ballX <= SERA_X + 0.35 &&
      Math.abs(this.ballY - this.seraY) <= PADDLE_HALF_H + BALL_RADIUS + 0.06
    ) {
      const hitNorm = clamp((this.ballY - this.seraY) / PADDLE_HALF_H, -1, 1)
      const nextSpeed = Math.min(8.6, Math.hypot(this.ballVx, this.ballVy) * 1.045 + 0.12)
      const bounceAngle = hitNorm * 0.82
      this.ballX = SERA_X - PADDLE_HALF_W - BALL_RADIUS
      this.ballVx = -Math.cos(bounceAngle) * nextSpeed
      this.ballVy = Math.sin(bounceAngle) * nextSpeed
      this.ballOwner = 'sera'
      this.seraHitFlash = 1
      this.spawnBurst(this.ballX, this.ballY, 1.25, 0.18, 0.42, 160, 1.1)
      this.callbacks.onShoot?.()
    }

    // Goal scored past Sera (Right edge) -> huge bonus + celebration!
    if (this.ballX > COURT_HALF_W + 0.25) {
      this.score += 350 * this.level
      this.ralliesAndGoals += 1
      this.screenShake = 0.65
      this.spawnBurst(SERA_X, this.ballY, 1.3, 0.9, 0.28, 420, 1.75)
      this.callbacks.onEnemyDestroyed?.(true)
      this.resetServe(true)
      return
    }

    // Missed ball past Player (Left edge) -> lose 1 shield
    if (this.ballX < -COURT_HALF_W - 0.25) {
      this.lives = Math.max(0, this.lives - 1)
      this.screenShake = 1.0
      this.spawnBurst(PLAYER_X, this.ballY, 1.3, 0.2, 0.36, 360, 1.55)
      this.callbacks.onPlayerHit?.()
      if (this.lives <= 0) {
        this.triggerGameOver()
      } else {
        this.resetServe(true)
      }
    }
  }

  private renderPlayingParticles(
    dt: number,
    outPos: Float32Array,
    outCol: Float32Array,
    outMeta: Float32Array,
  ): void {
    const shakeX = this.screenShake > 0 ? Math.sin(this.elapsed * 62) * 0.1 * this.screenShake : 0
    const shakeY = this.screenShake > 0 ? Math.cos(this.elapsed * 55) * 0.08 * this.screenShake : 0
    const spring = 1 - Math.exp(-16 * dt)

    // 1. Player Cyan Paddle (900 particles)
    const pGlow = (this.playerHandActive ? 1.15 : 0.82) + this.playerHitFlash * 0.45
    for (let j = 0; j < PLAYER_PADDLE_COUNT; j++) {
      const idx = PLAYER_PADDLE_START + j
      const p3 = idx * 3
      const p2 = idx * 2
      const u = (j % 45) / 44 - 0.5 // -0.5..0.5 along height
      const v = Math.floor(j / 45) / 19 - 0.5 // -0.5..0.5 across width
      const curveX = Math.cos(u * Math.PI) * 0.06
      const tx = PLAYER_X + v * PADDLE_HALF_W * 2 + curveX
      const ty = this.playerY + u * PADDLE_HALF_H * 2
      const tz = 0.25 + Math.sin(u * 6 + this.elapsed * 5) * 0.04

      this.simPos[p3] += (tx - this.simPos[p3]) * spring
      this.simPos[p3 + 1] += (ty - this.simPos[p3 + 1]) * spring
      this.simPos[p3 + 2] += (tz - this.simPos[p3 + 2]) * spring

      outPos[p3] = this.simPos[p3] + shakeX
      outPos[p3 + 1] = this.simPos[p3 + 1] + shakeY
      outPos[p3 + 2] = this.simPos[p3 + 2]
      outCol[p3] = 0.22 * pGlow + this.playerHitFlash * 0.8
      outCol[p3 + 1] = 0.82 * pGlow + this.playerHitFlash * 0.4
      outCol[p3 + 2] = 1.15 * pGlow
      outMeta[p2] = 0.96 + this.playerHitFlash * 0.35
      outMeta[p2 + 1] = 0.92
    }

    // 2. Sera Crimson Ruby Paddle (900 particles)
    const sGlow = 1.05 + this.seraHitFlash * 0.5
    for (let j = 0; j < SERA_PADDLE_COUNT; j++) {
      const idx = SERA_PADDLE_START + j
      const p3 = idx * 3
      const p2 = idx * 2
      const u = (j % 45) / 44 - 0.5
      const v = Math.floor(j / 45) / 19 - 0.5
      const curveX = -Math.cos(u * Math.PI) * 0.06
      const tx = SERA_X + v * PADDLE_HALF_W * 2 + curveX
      const ty = this.seraY + u * PADDLE_HALF_H * 2
      const tz = 0.25 + Math.cos(u * 6 - this.elapsed * 5) * 0.04

      this.simPos[p3] += (tx - this.simPos[p3]) * spring
      this.simPos[p3 + 1] += (ty - this.simPos[p3 + 1]) * spring
      this.simPos[p3 + 2] += (tz - this.simPos[p3 + 2]) * spring

      outPos[p3] = this.simPos[p3] + shakeX
      outPos[p3 + 1] = this.simPos[p3 + 1] + shakeY
      outPos[p3 + 2] = this.simPos[p3 + 2]
      outCol[p3] = 1.18 * sGlow
      outCol[p3 + 1] = 0.16 * sGlow + this.seraHitFlash * 0.75
      outCol[p3 + 2] = 0.36 * sGlow + this.seraHitFlash * 0.65
      outMeta[p2] = 0.96 + this.seraHitFlash * 0.35
      outMeta[p2 + 1] = 0.92
    }

    // 3. Plasma Ball Core + Comet Trail (700 particles)
    const speedNorm = clamp((Math.hypot(this.ballVx, this.ballVy) - 3.6) / 4.5, 0, 1)
    let br = 1.15
    let bg = 1.15
    let bb = 1.25
    if (speedNorm > 0.65) {
      br = 1.3
      bg = 0.92
      bb = 0.32
    } else if (this.ballOwner === 'player') {
      br = 0.38
      bg = 0.95
      bb = 1.35
    } else if (this.ballOwner === 'sera') {
      br = 1.35
      bg = 0.25
      bb = 0.48
    }

    for (let j = 0; j < BALL_CORE_COUNT; j++) {
      const idx = BALL_START + j
      const p3 = idx * 3
      const p2 = idx * 2
      const a = (j / BALL_CORE_COUNT) * Math.PI * 2 + this.elapsed * 7
      const r = BALL_RADIUS * Math.sqrt((j % 17) / 16)
      const tx = this.ballX + Math.cos(a) * r
      const ty = this.ballY + Math.sin(a) * r
      const tz = 0.3 + Math.sin(a * 2) * 0.06
      this.simPos[p3] = tx
      this.simPos[p3 + 1] = ty
      this.simPos[p3 + 2] = tz
      outPos[p3] = tx + shakeX
      outPos[p3 + 1] = ty + shakeY
      outPos[p3 + 2] = tz
      outCol[p3] = br
      outCol[p3 + 1] = bg
      outCol[p3 + 2] = bb
      outMeta[p2] = 1.18
      outMeta[p2 + 1] = 0.96
    }

    for (let seg = 0; seg < BALL_TRAIL_SEGMENTS; seg++) {
      const fade = 1 - seg / BALL_TRAIL_SEGMENTS
      const tx = this.trailX[seg]
      const ty = this.trailY[seg]
      for (let k = 0; k < BALL_TRAIL_PER_SEG; k++) {
        const idx = BALL_START + BALL_CORE_COUNT + seg * BALL_TRAIL_PER_SEG + k
        const p3 = idx * 3
        const p2 = idx * 2
        const jitter = (1 - fade) * 0.09
        const px = tx + Math.sin(k * 2.3 + seg) * jitter
        const py = ty + Math.cos(k * 1.9 - seg) * jitter
        const pz = 0.24
        this.simPos[p3] = px
        this.simPos[p3 + 1] = py
        this.simPos[p3 + 2] = pz
        outPos[p3] = px + shakeX
        outPos[p3 + 1] = py + shakeY
        outPos[p3 + 2] = pz
        outCol[p3] = br * fade
        outCol[p3 + 1] = bg * fade
        outCol[p3 + 2] = bb * fade
        outMeta[p2] = 0.95 * fade
        outMeta[p2 + 1] = 0.72 * fade
      }
    }

    // 4. Impact & Goal Burst Particles (1800)
    for (let i = 0; i < BURST_COUNT; i++) {
      const idx = BURST_START + i
      const p3 = idx * 3
      const p2 = idx * 2
      const life = this.burstLife[i]
      if (life <= 0.01) {
        outPos[p3] = 0
        outPos[p3 + 1] = 9
        outPos[p3 + 2] = -5
        outMeta[p2] = 0.01
        outMeta[p2 + 1] = 0
        continue
      }
      const alpha = clamp(life * 1.4, 0, 1)
      this.simPos[p3] = this.burstPos[i * 3]
      this.simPos[p3 + 1] = this.burstPos[i * 3 + 1]
      this.simPos[p3 + 2] = this.burstPos[i * 3 + 2]
      outPos[p3] = this.simPos[p3] + shakeX
      outPos[p3 + 1] = this.simPos[p3 + 1] + shakeY
      outPos[p3 + 2] = this.simPos[p3 + 2]
      outCol[p3] = this.burstCol[i * 3]
      outCol[p3 + 1] = this.burstCol[i * 3 + 1]
      outCol[p3 + 2] = this.burstCol[i * 3 + 2]
      outMeta[p2] = 0.75 + alpha * 0.7
      outMeta[p2 + 1] = alpha * 0.92
    }

    // 5. Glowing Court Rails + Dashed Center Net (2600 particles)
    const railSpring = 1 - Math.exp(-8 * dt)
    for (let j = 0; j < ARENA_RAILS_COUNT; j++) {
      const idx = ARENA_RAILS_START + j
      const p3 = idx * 3
      const p2 = idx * 2
      let tx = 0
      let ty = 0
      let tz = 0.1
      let r = 0.65
      let g = 0.78
      let b = 1.0
      let alpha = 0.42

      if (j < 1000) {
        const u = j / 999
        tx = (u * 2 - 1) * COURT_HALF_W
        ty = COURT_HALF_H + Math.sin(u * 18 + this.elapsed * 3) * 0.015
      } else if (j < 2000) {
        const u = (j - 1000) / 999
        tx = (u * 2 - 1) * COURT_HALF_W
        ty = -COURT_HALF_H - Math.sin(u * 18 - this.elapsed * 3) * 0.015
      } else {
        // Dashed center divider
        const seg = (j - 2000) % 12
        const local = Math.floor((j - 2000) / 12) / 50
        tx = (local - 0.5) * 0.04
        ty = -COURT_HALF_H + 0.18 + (seg / 11) * (COURT_HALF_H * 2 - 0.36) + (local - 0.5) * 0.12
        r = 0.8
        g = 0.85
        b = 0.95
        alpha = 0.28
      }

      this.simPos[p3] += (tx - this.simPos[p3]) * railSpring
      this.simPos[p3 + 1] += (ty - this.simPos[p3 + 1]) * railSpring
      this.simPos[p3 + 2] += (tz - this.simPos[p3 + 2]) * railSpring

      outPos[p3] = this.simPos[p3] + shakeX * 0.4
      outPos[p3 + 1] = this.simPos[p3 + 1] + shakeY * 0.4
      outPos[p3 + 2] = this.simPos[p3 + 2]
      outCol[p3] = r
      outCol[p3 + 1] = g
      outCol[p3 + 2] = b
      outMeta[p2] = 0.72
      outMeta[p2 + 1] = alpha
    }

    // 6. Ambient Deep Cosmic Particles (7100 particles)
    const ambPull = 1 - Math.exp(-3.5 * dt)
    for (let j = 0; j < AMBIENT_COUNT; j++) {
      const idx = AMBIENT_START + j
      const p3 = idx * 3
      const p2 = idx * 2
      const bx = this.ambientSeeds[j * 4]
      const by = this.ambientSeeds[j * 4 + 1]
      const bz = this.ambientSeeds[j * 4 + 2]
      const ph = this.ambientSeeds[j * 4 + 3]

      const tx = bx + Math.sin(this.elapsed * 0.4 + ph) * 0.14
      const ty = by + Math.cos(this.elapsed * 0.35 + ph) * 0.14

      this.simPos[p3] += (tx - this.simPos[p3]) * ambPull
      this.simPos[p3 + 1] += (ty - this.simPos[p3 + 1]) * ambPull
      this.simPos[p3 + 2] += (bz - this.simPos[p3 + 2]) * ambPull

      outPos[p3] = this.simPos[p3]
      outPos[p3 + 1] = this.simPos[p3 + 1]
      outPos[p3 + 2] = this.simPos[p3 + 2]
      const sideTint = bx < 0 ? 0 : 1
      outCol[p3] = sideTint === 0 ? 0.38 : 0.75
      outCol[p3 + 1] = sideTint === 0 ? 0.62 : 0.32
      outCol[p3 + 2] = sideTint === 0 ? 0.85 : 0.52
      outMeta[p2] = 0.5
      outMeta[p2 + 1] = 0.18
    }
  }

  private renderScoreRevealParticles(
    dt: number,
    outPos: Float32Array,
    outCol: Float32Array,
    outMeta: Float32Array,
  ): void {
    const spring = 1 - Math.exp(-7.2 * dt)
    const breathe = 1 + Math.sin(this.phaseTimer * 3.2) * 0.025
    const shimmerPhase = this.phaseTimer * 2.4

    for (let i = 0; i < this.particleCount; i++) {
      const p3 = i * 3
      const p2 = i * 2
      const tx = this.scorePos[p3] * breathe
      const ty = this.scorePos[p3 + 1] * breathe
      const tz = this.scorePos[p3 + 2] + Math.sin(shimmerPhase + i * 0.015) * 0.03

      this.simPos[p3] += (tx - this.simPos[p3]) * spring
      this.simPos[p3 + 1] += (ty - this.simPos[p3 + 1]) * spring
      this.simPos[p3 + 2] += (tz - this.simPos[p3 + 2]) * spring

      outPos[p3] = this.simPos[p3]
      outPos[p3 + 1] = this.simPos[p3 + 1]
      outPos[p3 + 2] = this.simPos[p3 + 2]
      outCol[p3] = this.scoreCol[p3]
      outCol[p3 + 1] = this.scoreCol[p3 + 1]
      outCol[p3 + 2] = this.scoreCol[p3 + 2]
      outMeta[p2] = this.scoreMeta[p2]
      outMeta[p2 + 1] = this.scoreMeta[p2 + 1]
    }
  }

  private renderReturningParticles(
    dt: number,
    outPos: Float32Array,
    outCol: Float32Array,
    outMeta: Float32Array,
  ): void {
    const pull = 1 - Math.exp(-3.4 * dt)
    for (let i = 0; i < this.particleCount; i++) {
      const p3 = i * 3
      const p2 = i * 2
      this.simPos[p3] *= 1 - pull * 0.25
      this.simPos[p3 + 1] *= 1 - pull * 0.25
      this.simPos[p3 + 2] *= 1 - pull * 0.25

      outPos[p3] = this.simPos[p3]
      outPos[p3 + 1] = this.simPos[p3 + 1]
      outPos[p3 + 2] = this.simPos[p3 + 2]
      outCol[p3] += (1.0 - outCol[p3]) * pull
      outCol[p3 + 1] += (1.0 - outCol[p3 + 1]) * pull
      outCol[p3 + 2] += (1.0 - outCol[p3 + 2]) * pull
      outMeta[p2] = 0.9
      outMeta[p2 + 1] = 0.8
    }
  }
}
