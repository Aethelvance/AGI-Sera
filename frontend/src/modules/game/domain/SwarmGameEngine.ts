import type { DualPinchSnapshot } from '../../vision/domain/HandGesture'
import type { GameHudSnapshot, GameOverSummary, GamePhase } from './LeaderboardTypes'
import { buildScoreParticleTargets } from './ScoreDigitCloud'
import {
  buildCruiserBlueprint,
  buildInterceptorBlueprint,
  buildPlayerShipBlueprint,
  buildScoutBlueprint,
} from './ShipBlueprints'
import type { ShipBlueprint } from './ShipBlueprints'
import type {
  FallbackShipTargets,
  GameEngineCallbacks,
  GameFrameInput,
  SwarmMiniGame,
} from './SwarmMiniGame'

export const TOTAL_GAME_PARTICLES = 14_000

// Fixed zero-allocation particle partition across all 14,000 swarm particles
const PLAYER_SHIP_PARTICLES = 600
const PLAYER1_START = 0
const PLAYER2_START = PLAYER1_START + PLAYER_SHIP_PARTICLES // 600

const MAX_ENEMIES = 20
const ENEMY_PARTICLES = 400
const ENEMIES_START = PLAYER2_START + PLAYER_SHIP_PARTICLES // 1200

const MAX_PLAYER_BULLETS = 40
const PLAYER_BULLET_PARTICLES = 24
const PLAYER_BULLETS_START = ENEMIES_START + MAX_ENEMIES * ENEMY_PARTICLES // 9200

const MAX_ENEMY_BULLETS = 24
const ENEMY_BULLET_PARTICLES = 28
const ENEMY_BULLETS_START = PLAYER_BULLETS_START + MAX_PLAYER_BULLETS * PLAYER_BULLET_PARTICLES // 10160

const STARFIELD_START = ENEMY_BULLETS_START + MAX_ENEMY_BULLETS * ENEMY_BULLET_PARTICLES // 10832
const STARFIELD_COUNT = TOTAL_GAME_PARTICLES - STARFIELD_START // 3168

const ARENA_HALF_W = 3.85
const ARENA_HALF_H = 2.38
const SCORE_REVEAL_SECONDS = 4.6
const RETURN_TO_CLOUD_SECONDS = 1.15
const MAX_LIVES = 5

type EnemyKind = 'scout' | 'interceptor' | 'cruiser'
type EnemySlotState = 'dormant' | 'assembling' | 'active' | 'exploding'

interface PlayerShip {
  x: number
  y: number
  targetX: number
  targetY: number
  tilt: number
  fireCooldown: number
  pinchActive: boolean
  colorR: number
  colorG: number
  colorB: number
}

interface EnemySlot {
  state: EnemySlotState
  kind: EnemyKind
  x: number
  y: number
  baseX: number
  vx: number
  vy: number
  hp: number
  maxHp: number
  radius: number
  points: number
  stateTimer: number
  phaseOffset: number
  fireCooldown: number
  hitFlash: number
  colorR: number
  colorG: number
  colorB: number
}

interface Bullet {
  active: boolean
  x: number
  y: number
  vx: number
  vy: number
  colorR: number
  colorG: number
  colorB: number
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

function mapNormalizedPinchToArena(nx: number, ny: number): { x: number; y: number } {
  const ux = clamp((nx - 0.08) / 0.84, 0, 1)
  const uy = clamp((ny - 0.08) / 0.84, 0, 1)
  return {
    x: (ux * 2 - 1) * (ARENA_HALF_W - 0.32),
    y: (1 - uy * 2) * (ARENA_HALF_H - 0.28),
  }
}

export class SwarmGameEngine implements SwarmMiniGame {
  readonly gameId = 'space_shooter' as const

  private readonly particleCount: number
  private readonly playerBlueprints: readonly [ShipBlueprint, ShipBlueprint]
  private readonly enemyBlueprints: Record<EnemyKind, ShipBlueprint>

  // Live per-particle simulation state (pre-allocated, zero GC during 60 FPS loop)
  private readonly simPos: Float32Array
  private readonly simVel: Float32Array
  private readonly scorePos: Float32Array
  private readonly scoreCol: Float32Array
  private readonly scoreMeta: Float32Array
  private readonly starSeeds: Float32Array

  private phase: GamePhase = 'idle'
  private playerName = ''
  private topScore = 0
  private score = 0
  private wave = 1
  private lives = MAX_LIVES
  private shipsDestroyed = 0
  private elapsed = 0
  private phaseTimer = 0
  private spawnTimer = 0.65
  private difficultyBoost = 0
  private invulnerableTimer = 0
  private screenShake = 0
  private rngState = 1337
  private finishedSummary: GameOverSummary | null = null

  private readonly players: [PlayerShip, PlayerShip]
  private readonly enemies: EnemySlot[]
  private readonly playerBullets: Bullet[]
  private readonly enemyBullets: Bullet[]

  private callbacks: GameEngineCallbacks = {}

  constructor(particleCount = TOTAL_GAME_PARTICLES) {
    this.particleCount = particleCount
    this.playerBlueprints = [
      buildPlayerShipBlueprint(PLAYER_SHIP_PARTICLES, 101),
      buildPlayerShipBlueprint(PLAYER_SHIP_PARTICLES, 109),
    ]
    this.enemyBlueprints = {
      scout: buildScoutBlueprint(ENEMY_PARTICLES, 202),
      interceptor: buildInterceptorBlueprint(ENEMY_PARTICLES, 303),
      cruiser: buildCruiserBlueprint(ENEMY_PARTICLES, 404),
    }

    this.simPos = new Float32Array(particleCount * 3)
    this.simVel = new Float32Array(particleCount * 3)
    this.scorePos = new Float32Array(particleCount * 3)
    this.scoreCol = new Float32Array(particleCount * 3)
    this.scoreMeta = new Float32Array(particleCount * 2)
    this.starSeeds = new Float32Array(STARFIELD_COUNT * 4)

    for (let i = 0; i < STARFIELD_COUNT; i++) {
      this.starSeeds[i * 4] = (this.nextRand() * 2 - 1) * (ARENA_HALF_W + 1.2)
      this.starSeeds[i * 4 + 1] = (this.nextRand() * 2 - 1) * (ARENA_HALF_H + 0.9)
      this.starSeeds[i * 4 + 2] = -0.6 - this.nextRand() * 2.8
      this.starSeeds[i * 4 + 3] = 0.65 + this.nextRand() * 1.9
    }

    this.players = [
      this.createPlayerShip(-1.4, -1.35, 0.24, 0.78, 1.0), // Cyan starfighter (Left pinch)
      this.createPlayerShip(1.4, -1.35, 0.22, 0.94, 0.68), // Emerald starfighter (Right pinch)
    ]

    this.enemies = Array.from({ length: MAX_ENEMIES }, () => ({
      state: 'dormant',
      kind: 'scout',
      x: 0,
      y: ARENA_HALF_H + 1.4,
      baseX: 0,
      vx: 0,
      vy: -1,
      hp: 1,
      maxHp: 1,
      radius: 0.34,
      points: 100,
      stateTimer: 0,
      phaseOffset: 0,
      fireCooldown: 2,
      hitFlash: 0,
      colorR: 1,
      colorG: 0.2,
      colorB: 0.35,
    }))

    this.playerBullets = Array.from({ length: MAX_PLAYER_BULLETS }, () => ({
      active: false,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      colorR: 0.3,
      colorG: 0.85,
      colorB: 1,
    }))

    this.enemyBullets = Array.from({ length: MAX_ENEMY_BULLETS }, () => ({
      active: false,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      colorR: 1,
      colorG: 0.35,
      colorB: 0.85,
    }))
  }

  private createPlayerShip(
    x: number,
    y: number,
    colorR: number,
    colorG: number,
    colorB: number,
  ): PlayerShip {
    return {
      x,
      y,
      targetX: x,
      targetY: y,
      tilt: 0,
      fireCooldown: 0.25,
      pinchActive: false,
      colorR,
      colorG,
      colorB,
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

  /**
   * Smooth 0..1 blend weight driving vertex/fragment morph between Sera's cloud and the game.
   */
  getVisualBlend(): number {
    if (this.phase === 'idle') return 0
    if (this.phase === 'playing') {
      return Math.min(1, this.elapsed / 0.85)
    }
    if (this.phase === 'score_reveal') {
      return 1
    }
    // Returning smoothly to Sera's synaptic cloud
    return Math.max(0, 1 - this.phaseTimer / RETURN_TO_CLOUD_SECONDS)
  }

  getHudSnapshot(): GameHudSnapshot {
    return {
      gameId: this.gameId,
      phase: this.phase,
      playerName: this.playerName,
      score: this.score,
      wave: this.wave,
      lives: this.lives,
      maxLives: MAX_LIVES,
      shipsDestroyed: this.shipsDestroyed,
      topScore: Math.max(this.topScore, this.score),
      leftPinchActive: this.players[0].pinchActive,
      rightPinchActive: this.players[1].pinchActive,
      isNewHighScore: this.score > this.topScore && this.score > 0,
    }
  }

  start(
    playerName: string,
    currentTopScore = 0,
    seedPositions?: Float32Array,
    difficultyBoost = 0,
  ): void {
    this.difficultyBoost = Math.max(0, Math.min(1, difficultyBoost))
    this.phase = 'playing'
    this.playerName = playerName.trim() || 'Piloto'
    this.topScore = Math.max(0, currentTopScore)
    this.score = 0
    this.wave = 1
    this.lives = MAX_LIVES
    this.shipsDestroyed = 0
    this.elapsed = 0
    this.phaseTimer = 0
    this.spawnTimer = 0.55
    this.invulnerableTimer = 1.2
    this.screenShake = 0
    this.finishedSummary = null

    this.players[0] = this.createPlayerShip(-1.4, -1.35, 0.24, 0.78, 1.0)
    this.players[1] = this.createPlayerShip(1.4, -1.35, 0.22, 0.94, 0.68)
    this.players[1].fireCooldown = 0.12 // Stagger twin fire slightly for a satisfying rhythm

    for (const enemy of this.enemies) {
      enemy.state = 'dormant'
      enemy.stateTimer = 0
      enemy.hitFlash = 0
    }
    for (const b of this.playerBullets) b.active = false
    for (const b of this.enemyBullets) b.active = false

    // Seed initial live particle positions from Sera's cloud so everything literally disassembles from her!
    if (seedPositions && seedPositions.length >= this.particleCount * 3) {
      this.simPos.set(seedPositions.subarray(0, this.particleCount * 3))
    } else {
      for (let i = 0; i < this.particleCount; i++) {
        this.simPos[i * 3] = (this.nextRand() - 0.5) * 3.0
        this.simPos[i * 3 + 1] = (this.nextRand() - 0.5) * 3.0
        this.simPos[i * 3 + 2] = (this.nextRand() - 0.5) * 2.0
      }
    }
    this.simVel.fill(0)
  }

  /**
   * Cancels an active match and smoothly returns the swarm back to Sera without recording a score.
   */
  abortToCloud(): void {
    if (this.phase === 'idle') return
    this.finishedSummary = null
    this.phase = 'returning'
    this.phaseTimer = 0
  }

  /**
   * Forces game over into the 3D particle score reveal (useful for tests or early finish).
   */
  triggerGameOver(): void {
    if (this.phase !== 'playing') return
    const isNewHighScore = this.score > this.topScore && this.score > 0
    this.finishedSummary = {
      gameId: this.gameId,
      playerName: this.playerName,
      score: this.score,
      wave: this.wave,
      shipsDestroyed: this.shipsDestroyed,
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

  /**
   * Advances simulation by dt seconds and writes all 14,000 particle positions, colors, and sizes
   * straight into the GPU attribute buffers.
   */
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
      this.stepPlaying(safeDt, input.dualPinch, input.fallback)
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

  private stepPlaying(
    dt: number,
    pinch: DualPinchSnapshot,
    fallback?: FallbackShipTargets,
  ): void {
    this.elapsed += dt
    if (this.invulnerableTimer > 0) {
      this.invulnerableTimer = Math.max(0, this.invulnerableTimer - dt)
    }
    if (this.screenShake > 0) {
      this.screenShake = Math.max(0, this.screenShake - dt * 2.5)
    }

    // Escalate wave every 18 seconds -> progressive arcade difficulty
    const nextWave = 1 + Math.floor(this.elapsed / 18)
    if (nextWave > this.wave) {
      this.wave = nextWave
      this.callbacks.onWaveUp?.(this.wave)
    }

    // 1. Update both player ships from dual-pinch (each pinch grabs & steers its own ship)
    const pinchAnchors = [pinch.left, pinch.right]
    const fallbackTargets = [fallback?.left ?? null, fallback?.right ?? null]
    const fireInterval = Math.max(0.18, 0.31 - (this.wave - 1) * 0.014)

    for (let i = 0; i < 2; i++) {
      const ship = this.players[i]
      const anchor = pinchAnchors[i]
      const fb = fallbackTargets[i]

      if (anchor.active) {
        const mapped = mapNormalizedPinchToArena(anchor.x, anchor.y)
        ship.targetX = mapped.x
        ship.targetY = mapped.y
        ship.pinchActive = true
      } else if (fb) {
        ship.targetX = clamp(fb.x, -ARENA_HALF_W + 0.35, ARENA_HALF_W - 0.35)
        ship.targetY = clamp(fb.y, -ARENA_HALF_H + 0.3, ARENA_HALF_H - 0.3)
        ship.pinchActive = true
      } else {
        ship.pinchActive = false
      }

      const prevX = ship.x
      const followRate = 1 - Math.exp(-15 * dt)
      ship.x += (ship.targetX - ship.x) * followRate
      ship.y += (ship.targetY - ship.y) * followRate
      const velX = (ship.x - prevX) / dt
      ship.tilt += (clamp(-velX * 0.09, -0.42, 0.42) - ship.tilt) * Math.min(1, dt * 12)

      // Automatic rhythmic laser fire
      ship.fireCooldown -= dt
      if (ship.fireCooldown <= 0) {
        ship.fireCooldown = fireInterval
        this.spawnPlayerBullet(ship.x, ship.y + 0.34, ship.colorR, ship.colorG, ship.colorB)
        this.callbacks.onShoot?.()
      }
    }

    // 2. Spawn incoming enemy ships with progressive cadence & archetypes
    this.spawnTimer -= dt
    if (this.spawnTimer <= 0) {
      this.spawnEnemy()
      const baseInterval =
        Math.max(0.36, 1.32 - (this.wave - 1) * 0.13) * (1 - this.difficultyBoost * 0.18)
      this.spawnTimer = baseInterval * (0.8 + this.nextRand() * 0.4)
    }

    // 3. Advance player bullets
    for (const b of this.playerBullets) {
      if (!b.active) continue
      b.x += b.vx * dt
      b.y += b.vy * dt
      if (b.y > ARENA_HALF_H + 0.7 || Math.abs(b.x) > ARENA_HALF_W + 0.9) {
        b.active = false
      }
    }

    // 4. Advance enemy bullets & check player hits
    for (const b of this.enemyBullets) {
      if (!b.active) continue
      b.x += b.vx * dt
      b.y += b.vy * dt
      if (b.y < -ARENA_HALF_H - 0.8 || Math.abs(b.x) > ARENA_HALF_W + 0.9) {
        b.active = false
        continue
      }
      if (this.invulnerableTimer <= 0) {
        for (const ship of this.players) {
          if (Math.hypot(b.x - ship.x, b.y - ship.y) < 0.34) {
            b.active = false
            this.damagePlayer()
            break
          }
        }
      }
    }

    // 5. Advance enemies (assembling -> active -> exploding -> dormant/re-assemble)
    for (let slotIdx = 0; slotIdx < this.enemies.length; slotIdx++) {
      const e = this.enemies[slotIdx]
      if (e.state === 'dormant') continue

      if (e.hitFlash > 0) {
        e.hitFlash = Math.max(0, e.hitFlash - dt * 5.5)
      }

      if (e.state === 'exploding') {
        e.stateTimer += dt
        if (e.stateTimer >= 0.9) {
          e.state = 'dormant'
          e.stateTimer = 0
        }
        continue
      }

      if (e.state === 'assembling') {
        e.stateTimer += dt
        e.y += e.vy * dt * 0.65
        if (e.stateTimer >= 0.58) {
          e.state = 'active'
          e.stateTimer = 0
        }
      } else {
        e.stateTimer += dt
        e.y += e.vy * dt
        if (e.kind === 'interceptor') {
          e.x = clamp(
            e.baseX + Math.sin(this.elapsed * 3.1 + e.phaseOffset) * 1.05,
            -ARENA_HALF_W + 0.4,
            ARENA_HALF_W - 0.4,
          )
        } else {
          e.x = clamp(e.x + e.vx * dt, -ARENA_HALF_W + 0.45, ARENA_HALF_W - 0.45)
        }

        // Cruisers (and high-wave interceptors) fire plasma orbs
        if (e.kind === 'cruiser' || (e.kind === 'interceptor' && this.wave >= 4)) {
          e.fireCooldown -= dt
          if (e.fireCooldown <= 0 && e.y > -0.5 && e.y < ARENA_HALF_H - 0.2) {
            e.fireCooldown = Math.max(1.25, 2.5 - this.wave * 0.14)
            const targetShip = this.players[this.nextRand() < 0.5 ? 0 : 1]
            const dx = targetShip.x - e.x
            const dy = targetShip.y - e.y
            const len = Math.max(0.001, Math.hypot(dx, dy))
            const speed = 2.15 + Math.min(1.4, this.wave * 0.14)
            this.spawnEnemyBullet(e.x, e.y - 0.24, (dx / len) * speed, (dy / len) * speed)
          }
        }
      }

      // Check player bullet collisions against assembling/active enemies
      for (const b of this.playerBullets) {
        if (!b.active) continue
        if (Math.hypot(b.x - e.x, b.y - e.y) < e.radius + 0.14) {
          b.active = false
          e.hp -= 1
          e.hitFlash = 1
          if (e.hp <= 0) {
            this.explodeEnemy(slotIdx)
            break
          } else {
            this.callbacks.onEnemyHit?.()
          }
        }
      }

      if (e.state !== 'active' && e.state !== 'assembling') continue

      // Check enemy collision with player ships
      let hitPlayer = false
      if (this.invulnerableTimer <= 0) {
        for (const ship of this.players) {
          if (Math.hypot(e.x - ship.x, e.y - ship.y) < e.radius + 0.28) {
            this.explodeEnemy(slotIdx, false)
            this.damagePlayer()
            hitPlayer = true
            break
          }
        }
      }

      if (hitPlayer) continue

      // Enemy escaped past the bottom edge -> recycle into dormant dust
      if (e.y < -ARENA_HALF_H - 0.75) {
        e.state = 'dormant'
        e.stateTimer = 0
      }
    }
  }

  private spawnPlayerBullet(x: number, y: number, r: number, g: number, b: number): void {
    for (const bullet of this.playerBullets) {
      if (!bullet.active) {
        bullet.active = true
        bullet.x = x
        bullet.y = y
        bullet.vx = 0
        bullet.vy = 6.9
        bullet.colorR = r
        bullet.colorG = g
        bullet.colorB = b
        return
      }
    }
  }

  private spawnEnemyBullet(x: number, y: number, vx: number, vy: number): void {
    for (const bullet of this.enemyBullets) {
      if (!bullet.active) {
        bullet.active = true
        bullet.x = x
        bullet.y = y
        bullet.vx = vx
        bullet.vy = vy
        bullet.colorR = 1.0
        bullet.colorG = 0.28
        bullet.colorB = 0.75
        return
      }
    }
  }

  private spawnEnemy(): void {
    // Prefer dormant slots, or recycle the oldest finished explosion so scattered points reform cleanly!
    let chosenIdx = -1
    for (let i = 0; i < this.enemies.length; i++) {
      if (this.enemies[i].state === 'dormant') {
        chosenIdx = i
        break
      }
    }
    if (chosenIdx === -1) return

    const roll = this.nextRand()
    let kind: EnemyKind = 'scout'
    if (this.wave >= 3 && roll > 0.76) {
      kind = 'cruiser'
    } else if (this.wave >= 2 && roll > 0.44) {
      kind = 'interceptor'
    }

    const e = this.enemies[chosenIdx]
    const speedScale = 1 + (this.wave - 1) * 0.14
    const spawnX = (this.nextRand() * 2 - 1) * (ARENA_HALF_W - 0.75)

    e.state = 'assembling'
    e.kind = kind
    e.x = spawnX
    e.baseX = spawnX
    e.y = ARENA_HALF_H + 0.15
    e.stateTimer = 0
    e.hitFlash = 0
    e.phaseOffset = this.nextRand() * Math.PI * 2

    if (kind === 'scout') {
      e.vx = (this.nextRand() - 0.5) * 0.45
      e.vy = -(1.15 + this.nextRand() * 0.35) * speedScale
      e.maxHp = this.wave >= 5 ? 2 : 1
      e.hp = e.maxHp
      e.radius = 0.3
      e.points = 100
      e.colorR = 1.0
      e.colorG = 0.18
      e.colorB = 0.36
    } else if (kind === 'interceptor') {
      e.vx = 0
      e.vy = -(0.95 + this.nextRand() * 0.25) * speedScale
      e.maxHp = 2 + Math.floor(this.wave / 4)
      e.hp = e.maxHp
      e.radius = 0.36
      e.points = 220
      e.fireCooldown = 1.8
      e.colorR = 1.0
      e.colorG = 0.7
      e.colorB = 0.16
    } else {
      e.vx = (this.nextRand() - 0.5) * 0.28
      e.vy = -(0.58 + this.nextRand() * 0.15) * speedScale
      e.maxHp = 5 + Math.floor(this.wave / 2)
      e.hp = e.maxHp
      e.radius = 0.46
      e.points = 450
      e.fireCooldown = 1.1
      e.colorR = 0.78
      e.colorG = 0.36
      e.colorB = 1.0
    }
  }

  private explodeEnemy(slotIdx: number, awardScore = true): void {
    const e = this.enemies[slotIdx]
    e.state = 'exploding'
    e.stateTimer = 0

    if (awardScore) {
      this.score += e.points
      this.shipsDestroyed += 1
    }

    // Impart outward radial explosion velocities to this enemy's exact 400 particles
    const baseIdx = ENEMIES_START + slotIdx * ENEMY_PARTICLES
    for (let j = 0; j < ENEMY_PARTICLES; j++) {
      const p3 = (baseIdx + j) * 3
      const dx = this.simPos[p3] - e.x
      const dy = this.simPos[p3 + 1] - e.y
      const dz = this.simPos[p3 + 2]
      const dist = Math.max(0.03, Math.hypot(dx, dy, dz))
      const burst = (1.6 + this.nextRand() * 3.4) * (e.kind === 'cruiser' ? 1.3 : 1.0)
      this.simVel[p3] = (dx / dist) * burst + (this.nextRand() - 0.5) * 1.1
      this.simVel[p3 + 1] = (dy / dist) * burst + (this.nextRand() - 0.5) * 1.1
      this.simVel[p3 + 2] = (dz / dist) * burst * 0.65 + (this.nextRand() - 0.5) * 0.9
    }

    if (awardScore) {
      this.callbacks.onEnemyDestroyed?.(e.kind === 'cruiser')
    }
  }

  private damagePlayer(): void {
    this.lives = Math.max(0, this.lives - 1)
    this.invulnerableTimer = 1.25
    this.screenShake = 1.0
    this.callbacks.onPlayerHit?.()
    if (this.lives <= 0) {
      this.triggerGameOver()
    }
  }

  private renderPlayingParticles(
    dt: number,
    outPos: Float32Array,
    outCol: Float32Array,
    outMeta: Float32Array,
  ): void {
    const shakeX = this.screenShake > 0 ? Math.sin(this.elapsed * 65) * 0.11 * this.screenShake : 0
    const shakeY = this.screenShake > 0 ? Math.cos(this.elapsed * 58) * 0.09 * this.screenShake : 0
    const invulnFlicker =
      this.invulnerableTimer > 0 && Math.floor(this.elapsed * 16) % 2 === 0 ? 0.45 : 1.0

    // 1. Both Player Ships (600 particles each)
    const playerSpring = 1 - Math.exp(-16 * dt)
    for (let s = 0; s < 2; s++) {
      const ship = this.players[s]
      const bp = this.playerBlueprints[s]
      const start = s === 0 ? PLAYER1_START : PLAYER2_START
      const cosT = Math.cos(ship.tilt)
      const sinT = Math.sin(ship.tilt)
      const glowBoost = ship.pinchActive ? 1.18 : 0.86

      for (let j = 0; j < PLAYER_SHIP_PARTICLES; j++) {
        const idx = start + j
        const p3 = idx * 3
        const p2 = idx * 2
        const ox = bp.offsets[j * 3]
        const oy = bp.offsets[j * 3 + 1]
        const oz = bp.offsets[j * 3 + 2]
        const role = bp.roles[j]

        // Bank wing slightly in 3D when strafing
        const rx = ox * cosT - oz * sinT
        const rz = ox * sinT + oz * cosT
        const thrusterJitter =
          role === 2 ? -Math.abs(Math.sin(this.elapsed * 32 + j * 1.7)) * 0.14 : 0

        const tx = ship.x + rx
        const ty = ship.y + oy + thrusterJitter
        const tz = 0.25 + rz

        this.simPos[p3] += (tx - this.simPos[p3]) * playerSpring
        this.simPos[p3 + 1] += (ty - this.simPos[p3 + 1]) * playerSpring
        this.simPos[p3 + 2] += (tz - this.simPos[p3 + 2]) * playerSpring

        outPos[p3] = this.simPos[p3] + shakeX
        outPos[p3 + 1] = this.simPos[p3 + 1] + shakeY
        outPos[p3 + 2] = this.simPos[p3 + 2]

        if (role === 1) {
          // Crisp luminous white cockpit
          outCol[p3] = 1.25 * invulnFlicker
          outCol[p3 + 1] = 1.25 * invulnFlicker
          outCol[p3 + 2] = 1.3 * invulnFlicker
          outMeta[p2] = 1.15
          outMeta[p2 + 1] = 0.96
        } else if (role === 2) {
          // Hot plasma ion thruster
          outCol[p3] = 1.15
          outCol[p3 + 1] = 0.75 + s * 0.2
          outCol[p3 + 2] = 1.25
          outMeta[p2] = 0.95
          outMeta[p2 + 1] = 0.82
        } else {
          outCol[p3] = ship.colorR * glowBoost * invulnFlicker
          outCol[p3 + 1] = ship.colorG * glowBoost * invulnFlicker
          outCol[p3 + 2] = ship.colorB * glowBoost * invulnFlicker
          outMeta[p2] = ship.pinchActive ? 1.08 : 0.92
          outMeta[p2 + 1] = 0.9
        }
      }
    }

    // 2. 20 Enemy Ship Slots (400 particles each: dormant dust -> assembling -> active -> exploding -> re-assembling!)
    const assembleSpring = 1 - Math.exp(-9.5 * dt)
    const activeSpring = 1 - Math.exp(-15 * dt)
    const drag = Math.exp(-2.6 * dt)

    for (let slot = 0; slot < MAX_ENEMIES; slot++) {
      const e = this.enemies[slot]
      const baseIdx = ENEMIES_START + slot * ENEMY_PARTICLES
      const bp = this.enemyBlueprints[e.kind]

      if (e.state === 'exploding') {
        const fade = Math.max(0, 1 - e.stateTimer / 0.9)
        const whiteFlash = Math.max(0, 1 - e.stateTimer * 5.2)
        for (let j = 0; j < ENEMY_PARTICLES; j++) {
          const idx = baseIdx + j
          const p3 = idx * 3
          const p2 = idx * 2

          this.simVel[p3] *= drag
          this.simVel[p3 + 1] *= drag
          this.simVel[p3 + 2] *= drag
          this.simPos[p3] += this.simVel[p3] * dt
          this.simPos[p3 + 1] += this.simVel[p3 + 1] * dt
          this.simPos[p3 + 2] += this.simVel[p3 + 2] * dt

          outPos[p3] = this.simPos[p3] + shakeX
          outPos[p3 + 1] = this.simPos[p3 + 1] + shakeY
          outPos[p3 + 2] = this.simPos[p3 + 2]

          outCol[p3] = e.colorR + (1.4 - e.colorR) * whiteFlash
          outCol[p3 + 1] = e.colorG + (1.35 - e.colorG) * whiteFlash
          outCol[p3 + 2] = e.colorB + (1.3 - e.colorB) * whiteFlash
          outMeta[p2] = 0.7 + fade * 0.95
          outMeta[p2 + 1] = 0.22 + fade * 0.75
        }
        continue
      }

      if (e.state === 'dormant') {
        // Scattered particles gently drift upward as faint cosmic dust, waiting to re-assemble into the next ship!
        const driftPull = 1 - Math.exp(-1.5 * dt)
        for (let j = 0; j < ENEMY_PARTICLES; j++) {
          const idx = baseIdx + j
          const p3 = idx * 3
          const p2 = idx * 2
          const angle = slot * 0.63 + j * 0.17 + this.elapsed * 0.25
          const tx = Math.cos(angle) * (2.6 + (j % 17) * 0.14)
          const ty = ARENA_HALF_H + 0.55 + Math.sin(angle * 1.3) * 0.55
          const tz = -1.3 - (j % 9) * 0.18

          this.simPos[p3] += (tx - this.simPos[p3]) * driftPull
          this.simPos[p3 + 1] += (ty - this.simPos[p3 + 1]) * driftPull
          this.simPos[p3 + 2] += (tz - this.simPos[p3 + 2]) * driftPull

          outPos[p3] = this.simPos[p3]
          outPos[p3 + 1] = this.simPos[p3 + 1]
          outPos[p3 + 2] = this.simPos[p3 + 2]
          outCol[p3] = 0.52
          outCol[p3 + 1] = 0.58
          outCol[p3 + 2] = 0.78
          outMeta[p2] = 0.48
          outMeta[p2 + 1] = 0.16
        }
        continue
      }

      // Assembling or Active enemy ship!
      const spring = e.state === 'assembling' ? assembleSpring : activeSpring
      const damageRatio = 1 - e.hp / Math.max(1, e.maxHp)
      const damageJitter = damageRatio * 0.08
      const flash = e.hitFlash

      for (let j = 0; j < ENEMY_PARTICLES; j++) {
        const idx = baseIdx + j
        const p3 = idx * 3
        const p2 = idx * 2
        const role = bp.roles[j]

        const jitterX = damageJitter > 0 ? Math.sin(this.elapsed * 26 + j) * damageJitter : 0
        const jitterY = damageJitter > 0 ? Math.cos(this.elapsed * 23 + j * 1.3) * damageJitter : 0
        const tx = e.x + bp.offsets[j * 3] + jitterX
        const ty = e.y + bp.offsets[j * 3 + 1] + jitterY
        const tz = 0.15 + bp.offsets[j * 3 + 2]

        this.simPos[p3] += (tx - this.simPos[p3]) * spring
        this.simPos[p3 + 1] += (ty - this.simPos[p3 + 1]) * spring
        this.simPos[p3 + 2] += (tz - this.simPos[p3 + 2]) * spring

        outPos[p3] = this.simPos[p3] + shakeX
        outPos[p3 + 1] = this.simPos[p3 + 1] + shakeY
        outPos[p3 + 2] = this.simPos[p3 + 2]

        if (role === 1) {
          outCol[p3] = 1.25
          outCol[p3 + 1] = 0.92 + flash * 0.35
          outCol[p3 + 2] = 0.95 + flash * 0.35
          outMeta[p2] = 1.18
          outMeta[p2 + 1] = 0.95
        } else {
          outCol[p3] = e.colorR + (1.35 - e.colorR) * flash
          outCol[p3 + 1] = e.colorG + (1.35 - e.colorG) * flash
          outCol[p3 + 2] = e.colorB + (1.35 - e.colorB) * flash
          outMeta[p2] = e.state === 'assembling' ? 0.92 : 1.05
          outMeta[p2 + 1] = e.state === 'assembling' ? 0.78 : 0.92
        }
      }
    }

    // 3. Player Laser Bolts (40 x 24 particles)
    for (let i = 0; i < MAX_PLAYER_BULLETS; i++) {
      const b = this.playerBullets[i]
      const baseIdx = PLAYER_BULLETS_START + i * PLAYER_BULLET_PARTICLES
      for (let j = 0; j < PLAYER_BULLET_PARTICLES; j++) {
        const idx = baseIdx + j
        const p3 = idx * 3
        const p2 = idx * 2
        if (!b.active) {
          outPos[p3] = 0
          outPos[p3 + 1] = 8.5
          outPos[p3 + 2] = -4
          outMeta[p2] = 0.01
          outMeta[p2 + 1] = 0
          continue
        }
        const t = j / PLAYER_BULLET_PARTICLES
        const px = b.x + Math.sin(j * 2.1 + this.elapsed * 20) * 0.018 * (1 - t)
        const py = b.y - t * 0.34
        const pz = 0.25
        this.simPos[p3] = px
        this.simPos[p3 + 1] = py
        this.simPos[p3 + 2] = pz
        outPos[p3] = px + shakeX
        outPos[p3 + 1] = py + shakeY
        outPos[p3 + 2] = pz
        outCol[p3] = b.colorR + (1.3 - b.colorR) * (1 - t)
        outCol[p3 + 1] = b.colorG + (1.3 - b.colorG) * (1 - t)
        outCol[p3 + 2] = b.colorB + (1.3 - b.colorB) * (1 - t)
        outMeta[p2] = 1.15 - t * 0.55
        outMeta[p2 + 1] = 0.95 - t * 0.6
      }
    }

    // 4. Enemy Plasma Orbs (24 x 28 particles)
    for (let i = 0; i < MAX_ENEMY_BULLETS; i++) {
      const b = this.enemyBullets[i]
      const baseIdx = ENEMY_BULLETS_START + i * ENEMY_BULLET_PARTICLES
      for (let j = 0; j < ENEMY_BULLET_PARTICLES; j++) {
        const idx = baseIdx + j
        const p3 = idx * 3
        const p2 = idx * 2
        if (!b.active) {
          outPos[p3] = 0
          outPos[p3 + 1] = -8.5
          outPos[p3 + 2] = -4
          outMeta[p2] = 0.01
          outMeta[p2 + 1] = 0
          continue
        }
        const ang = (j / ENEMY_BULLET_PARTICLES) * Math.PI * 2 + this.elapsed * 8
        const rad = (j % 3 === 0 ? 0.03 : 0.095)
        const px = b.x + Math.cos(ang) * rad
        const py = b.y + Math.sin(ang) * rad
        const pz = 0.24
        this.simPos[p3] = px
        this.simPos[p3 + 1] = py
        this.simPos[p3 + 2] = pz
        outPos[p3] = px + shakeX
        outPos[p3 + 1] = py + shakeY
        outPos[p3 + 2] = pz
        outCol[p3] = 1.25
        outCol[p3 + 1] = 0.34
        outCol[p3 + 2] = 0.85
        outMeta[p2] = 1.1
        outMeta[p2 + 1] = 0.94
      }
    }

    // 5. High-Speed Parallax Starfield + Subtle Arena Edge Markers
    const speedBoost = 1 + (this.wave - 1) * 0.16
    const spanY = (ARENA_HALF_H + 0.9) * 2
    for (let j = 0; j < STARFIELD_COUNT; j++) {
      const idx = STARFIELD_START + j
      const p3 = idx * 3
      const p2 = idx * 2

      const sx = this.starSeeds[j * 4]
      const sy0 = this.starSeeds[j * 4 + 1]
      const sz = this.starSeeds[j * 4 + 2]
      const spd = this.starSeeds[j * 4 + 3]

      const wrappedY =
        ARENA_HALF_H + 0.9 - (((ARENA_HALF_H + 0.9 - sy0 + this.elapsed * spd * speedBoost) % spanY + spanY) % spanY)

      this.simPos[p3] = sx
      this.simPos[p3 + 1] = wrappedY
      this.simPos[p3 + 2] = sz

      outPos[p3] = sx
      outPos[p3 + 1] = wrappedY
      outPos[p3 + 2] = sz

      const bright = 0.35 + (spd / 2.55) * 0.55
      outCol[p3] = bright * 0.82
      outCol[p3 + 1] = bright * 0.9
      outCol[p3 + 2] = bright * 1.12
      outMeta[p2] = 0.42 + (spd / 2.55) * 0.42
      outMeta[p2 + 1] = 0.24 + (spd / 2.55) * 0.32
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
    // Gentle inward swirl as uGameBlend eases smoothly back to 0 (Sera's cloud)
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

      // Shift smoothly toward pure stellar white as particles rejoin Sera
      outCol[p3] += (1.0 - outCol[p3]) * pull
      outCol[p3 + 1] += (1.0 - outCol[p3 + 1]) * pull
      outCol[p3 + 2] += (1.0 - outCol[p3 + 2]) * pull
      outMeta[p2] = 0.9
      outMeta[p2 + 1] = 0.8
    }
  }
}
