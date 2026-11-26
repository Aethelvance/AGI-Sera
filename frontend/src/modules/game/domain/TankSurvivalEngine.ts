import { IDLE_TANK_CONTROL } from '../../vision/domain/HandGesture'
import type { GameHudSnapshot, GameOverSummary, GamePhase } from './LeaderboardTypes'
import { buildScoreParticleTargets } from './ScoreDigitCloud'
import type { GameEngineCallbacks, GameFrameInput, SwarmMiniGame } from './SwarmMiniGame'
import { TOTAL_GAME_PARTICLES } from './SwarmGameEngine'

const GRID_COLS = 13
const GRID_ROWS = 9
const GRID_CELLS = GRID_COLS * GRID_ROWS
const TILE_SIZE = 0.56
const ARENA_W = GRID_COLS * TILE_SIZE // 7.28
const ARENA_H = GRID_ROWS * TILE_SIZE // 5.04
const HALF_W = ARENA_W * 0.5 // 3.64
const HALF_H = ARENA_H * 0.5 // 2.52
const CORE_COL = 6
const CORE_ROW = 8

// Zero-allocation 14,000-particle partition
const PLAYER_PARTICLES = 850
const PLAYER_START = 0

const CORE_PARTICLES = 800
const CORE_START = PLAYER_START + PLAYER_PARTICLES // 850

const MAX_ENEMIES = 8
const ENEMY_PARTICLES = 550
const ENEMIES_START = CORE_START + CORE_PARTICLES // 1650

const MAX_WALLS = 40
const WALL_PARTICLES = 125
const WALLS_START = ENEMIES_START + MAX_ENEMIES * ENEMY_PARTICLES // 6050

const MAX_SHELLS = 36
const SHELL_PARTICLES = 28
const SHELLS_START = WALLS_START + MAX_WALLS * WALL_PARTICLES // 11050

const POWERUP_PARTICLES = 140
const POWERUP_START = SHELLS_START + MAX_SHELLS * SHELL_PARTICLES // 12058

const MOVE_RETICLE_PARTICLES = 70
const MOVE_RETICLE_START = POWERUP_START + POWERUP_PARTICLES // 12198

const AIM_RETICLE_PARTICLES = 70
const AIM_RETICLE_START = MOVE_RETICLE_START + MOVE_RETICLE_PARTICLES // 12268

const BORDER_START = AIM_RETICLE_START + AIM_RETICLE_PARTICLES // 12338
const BORDER_COUNT = TOTAL_GAME_PARTICLES - BORDER_START // 1662

const MAX_SHIELDS = 4
const MAX_BURST_AMMO = 6
const AUTO_FIRE_INTERVAL = 0.58
const TURBO_AUTO_FIRE_INTERVAL = 0.36
const BURST_SHOT_INTERVAL = 0.085
const BASE_RELOAD_SECONDS = 1.75
const TURBO_RELOAD_SECONDS = 0.9
const TANK_HALF = 0.215
const SCORE_REVEAL_SECONDS = 4.6
const RETURN_TO_CLOUD_SECONDS = 1.15

type CardinalDir = 0 | 1 | 2 | 3 // 0=Up, 1=Right, 2=Down, 3=Left
type WallKind = 'brick' | 'steel'
type WallState = 'intact' | 'crumbling' | 'destroyed'
type EnemyTankKind = 'scout' | 'assault' | 'heavy'
type EnemyState = 'dormant' | 'assembling' | 'active' | 'exploding'
type PowerUpKind = 'repair' | 'turbo'

const DIR_DC: readonly number[] = [0, 1, 0, -1]
const DIR_DR: readonly number[] = [-1, 0, 1, 0]
const DIR_DX: readonly number[] = [0, 1, 0, -1]
const DIR_DY: readonly number[] = [1, 0, -1, 0]
const DIR_ANGLE: readonly number[] = [0, -Math.PI / 2, Math.PI, Math.PI / 2]

interface TankBlueprint {
  readonly offsets: Float32Array
  readonly roles: Uint8Array // 0 = hull, 1 = turret/barrel, 2 = tracks
  readonly count: number
}

interface WallSlot {
  col: number
  row: number
  x: number
  y: number
  kind: WallKind
  isBunker: boolean
  state: WallState
  stateTimer: number
  hp: number
}

interface EnemyTank {
  state: EnemyState
  kind: EnemyTankKind
  x: number
  y: number
  dir: CardinalDir
  hp: number
  maxHp: number
  speed: number
  points: number
  stateTimer: number
  turnTimer: number
  fireCooldown: number
  hitFlash: number
  colorR: number
  colorG: number
  colorB: number
}

interface Shell {
  active: boolean
  fromPlayer: boolean
  x: number
  y: number
  vx: number
  vy: number
  colorR: number
  colorG: number
  colorB: number
}

interface PowerUp {
  active: boolean
  kind: PowerUpKind
  x: number
  y: number
  ttl: number
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

function tileCenterX(col: number): number {
  return -HALF_W + (col + 0.5) * TILE_SIZE
}

function tileCenterY(row: number): number {
  return HALF_H - (row + 0.5) * TILE_SIZE
}

function worldToCol(x: number): number {
  return clamp(Math.floor((x + HALF_W) / TILE_SIZE), 0, GRID_COLS - 1)
}

function worldToRow(y: number): number {
  return clamp(Math.floor((HALF_H - y) / TILE_SIZE), 0, GRID_ROWS - 1)
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state |= 0
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function buildTankBlueprint(count: number, seed: number): TankBlueprint {
  const rand = mulberry32(seed)
  const offsets = new Float32Array(count * 3)
  const roles = new Uint8Array(count)

  for (let i = 0; i < count; i++) {
    const u = i / count
    let x = 0
    let y = 0
    let z = 0
    let role = 0

    if (u < 0.32) {
      const side = rand() < 0.5 ? -1 : 1
      x = side * (0.165 + (rand() - 0.5) * 0.065)
      y = (rand() - 0.5) * 0.4
      z = (rand() - 0.5) * 0.06
      role = 2
    } else if (u < 0.68) {
      x = (rand() - 0.5) * 0.27
      y = (rand() - 0.5) * 0.34
      z = 0.03 + (rand() - 0.5) * 0.06
      role = 0
    } else if (u < 0.84) {
      const a = rand() * Math.PI * 2
      const r = Math.sqrt(rand()) * 0.095
      x = Math.cos(a) * r
      y = Math.sin(a) * r
      z = 0.09 + (rand() - 0.5) * 0.04
      role = 1
    } else {
      x = (rand() - 0.5) * 0.042
      y = 0.07 + rand() * 0.25
      z = 0.1 + (rand() - 0.5) * 0.03
      role = 1
    }

    offsets[i * 3] = x
    offsets[i * 3 + 1] = y
    offsets[i * 3 + 2] = z
    roles[i] = role
  }

  return { offsets, roles, count }
}

const ARENA_WALL_LAYOUT: ReadonlyArray<{ col: number; row: number; kind: WallKind; bunker?: boolean }> = [
  // Protective U-shaped brick bunker around Sera's Core at (6, 8)
  { col: 5, row: 8, kind: 'brick', bunker: true },
  { col: 5, row: 7, kind: 'brick', bunker: true },
  { col: 6, row: 7, kind: 'brick', bunker: true },
  { col: 7, row: 7, kind: 'brick', bunker: true },
  { col: 7, row: 8, kind: 'brick', bunker: true },

  // Upper tactical brick columns
  { col: 2, row: 1, kind: 'brick' },
  { col: 2, row: 2, kind: 'brick' },
  { col: 4, row: 1, kind: 'brick' },
  { col: 4, row: 2, kind: 'brick' },
  { col: 8, row: 1, kind: 'brick' },
  { col: 8, row: 2, kind: 'brick' },
  { col: 10, row: 1, kind: 'brick' },
  { col: 10, row: 2, kind: 'brick' },

  // Central indestructible steel fortresses
  { col: 3, row: 4, kind: 'steel' },
  { col: 9, row: 4, kind: 'steel' },
  { col: 6, row: 3, kind: 'steel' },
  { col: 0, row: 4, kind: 'steel' },
  { col: 12, row: 4, kind: 'steel' },

  // Midfield destructible brick barriers
  { col: 1, row: 4, kind: 'brick' },
  { col: 2, row: 4, kind: 'brick' },
  { col: 5, row: 4, kind: 'brick' },
  { col: 7, row: 4, kind: 'brick' },
  { col: 10, row: 4, kind: 'brick' },
  { col: 11, row: 4, kind: 'brick' },

  // Lower flank cover walls (leaving clean vertical highways at cols 4 & 8 beside the bunker)
  { col: 2, row: 6, kind: 'brick' },
  { col: 3, row: 6, kind: 'brick' },
  { col: 9, row: 6, kind: 'brick' },
  { col: 10, row: 6, kind: 'brick' },
  { col: 1, row: 7, kind: 'brick' },
  { col: 11, row: 7, kind: 'brick' },
  { col: 3, row: 8, kind: 'brick' },
  { col: 9, row: 8, kind: 'brick' },
]

/**
 * Pure 14,000-particle Tank 1990 Survival ("Defiende el Núcleo") domain engine:
 * - Pinch hand drives the tank smoothly along strict cardinal grid corridors via zero-alloc BFS
 *   pathfinding (never attempts diagonals or snags on brick corners).
 * - Other hand open aims the independent 360-degree turret; closing it into a Fist fires a
 *   rapid 6-projectile burst followed by a reload window during which you can still drive & aim!
 */
export class TankSurvivalEngine implements SwarmMiniGame {
  readonly gameId = 'tank_1990' as const

  private readonly particleCount: number
  private readonly playerBp: TankBlueprint
  private readonly enemyBp: TankBlueprint

  private readonly simPos: Float32Array
  private readonly simVel: Float32Array
  private readonly scorePos: Float32Array
  private readonly scoreCol: Float32Array
  private readonly scoreMeta: Float32Array
  private readonly wallLocalOffsets: Float32Array

  // Zero-allocation BFS buffers over the 13x9 arena grid
  private readonly bfsQueue = new Int16Array(GRID_CELLS)
  private readonly bfsParent = new Int16Array(GRID_CELLS)
  private readonly bfsVisited = new Uint8Array(GRID_CELLS)
  private readonly blockedGrid = new Uint8Array(GRID_CELLS)

  private phase: GamePhase = 'idle'
  private playerName = ''
  private topScore = 0
  private score = 0
  private wave = 1
  private lives = MAX_SHIELDS
  private tanksDestroyed = 0
  private elapsed = 0
  private phaseTimer = 0
  private spawnTimer = 0.8
  private difficultyBoost = 0
  private screenShake = 0
  private rngState = 1990
  private finishedSummary: GameOverSummary | null = null

  // Grid-locked player tank navigation state (guaranteed strictly orthogonal movement!)
  private curCol = 4
  private curRow = 8
  private stepCol = 4
  private stepRow = 8
  private stepProgress = 1
  private playerX = tileCenterX(4)
  private playerY = tileCenterY(8)
  private chassisDir: CardinalDir = 0

  // Independent turret & steady auto-fire + 6-shot siege burst + reload state
  private turretAngle = 0 // 0 = +Y (Up), standard counter-clockwise radians
  private autoFireCooldown = 0.35
  private ammo = MAX_BURST_AMMO
  private burstRemaining = 0
  private burstShotTimer = 0
  private reloadTimer = 0
  private playerRecoil = 0
  private playerInvulnTimer = 0
  private playerTurboTimer = 0
  private reloadReadyFlash = 0

  // Hand reticle states
  private moveHandActive = false
  private moveWorldX = tileCenterX(4)
  private moveWorldY = tileCenterY(8)
  private aimHandActive = false
  private aimWorldX = tileCenterX(6)
  private aimWorldY = tileCenterY(3)
  private aimBurstFist = false

  private coreX = tileCenterX(CORE_COL)
  private coreY = tileCenterY(CORE_ROW)
  private coreHitFlash = 0

  private readonly walls: WallSlot[]
  private readonly enemies: EnemyTank[]
  private readonly shells: Shell[]
  private powerUp: PowerUp = { active: false, kind: 'repair', x: 0, y: 0, ttl: 0 }
  private killsSincePowerUp = 0

  private callbacks: GameEngineCallbacks = {}

  constructor(particleCount = TOTAL_GAME_PARTICLES) {
    this.particleCount = particleCount
    this.playerBp = buildTankBlueprint(PLAYER_PARTICLES, 1990)
    this.enemyBp = buildTankBlueprint(ENEMY_PARTICLES, 1991)

    this.simPos = new Float32Array(particleCount * 3)
    this.simVel = new Float32Array(particleCount * 3)
    this.scorePos = new Float32Array(particleCount * 3)
    this.scoreCol = new Float32Array(particleCount * 3)
    this.scoreMeta = new Float32Array(particleCount * 2)

    const rand = mulberry32(909)
    this.wallLocalOffsets = new Float32Array(WALL_PARTICLES * 3)
    for (let j = 0; j < WALL_PARTICLES; j++) {
      const gx = (j % 5) / 4 - 0.5
      const gy = (Math.floor(j / 5) % 5) / 4 - 0.5
      const gz = Math.floor(j / 25) / 4 - 0.5
      this.wallLocalOffsets[j * 3] = gx * (TILE_SIZE * 0.84) + (rand() - 0.5) * 0.03
      this.wallLocalOffsets[j * 3 + 1] = gy * (TILE_SIZE * 0.84) + (rand() - 0.5) * 0.03
      this.wallLocalOffsets[j * 3 + 2] = 0.06 + gz * 0.1
    }

    this.walls = Array.from({ length: MAX_WALLS }, (_, idx) => {
      const spec = ARENA_WALL_LAYOUT[idx]
      if (!spec) {
        return {
          col: 0,
          row: 0,
          x: 0,
          y: 0,
          kind: 'brick',
          isBunker: false,
          state: 'destroyed',
          stateTimer: 0,
          hp: 0,
        }
      }
      return {
        col: spec.col,
        row: spec.row,
        x: tileCenterX(spec.col),
        y: tileCenterY(spec.row),
        kind: spec.kind,
        isBunker: Boolean(spec.bunker),
        state: 'intact',
        stateTimer: 0,
        hp: spec.kind === 'steel' ? 999 : 2,
      }
    })

    this.enemies = Array.from({ length: MAX_ENEMIES }, () => ({
      state: 'dormant',
      kind: 'scout',
      x: 0,
      y: tileCenterY(0),
      dir: 2,
      hp: 1,
      maxHp: 1,
      speed: 1.0,
      points: 100,
      stateTimer: 0,
      turnTimer: 1.5,
      fireCooldown: 1.5,
      hitFlash: 0,
      colorR: 0.8,
      colorG: 0.85,
      colorB: 1,
    }))

    this.shells = Array.from({ length: MAX_SHELLS }, () => ({
      active: false,
      fromPlayer: false,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      colorR: 1,
      colorG: 1,
      colorB: 1,
    }))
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
    if (this.phase === 'playing') return Math.min(1, this.elapsed / 0.85)
    if (this.phase === 'score_reveal') return 1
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
      maxLives: MAX_SHIELDS,
      shipsDestroyed: this.tanksDestroyed,
      topScore: Math.max(this.topScore, this.score),
      leftPinchActive: this.moveHandActive,
      rightPinchActive: this.aimHandActive,
      isNewHighScore: this.score > this.topScore && this.score > 0,
      ammo: this.ammo,
      maxAmmo: MAX_BURST_AMMO,
      reloading: this.reloadTimer > 0,
    }
  }

  getPlayerPosition(): { x: number; y: number; col: number; row: number } {
    return { x: this.playerX, y: this.playerY, col: this.curCol, row: this.curRow }
  }

  start(
    playerName: string,
    currentTopScore = 0,
    seedPositions?: Float32Array,
    difficultyBoost = 0,
  ): void {
    this.difficultyBoost = Math.max(0, Math.min(1, difficultyBoost))
    this.phase = 'playing'
    this.playerName = playerName.trim() || 'Comandante'
    this.topScore = Math.max(0, currentTopScore)
    this.score = 0
    this.wave = 1
    this.lives = MAX_SHIELDS
    this.tanksDestroyed = 0
    this.elapsed = 0
    this.phaseTimer = 0
    this.spawnTimer = 0.75
    this.screenShake = 0
    this.finishedSummary = null

    this.curCol = 4
    this.curRow = 8
    this.stepCol = 4
    this.stepRow = 8
    this.stepProgress = 1
    this.playerX = tileCenterX(4)
    this.playerY = tileCenterY(8)
    this.chassisDir = 0
    this.turretAngle = 0
    this.autoFireCooldown = 0.35

    this.ammo = MAX_BURST_AMMO
    this.burstRemaining = 0
    this.burstShotTimer = 0
    this.reloadTimer = 0
    this.playerRecoil = 0
    this.playerInvulnTimer = 1.4
    this.playerTurboTimer = 0
    this.reloadReadyFlash = 0
    this.moveHandActive = false
    this.aimHandActive = false
    this.aimBurstFist = false
    this.coreHitFlash = 0
    this.powerUp.active = false
    this.killsSincePowerUp = 0

    for (let i = 0; i < MAX_WALLS; i++) {
      const spec = ARENA_WALL_LAYOUT[i]
      const w = this.walls[i]
      if (!spec) {
        w.state = 'destroyed'
        w.hp = 0
      } else {
        w.state = 'intact'
        w.stateTimer = 0
        w.hp = spec.kind === 'steel' ? 999 : 2
      }
    }

    for (const e of this.enemies) {
      e.state = 'dormant'
      e.stateTimer = 0
      e.hitFlash = 0
    }
    for (const s of this.shells) s.active = false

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
      wave: this.wave,
      shipsDestroyed: this.tanksDestroyed,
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

  private rebuildBlockedGrid(): void {
    this.blockedGrid.fill(0)
    // Core tile is solid
    this.blockedGrid[CORE_ROW * GRID_COLS + CORE_COL] = 1
    for (const w of this.walls) {
      if (w.state === 'intact') {
        this.blockedGrid[w.row * GRID_COLS + w.col] = 1
      }
    }
  }

  private findNearestWalkableTile(goalCol: number, goalRow: number): { col: number; row: number } {
    if (this.blockedGrid[goalRow * GRID_COLS + goalCol] === 0) {
      return { col: goalCol, row: goalRow }
    }
    let bestCol = this.curCol
    let bestRow = this.curRow
    let bestDist = 9999
    for (let r = 0; r < GRID_ROWS; r++) {
      for (let c = 0; c < GRID_COLS; c++) {
        if (this.blockedGrid[r * GRID_COLS + c] !== 0) continue
        const d = (c - goalCol) * (c - goalCol) + (r - goalRow) * (r - goalRow)
        if (d < bestDist) {
          bestDist = d
          bestCol = c
          bestRow = r
        }
      }
    }
    return { col: bestCol, row: bestRow }
  }

  /**
   * Zero-allocation BFS on the 13x9 arena grid returning the exact next orthogonal step
   * along the shortest navigable corridor from (startCol, startRow) toward (targetCol, targetRow).
   */
  private computeNextGridStep(
    startCol: number,
    startRow: number,
    rawGoalCol: number,
    rawGoalRow: number,
  ): { col: number; row: number; dir: CardinalDir } | null {
    const target = this.findNearestWalkableTile(rawGoalCol, rawGoalRow)
    const startIdx = startRow * GRID_COLS + startCol
    const goalIdx = target.row * GRID_COLS + target.col
    if (startIdx === goalIdx) return null

    this.bfsVisited.fill(0)
    this.bfsParent.fill(-1)

    let head = 0
    let tail = 0
    this.bfsQueue[tail++] = startIdx
    this.bfsVisited[startIdx] = 1

    let found = false
    while (head < tail) {
      const curr = this.bfsQueue[head++]
      if (curr === goalIdx) {
        found = true
        break
      }
      const cc = curr % GRID_COLS
      const cr = Math.floor(curr / GRID_COLS)

      for (let d = 0; d < 4; d++) {
        const nc = cc + DIR_DC[d]
        const nr = cr + DIR_DR[d]
        if (nc < 0 || nc >= GRID_COLS || nr < 0 || nr >= GRID_ROWS) continue
        const nIdx = nr * GRID_COLS + nc
        if (this.bfsVisited[nIdx] || this.blockedGrid[nIdx]) continue
        this.bfsVisited[nIdx] = 1
        this.bfsParent[nIdx] = curr
        this.bfsQueue[tail++] = nIdx
      }
    }

    if (!found) return null

    // Trace back from goal to the immediate neighbor of startIdx
    let stepIdx = goalIdx
    while (this.bfsParent[stepIdx] !== -1 && this.bfsParent[stepIdx] !== startIdx) {
      stepIdx = this.bfsParent[stepIdx]
    }
    const nextCol = stepIdx % GRID_COLS
    const nextRow = Math.floor(stepIdx / GRID_COLS)
    let dir: CardinalDir = 0
    if (nextCol > startCol) dir = 1
    else if (nextCol < startCol) dir = 3
    else if (nextRow > startRow) dir = 2
    else dir = 0

    return { col: nextCol, row: nextRow, dir }
  }

  private canEnemyOccupy(x: number, y: number, ignoreEnemyIdx: number): boolean {
    if (
      x < -HALF_W + TANK_HALF ||
      x > HALF_W - TANK_HALF ||
      y < -HALF_H + TANK_HALF ||
      y > HALF_H - TANK_HALF
    ) {
      return false
    }
    if (Math.abs(x - this.coreX) < TILE_SIZE * 0.45 + TANK_HALF && Math.abs(y - this.coreY) < TILE_SIZE * 0.45 + TANK_HALF) {
      return false
    }
    const wallHalf = TILE_SIZE * 0.46
    for (const w of this.walls) {
      if (w.state !== 'intact') continue
      if (Math.abs(x - w.x) < wallHalf + TANK_HALF && Math.abs(y - w.y) < wallHalf + TANK_HALF) {
        return false
      }
    }
    if (Math.abs(x - this.playerX) < TANK_HALF * 1.9 && Math.abs(y - this.playerY) < TANK_HALF * 1.9) {
      return false
    }
    for (let i = 0; i < this.enemies.length; i++) {
      if (i === ignoreEnemyIdx) continue
      const e = this.enemies[i]
      if (e.state !== 'active' && e.state !== 'assembling') continue
      if (Math.abs(x - e.x) < TANK_HALF * 1.9 && Math.abs(y - e.y) < TANK_HALF * 1.9) {
        return false
      }
    }
    return true
  }

  private isTileOccupiedByEnemy(col: number, row: number): boolean {
    const tx = tileCenterX(col)
    const ty = tileCenterY(row)
    for (const e of this.enemies) {
      if (e.state !== 'active' && e.state !== 'assembling') continue
      if (Math.abs(e.x - tx) < TILE_SIZE * 0.65 && Math.abs(e.y - ty) < TILE_SIZE * 0.65) {
        return true
      }
    }
    return false
  }

  private stepPlaying(dt: number, input: GameFrameInput): void {
    this.elapsed += dt
    if (this.playerInvulnTimer > 0) this.playerInvulnTimer = Math.max(0, this.playerInvulnTimer - dt)
    if (this.playerTurboTimer > 0) this.playerTurboTimer = Math.max(0, this.playerTurboTimer - dt)
    if (this.playerRecoil > 0) this.playerRecoil = Math.max(0, this.playerRecoil - dt * 6)
    if (this.reloadReadyFlash > 0) this.reloadReadyFlash = Math.max(0, this.reloadReadyFlash - dt * 3)
    if (this.coreHitFlash > 0) this.coreHitFlash = Math.max(0, this.coreHitFlash - dt * 3.5)
    if (this.screenShake > 0) this.screenShake = Math.max(0, this.screenShake - dt * 2.8)

    const nextWave = 1 + Math.floor(this.elapsed / 20)
    if (nextWave > this.wave) {
      this.wave = nextWave
      this.callbacks.onWaveUp?.(this.wave)
    }

    this.rebuildBlockedGrid()
    const tankCtrl = input.tankControl ?? IDLE_TANK_CONTROL

    // 1. Parse Aiming & Fist Siege Anchor FIRST so holding a fist plants the tank in place immediately
    if (tankCtrl.aimActive) {
      const ux = clamp((tankCtrl.aimX - 0.08) / 0.84, 0, 1)
      const uy = clamp((tankCtrl.aimY - 0.08) / 0.84, 0, 1)
      this.aimWorldX = (ux * 2 - 1) * (HALF_W - 0.12)
      this.aimWorldY = (1 - uy * 2) * (HALF_H - 0.12)
      this.aimHandActive = true
      this.aimBurstFist = tankCtrl.burstFist
      const dx = this.aimWorldX - this.playerX
      const dy = this.aimWorldY - this.playerY
      if (Math.hypot(dx, dy) > 0.08) {
        this.turretAngle = Math.atan2(dy, dx) - Math.PI / 2
      }
    } else if (input.fallback?.right) {
      this.aimWorldX = clamp(input.fallback.right.x, -HALF_W + 0.12, HALF_W - 0.12)
      this.aimWorldY = clamp(input.fallback.right.y, -HALF_H + 0.12, HALF_H - 0.12)
      this.aimHandActive = true
      this.aimBurstFist = Boolean(input.fallback.burst)
      const dx = this.aimWorldX - this.playerX
      const dy = this.aimWorldY - this.playerY
      if (Math.hypot(dx, dy) > 0.08) {
        this.turretAngle = Math.atan2(dy, dx) - Math.PI / 2
      }
    } else {
      this.aimHandActive = false
      this.aimBurstFist = Boolean(input.fallback?.burst)
      this.turretAngle = DIR_ANGLE[this.chassisDir]
    }

    // 2. Parse Pinch Movement Target (Hand Pinch OR Keyboard fallback)
    if (tankCtrl.moveActive) {
      const ux = clamp((tankCtrl.moveX - 0.08) / 0.84, 0, 1)
      const uy = clamp((tankCtrl.moveY - 0.08) / 0.84, 0, 1)
      this.moveWorldX = (ux * 2 - 1) * (HALF_W - 0.15)
      this.moveWorldY = (1 - uy * 2) * (HALF_H - 0.15)
      this.moveHandActive = true
    } else if (input.fallback?.left) {
      this.moveWorldX = clamp(input.fallback.left.x, -HALF_W + 0.15, HALF_W - 0.15)
      this.moveWorldY = clamp(input.fallback.left.y, -HALF_H + 0.15, HALF_H - 0.15)
      this.moveHandActive = true
    } else {
      this.moveHandActive = false
    }

    // 3. Smart Grid-Corridor BFS Movement — LOCKED in place while fist is planted as a siege turret!
    const isPlantedTurret = this.aimBurstFist
    const tilesPerSec = 4.35 + (this.playerTurboTimer > 0 ? 0.9 : 0)
    if (!isPlantedTurret) {
      if (this.stepProgress < 1) {
        this.stepProgress = Math.min(1, this.stepProgress + tilesPerSec * dt)
        const sx = tileCenterX(this.curCol)
        const sy = tileCenterY(this.curRow)
        const ex = tileCenterX(this.stepCol)
        const ey = tileCenterY(this.stepRow)
        this.playerX = sx + (ex - sx) * this.stepProgress
        this.playerY = sy + (ey - sy) * this.stepProgress
        if (this.stepProgress >= 1) {
          this.curCol = this.stepCol
          this.curRow = this.stepRow
          this.playerX = ex
          this.playerY = ey
        }
      }

      if (this.stepProgress >= 1 && this.moveHandActive) {
        const goalCol = worldToCol(this.moveWorldX)
        const goalRow = worldToRow(this.moveWorldY)
        const next = this.computeNextGridStep(this.curCol, this.curRow, goalCol, goalRow)
        if (next && !this.isTileOccupiedByEnemy(next.col, next.row)) {
          this.stepCol = next.col
          this.stepRow = next.row
          this.chassisDir = next.dir
          this.stepProgress = 0
        }
      }
    }

    // 4. Dual Fire System:
    //    - Closed Fist plants turret & fires rapid 6-shot burst, then reloads burst
    //    - Outside an active burst, steady slower automatic fire keeps shooting toward turretAngle!
    if (this.reloadTimer > 0) {
      this.reloadTimer = Math.max(0, this.reloadTimer - dt)
      if (this.reloadTimer === 0) {
        this.ammo = MAX_BURST_AMMO
        this.reloadReadyFlash = 1.0
      }
    }

    if (this.burstRemaining === 0 && this.aimBurstFist && this.reloadTimer <= 0 && this.ammo >= MAX_BURST_AMMO) {
      // Closed Fist triggers the rapid 6-projectile siege burst immediately on the same frame!
      this.burstRemaining = MAX_BURST_AMMO
      this.burstShotTimer = 0
    }

    if (this.burstRemaining > 0) {
      this.burstShotTimer -= dt
      if (this.burstShotTimer <= 0) {
        this.burstShotTimer = BURST_SHOT_INTERVAL
        this.burstRemaining -= 1
        this.ammo = Math.max(0, this.ammo - 1)
        const jitter = (this.nextRand() - 0.5) * 0.045
        const shotAngle = this.turretAngle + jitter
        const dirX = -Math.sin(shotAngle)
        const dirY = Math.cos(shotAngle)
        this.spawnAngledShell(
          true,
          this.playerX + dirX * 0.3,
          this.playerY + dirY * 0.3,
          dirX * 6.5,
          dirY * 6.5,
        )
        this.playerRecoil = 1
        this.callbacks.onShoot?.()

        if (this.burstRemaining <= 0) {
          this.ammo = 0
          this.reloadTimer = this.playerTurboTimer > 0 ? TURBO_RELOAD_SECONDS : BASE_RELOAD_SECONDS
          this.autoFireCooldown = 0.42
        }
      }
    } else {
      // Slower steady automatic fire (works while moving or while burst is reloading!)
      this.autoFireCooldown -= dt
      const autoInterval =
        this.playerTurboTimer > 0 ? TURBO_AUTO_FIRE_INTERVAL : AUTO_FIRE_INTERVAL
      if (this.autoFireCooldown <= 0) {
        this.autoFireCooldown = autoInterval
        const dirX = -Math.sin(this.turretAngle)
        const dirY = Math.cos(this.turretAngle)
        this.spawnAngledShell(
          true,
          this.playerX + dirX * 0.3,
          this.playerY + dirY * 0.3,
          dirX * 5.6,
          dirY * 5.6,
        )
        this.playerRecoil = 0.75
        this.callbacks.onShoot?.()
      }
    }

    // 5. Power-up collection & TTL
    if (this.powerUp.active) {
      this.powerUp.ttl -= dt
      if (this.powerUp.ttl <= 0) {
        this.powerUp.active = false
      } else if (Math.hypot(this.playerX - this.powerUp.x, this.playerY - this.powerUp.y) < 0.44) {
        this.collectPowerUp()
      }
    }

    // 6. Crumbling walls timer
    for (const w of this.walls) {
      if (w.state === 'crumbling') {
        w.stateTimer += dt
        if (w.stateTimer >= 0.72) {
          w.state = 'destroyed'
          w.stateTimer = 0
        }
      }
    }

    // 7. Spawn incoming enemy tanks at 3 top gates
    this.spawnTimer -= dt
    if (this.spawnTimer <= 0) {
      this.spawnEnemyTank()
      const baseCd = Math.max(1.15, 3.2 - (this.wave - 1) * 0.28) * (1 - this.difficultyBoost * 0.18)
      this.spawnTimer = baseCd * (0.85 + this.nextRand() * 0.3)
    }

    // 8. Advance enemy tanks
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i]
      if (e.state === 'dormant') continue
      if (e.hitFlash > 0) e.hitFlash = Math.max(0, e.hitFlash - dt * 5)

      if (e.state === 'exploding') {
        e.stateTimer += dt
        if (e.stateTimer >= 0.85) {
          e.state = 'dormant'
          e.stateTimer = 0
        }
        continue
      }

      if (e.state === 'assembling') {
        e.stateTimer += dt
        if (e.stateTimer >= 0.65) {
          e.state = 'active'
          e.stateTimer = 0
        }
        continue
      }

      e.turnTimer -= dt
      const moveStep = e.speed * dt
      const nx = e.x + DIR_DX[e.dir] * moveStep
      const ny = e.y + DIR_DY[e.dir] * moveStep
      if (this.canEnemyOccupy(nx, ny, i)) {
        e.x = nx
        e.y = ny
      } else {
        e.turnTimer = 0
      }

      if (e.turnTimer <= 0) {
        e.turnTimer = 1.1 + this.nextRand() * 1.6
        e.dir = this.pickEnemyDirection(e)
      }

      e.fireCooldown -= dt
      if (e.fireCooldown <= 0) {
        e.fireCooldown = Math.max(0.95, (e.kind === 'assault' ? 1.55 : 2.2) - this.wave * 0.08)
        const spd = 3.4 + Math.min(1.3, this.wave * 0.14)
        this.spawnAngledShell(
          false,
          e.x + DIR_DX[e.dir] * 0.29,
          e.y + DIR_DY[e.dir] * 0.29,
          DIR_DX[e.dir] * spd,
          DIR_DY[e.dir] * spd,
        )
      }
    }

    // 9. Advance shells & collisions
    for (let si = 0; si < this.shells.length; si++) {
      const s = this.shells[si]
      if (!s.active) continue
      s.x += s.vx * dt
      s.y += s.vy * dt

      if (Math.abs(s.x) > HALF_W || Math.abs(s.y) > HALF_H) {
        s.active = false
        continue
      }

      let cancelled = false
      for (let sj = si + 1; sj < this.shells.length; sj++) {
        const other = this.shells[sj]
        if (!other.active || other.fromPlayer === s.fromPlayer) continue
        if (Math.hypot(s.x - other.x, s.y - other.y) < 0.22) {
          s.active = false
          other.active = false
          cancelled = true
          break
        }
      }
      if (cancelled) continue

      let hitWall = false
      for (let wi = 0; wi < this.walls.length; wi++) {
        const w = this.walls[wi]
        if (w.state !== 'intact') continue
        if (Math.abs(s.x - w.x) < TILE_SIZE * 0.48 && Math.abs(s.y - w.y) < TILE_SIZE * 0.48) {
          s.active = false
          hitWall = true
          if (w.kind === 'brick') {
            w.hp -= 1
            if (w.hp <= 0) {
              this.crumbleWall(wi)
              this.callbacks.onEnemyHit?.()
            }
          }
          break
        }
      }
      if (hitWall) continue

      if (!s.fromPlayer && Math.hypot(s.x - this.coreX, s.y - this.coreY) < 0.34) {
        s.active = false
        this.coreHitFlash = 1
        this.damageFleet()
        continue
      }

      if (!s.fromPlayer && this.playerInvulnTimer <= 0 && Math.hypot(s.x - this.playerX, s.y - this.playerY) < 0.28) {
        s.active = false
        this.playerInvulnTimer = 1.4
        this.damageFleet()
        continue
      }

      if (s.fromPlayer) {
        for (let ei = 0; ei < this.enemies.length; ei++) {
          const e = this.enemies[ei]
          if (e.state !== 'active' && e.state !== 'assembling') continue
          if (Math.hypot(s.x - e.x, s.y - e.y) < 0.32) {
            s.active = false
            e.hp -= 1
            e.hitFlash = 1
            if (e.hp <= 0) {
              this.explodeEnemyTank(ei)
            } else {
              this.callbacks.onEnemyHit?.()
            }
            break
          }
        }
      }
    }
  }

  private pickEnemyDirection(e: EnemyTank): CardinalDir {
    if (this.nextRand() < 0.65) {
      const dx = this.coreX - e.x
      const dy = this.coreY - e.y
      if (Math.abs(dy) > Math.abs(dx) * 0.7 && dy < -0.15) return 2
      if (Math.abs(dx) > 0.2) return dx > 0 ? 1 : 3
    }
    return Math.floor(this.nextRand() * 4) as CardinalDir
  }

  private spawnAngledShell(fromPlayer: boolean, x: number, y: number, vx: number, vy: number): void {
    for (const s of this.shells) {
      if (!s.active) {
        s.active = true
        s.fromPlayer = fromPlayer
        s.x = x
        s.y = y
        s.vx = vx
        s.vy = vy
        if (fromPlayer) {
          s.colorR = this.playerTurboTimer > 0 ? 1.35 : 1.15
          s.colorG = this.playerTurboTimer > 0 ? 0.95 : 1.25
          s.colorB = this.playerTurboTimer > 0 ? 0.28 : 0.45
        } else {
          s.colorR = 1.3
          s.colorG = 0.28
          s.colorB = 0.48
        }
        return
      }
    }
  }

  private spawnEnemyTank(): void {
    let slotIdx = -1
    for (let i = 0; i < this.enemies.length; i++) {
      if (this.enemies[i].state === 'dormant') {
        slotIdx = i
        break
      }
    }
    if (slotIdx === -1) return

    const gates = [0, 6, 12]
    const gateCol = gates[Math.floor(this.nextRand() * gates.length)]
    const gx = tileCenterX(gateCol)
    const gy = tileCenterY(0)
    if (!this.canEnemyOccupy(gx, gy, slotIdx)) return

    const roll = this.nextRand()
    let kind: EnemyTankKind = 'scout'
    if (this.wave >= 3 && roll > 0.74) {
      kind = 'heavy'
    } else if (this.wave >= 2 && roll > 0.42) {
      kind = 'assault'
    }

    const e = this.enemies[slotIdx]
    e.state = 'assembling'
    e.kind = kind
    e.x = gx
    e.y = gy
    e.dir = 2
    e.stateTimer = 0
    e.turnTimer = 1.0 + this.nextRand() * 1.2
    e.hitFlash = 0

    const spdScale = 1 + (this.wave - 1) * 0.08
    if (kind === 'scout') {
      e.maxHp = 1
      e.hp = 1
      e.speed = 1.28 * spdScale
      e.points = 100
      e.fireCooldown = 1.7
      e.colorR = 0.78
      e.colorG = 0.88
      e.colorB = 1.0
    } else if (kind === 'assault') {
      e.maxHp = 2
      e.hp = 2
      e.speed = 1.05 * spdScale
      e.points = 220
      e.fireCooldown = 1.15
      e.colorR = 1.0
      e.colorG = 0.2
      e.colorB = 0.36
    } else {
      e.maxHp = 4
      e.hp = 4
      e.speed = 0.78 * spdScale
      e.points = 450
      e.fireCooldown = 1.25
      e.colorR = 0.78
      e.colorG = 0.36
      e.colorB = 1.0
    }
  }

  private crumbleWall(wallIdx: number): void {
    const w = this.walls[wallIdx]
    w.state = 'crumbling'
    w.stateTimer = 0
    const baseIdx = WALLS_START + wallIdx * WALL_PARTICLES
    for (let j = 0; j < WALL_PARTICLES; j++) {
      const p3 = (baseIdx + j) * 3
      const ang = this.nextRand() * Math.PI * 2
      const spd = 0.9 + this.nextRand() * 2.2
      this.simVel[p3] = Math.cos(ang) * spd
      this.simVel[p3 + 1] = Math.sin(ang) * spd
      this.simVel[p3 + 2] = (this.nextRand() - 0.5) * 1.4
    }
  }

  private explodeEnemyTank(slotIdx: number): void {
    const e = this.enemies[slotIdx]
    e.state = 'exploding'
    e.stateTimer = 0
    this.score += e.points
    this.tanksDestroyed += 1
    this.killsSincePowerUp += 1

    const baseIdx = ENEMIES_START + slotIdx * ENEMY_PARTICLES
    for (let j = 0; j < ENEMY_PARTICLES; j++) {
      const p3 = (baseIdx + j) * 3
      const dx = this.simPos[p3] - e.x
      const dy = this.simPos[p3 + 1] - e.y
      const dist = Math.max(0.03, Math.hypot(dx, dy))
      const burst = (1.6 + this.nextRand() * 3.1) * (e.kind === 'heavy' ? 1.28 : 1.0)
      this.simVel[p3] = (dx / dist) * burst + (this.nextRand() - 0.5) * 0.9
      this.simVel[p3 + 1] = (dy / dist) * burst + (this.nextRand() - 0.5) * 0.9
      this.simVel[p3 + 2] = (this.nextRand() - 0.5) * 1.5
    }

    if (this.killsSincePowerUp >= 5 && !this.powerUp.active) {
      this.killsSincePowerUp = 0
      const damagedBunker = this.walls.some((w) => w.isBunker && w.state !== 'intact')
      this.powerUp = {
        active: true,
        kind: damagedBunker ? 'repair' : this.nextRand() < 0.5 ? 'turbo' : 'repair',
        x: clamp(e.x, -HALF_W + 0.8, HALF_W - 0.8),
        y: clamp(e.y, -HALF_H + 0.8, HALF_H - 0.8),
        ttl: 11.0,
      }
    }

    this.callbacks.onEnemyDestroyed?.(e.kind === 'heavy')
  }

  private collectPowerUp(): void {
    const kind = this.powerUp.kind
    this.powerUp.active = false
    this.score += 150
    this.callbacks.onWaveUp?.(this.wave)

    if (kind === 'repair') {
      for (const w of this.walls) {
        if (w.isBunker) {
          w.state = 'intact'
          w.hp = 2
        }
      }
      if (this.lives < MAX_SHIELDS) {
        this.lives += 1
      }
    } else {
      this.playerTurboTimer = 10.0
      this.reloadTimer = 0
      this.ammo = MAX_BURST_AMMO
    }
  }

  private damageFleet(): void {
    this.lives = Math.max(0, this.lives - 1)
    this.screenShake = 1.0
    this.callbacks.onPlayerHit?.()
    if (this.lives <= 0) {
      this.triggerGameOver()
    }
  }

  private rotateByAngle(ox: number, oy: number, angle: number): [number, number] {
    const c = Math.cos(angle)
    const s = Math.sin(angle)
    return [ox * c - oy * s, ox * s + oy * c]
  }

  private rotateTankOffset(ox: number, oy: number, dir: CardinalDir): [number, number] {
    switch (dir) {
      case 0:
        return [ox, oy]
      case 1:
        return [oy, -ox]
      case 2:
        return [-ox, -oy]
      case 3:
        return [-oy, ox]
    }
  }

  private renderPlayingParticles(
    dt: number,
    outPos: Float32Array,
    outCol: Float32Array,
    outMeta: Float32Array,
  ): void {
    const shakeX = this.screenShake > 0 ? Math.sin(this.elapsed * 64) * 0.1 * this.screenShake : 0
    const shakeY = this.screenShake > 0 ? Math.cos(this.elapsed * 58) * 0.08 * this.screenShake : 0
    const spring = 1 - Math.exp(-16 * dt)
    const invulnFlicker =
      this.playerInvulnTimer > 0 && Math.floor(this.elapsed * 16) % 2 === 0 ? 0.45 : 1.0

    // 1. Player Tank: Chassis locked to cardinal grid dir, Turret swivels smoothly toward aim hand!
    const turboGold = this.playerTurboTimer > 0 ? 0.55 : 0
    const isReloading = this.reloadTimer > 0
    for (let j = 0; j < PLAYER_PARTICLES; j++) {
      const idx = PLAYER_START + j
      const p3 = idx * 3
      const p2 = idx * 2
      const role = this.playerBp.roles[j]
      const ox = this.playerBp.offsets[j * 3]
      const oy = this.playerBp.offsets[j * 3 + 1]
      let rx = 0
      let ry = 0
      if (role === 1) {
        ;[rx, ry] = this.rotateByAngle(ox, oy - this.playerRecoil * 0.06, this.turretAngle)
      } else {
        ;[rx, ry] = this.rotateTankOffset(ox, oy, this.chassisDir)
      }
      const tx = this.playerX + rx
      const ty = this.playerY + ry
      const tz = 0.22 + this.playerBp.offsets[j * 3 + 2]

      this.simPos[p3] += (tx - this.simPos[p3]) * spring
      this.simPos[p3 + 1] += (ty - this.simPos[p3 + 1]) * spring
      this.simPos[p3 + 2] += (tz - this.simPos[p3 + 2]) * spring

      outPos[p3] = this.simPos[p3] + shakeX
      outPos[p3 + 1] = this.simPos[p3 + 1] + shakeY
      outPos[p3 + 2] = this.simPos[p3 + 2]

      if (role === 1) {
        if (isReloading) {
          const pulse = 0.55 + 0.35 * Math.sin(this.elapsed * 14)
          outCol[p3] = 1.1 * pulse
          outCol[p3 + 1] = 0.58 * pulse
          outCol[p3 + 2] = 0.25 * pulse
        } else {
          outCol[p3] = (1.18 + turboGold + this.reloadReadyFlash * 0.4) * invulnFlicker
          outCol[p3 + 1] = (1.28 + this.reloadReadyFlash * 0.4) * invulnFlicker
          outCol[p3 + 2] = (0.95 - turboGold * 0.5 + this.reloadReadyFlash * 0.4) * invulnFlicker
        }
        outMeta[p2] = 1.14
        outMeta[p2 + 1] = 0.96
      } else if (role === 2) {
        outCol[p3] = (0.16 + turboGold * 0.5) * invulnFlicker
        outCol[p3 + 1] = 0.72 * invulnFlicker
        outCol[p3 + 2] = 0.62 * invulnFlicker
        outMeta[p2] = 0.95
        outMeta[p2 + 1] = 0.88
      } else {
        outCol[p3] = (0.24 + turboGold) * invulnFlicker
        outCol[p3 + 1] = 1.05 * invulnFlicker
        outCol[p3 + 2] = (0.78 - turboGold * 0.45) * invulnFlicker
        outMeta[p2] = 1.04
        outMeta[p2 + 1] = 0.92
      }
    }

    // 2. Sera's Golden Core (800 particles)
    const corePulse = 1 + Math.sin(this.elapsed * 4.5) * 0.08
    const dangerRatio = clamp(1 - this.lives / MAX_SHIELDS, 0, 1)
    const coreFlash = this.coreHitFlash
    for (let j = 0; j < CORE_PARTICLES; j++) {
      const idx = CORE_START + j
      const p3 = idx * 3
      const p2 = idx * 2
      const a = (j / CORE_PARTICLES) * Math.PI * 2 + this.elapsed * 0.6
      const starWave = 0.14 + 0.095 * Math.cos(5 * a)
      const r = (j % 4 === 0 ? 0.24 : starWave * Math.sqrt((j % 19) / 18)) * corePulse
      const tx = this.coreX + Math.cos(a) * r
      const ty = this.coreY + Math.sin(a) * r
      const tz = 0.22 + Math.sin(a * 3 + this.elapsed * 3) * 0.06

      this.simPos[p3] += (tx - this.simPos[p3]) * spring
      this.simPos[p3 + 1] += (ty - this.simPos[p3 + 1]) * spring
      this.simPos[p3 + 2] += (tz - this.simPos[p3 + 2]) * spring

      outPos[p3] = this.simPos[p3] + shakeX
      outPos[p3 + 1] = this.simPos[p3 + 1] + shakeY
      outPos[p3 + 2] = this.simPos[p3 + 2]
      outCol[p3] = 1.25 + coreFlash * 0.4
      outCol[p3 + 1] = 0.92 * (1 - dangerRatio * 0.65) + coreFlash * 0.2
      outCol[p3 + 2] = 0.28 + dangerRatio * 0.25 + coreFlash * 0.4
      outMeta[p2] = 1.1
      outMeta[p2 + 1] = 0.95
    }

    // 3. 8 Enemy Tanks
    const drag = Math.exp(-2.8 * dt)
    const assembleSpring = 1 - Math.exp(-9.0 * dt)
    for (let slot = 0; slot < MAX_ENEMIES; slot++) {
      const e = this.enemies[slot]
      const baseIdx = ENEMIES_START + slot * ENEMY_PARTICLES

      if (e.state === 'exploding') {
        const fade = Math.max(0, 1 - e.stateTimer / 0.85)
        const white = Math.max(0, 1 - e.stateTimer * 5)
        for (let j = 0; j < ENEMY_PARTICLES; j++) {
          const p3 = (baseIdx + j) * 3
          const p2 = (baseIdx + j) * 2
          this.simVel[p3] *= drag
          this.simVel[p3 + 1] *= drag
          this.simVel[p3 + 2] *= drag
          this.simPos[p3] += this.simVel[p3] * dt
          this.simPos[p3 + 1] += this.simVel[p3 + 1] * dt
          this.simPos[p3 + 2] += this.simVel[p3 + 2] * dt
          outPos[p3] = this.simPos[p3] + shakeX
          outPos[p3 + 1] = this.simPos[p3 + 1] + shakeY
          outPos[p3 + 2] = this.simPos[p3 + 2]
          outCol[p3] = 1.35
          outCol[p3 + 1] = 0.48 + white * 0.8
          outCol[p3 + 2] = 0.16 + white * 0.9
          outMeta[p2] = 0.75 + fade * 0.85
          outMeta[p2 + 1] = 0.2 + fade * 0.78
        }
        continue
      }

      if (e.state === 'dormant') {
        const driftPull = 1 - Math.exp(-1.8 * dt)
        for (let j = 0; j < ENEMY_PARTICLES; j++) {
          const p3 = (baseIdx + j) * 3
          const p2 = (baseIdx + j) * 2
          const ang = slot * 0.8 + j * 0.13 + this.elapsed * 0.3
          const tx = Math.cos(ang) * 2.8
          const ty = HALF_H + 0.55 + Math.sin(ang) * 0.25
          this.simPos[p3] += (tx - this.simPos[p3]) * driftPull
          this.simPos[p3 + 1] += (ty - this.simPos[p3 + 1]) * driftPull
          this.simPos[p3 + 2] += (-1.4 - this.simPos[p3 + 2]) * driftPull
          outPos[p3] = this.simPos[p3]
          outPos[p3 + 1] = this.simPos[p3 + 1]
          outPos[p3 + 2] = this.simPos[p3 + 2]
          outCol[p3] = 0.5
          outCol[p3 + 1] = 0.55
          outCol[p3 + 2] = 0.75
          outMeta[p2] = 0.45
          outMeta[p2 + 1] = 0.12
        }
        continue
      }

      const sp = e.state === 'assembling' ? assembleSpring : spring
      const flash = e.hitFlash
      for (let j = 0; j < ENEMY_PARTICLES; j++) {
        const p3 = (baseIdx + j) * 3
        const p2 = (baseIdx + j) * 2
        const role = this.enemyBp.roles[j]
        const [rx, ry] = this.rotateTankOffset(
          this.enemyBp.offsets[j * 3],
          this.enemyBp.offsets[j * 3 + 1],
          e.dir,
        )
        const tx = e.x + rx
        const ty = e.y + ry
        const tz = 0.2 + this.enemyBp.offsets[j * 3 + 2]
        this.simPos[p3] += (tx - this.simPos[p3]) * sp
        this.simPos[p3 + 1] += (ty - this.simPos[p3 + 1]) * sp
        this.simPos[p3 + 2] += (tz - this.simPos[p3 + 2]) * sp
        outPos[p3] = this.simPos[p3] + shakeX
        outPos[p3 + 1] = this.simPos[p3 + 1] + shakeY
        outPos[p3 + 2] = this.simPos[p3 + 2]
        if (role === 1) {
          outCol[p3] = 1.25
          outCol[p3 + 1] = 0.85 + flash * 0.4
          outCol[p3 + 2] = 0.88 + flash * 0.4
        } else {
          outCol[p3] = e.colorR + (1.35 - e.colorR) * flash
          outCol[p3 + 1] = e.colorG + (1.35 - e.colorG) * flash
          outCol[p3 + 2] = e.colorB + (1.35 - e.colorB) * flash
        }
        outMeta[p2] = e.state === 'assembling' ? 0.9 : 1.05
        outMeta[p2 + 1] = e.state === 'assembling' ? 0.78 : 0.92
      }
    }

    // 4. 40 Wall Blocks
    const wallSpring = 1 - Math.exp(-10 * dt)
    for (let wi = 0; wi < MAX_WALLS; wi++) {
      const w = this.walls[wi]
      const baseIdx = WALLS_START + wi * WALL_PARTICLES

      if (w.state === 'destroyed') {
        for (let j = 0; j < WALL_PARTICLES; j++) {
          const p3 = (baseIdx + j) * 3
          const p2 = (baseIdx + j) * 2
          outPos[p3] = 0
          outPos[p3 + 1] = 9
          outPos[p3 + 2] = -5
          outMeta[p2] = 0.01
          outMeta[p2 + 1] = 0
        }
        continue
      }

      if (w.state === 'crumbling') {
        const fade = Math.max(0, 1 - w.stateTimer / 0.72)
        for (let j = 0; j < WALL_PARTICLES; j++) {
          const p3 = (baseIdx + j) * 3
          const p2 = (baseIdx + j) * 2
          this.simVel[p3] *= drag
          this.simVel[p3 + 1] *= drag
          this.simPos[p3] += this.simVel[p3] * dt
          this.simPos[p3 + 1] += this.simVel[p3 + 1] * dt
          this.simPos[p3 + 2] += this.simVel[p3 + 2] * dt
          outPos[p3] = this.simPos[p3] + shakeX
          outPos[p3 + 1] = this.simPos[p3 + 1] + shakeY
          outPos[p3 + 2] = this.simPos[p3 + 2]
          outCol[p3] = 1.2
          outCol[p3 + 1] = 0.52
          outCol[p3 + 2] = 0.18
          outMeta[p2] = 0.7 + fade * 0.5
          outMeta[p2 + 1] = fade * 0.85
        }
        continue
      }

      const isSteel = w.kind === 'steel'
      const damagedDim = !isSteel && w.hp === 1 ? 0.74 : 1.0
      for (let j = 0; j < WALL_PARTICLES; j++) {
        const p3 = (baseIdx + j) * 3
        const p2 = (baseIdx + j) * 2
        const tx = w.x + this.wallLocalOffsets[j * 3]
        const ty = w.y + this.wallLocalOffsets[j * 3 + 1]
        const tz = this.wallLocalOffsets[j * 3 + 2]
        this.simPos[p3] += (tx - this.simPos[p3]) * wallSpring
        this.simPos[p3 + 1] += (ty - this.simPos[p3 + 1]) * wallSpring
        this.simPos[p3 + 2] += (tz - this.simPos[p3 + 2]) * wallSpring
        outPos[p3] = this.simPos[p3] + shakeX * 0.5
        outPos[p3 + 1] = this.simPos[p3 + 1] + shakeY * 0.5
        outPos[p3 + 2] = this.simPos[p3 + 2]
        if (isSteel) {
          outCol[p3] = 0.84
          outCol[p3 + 1] = 0.9
          outCol[p3 + 2] = 1.05
          outMeta[p2] = 0.86
          outMeta[p2 + 1] = 0.82
        } else {
          outCol[p3] = 1.05 * damagedDim
          outCol[p3 + 1] = (w.isBunker ? 0.52 : 0.42) * damagedDim
          outCol[p3 + 2] = 0.18 * damagedDim
          outMeta[p2] = 0.82
          outMeta[p2 + 1] = 0.78 * damagedDim
        }
      }
    }

    // 5. Shells Pool
    for (let i = 0; i < MAX_SHELLS; i++) {
      const s = this.shells[i]
      const baseIdx = SHELLS_START + i * SHELL_PARTICLES
      for (let j = 0; j < SHELL_PARTICLES; j++) {
        const p3 = (baseIdx + j) * 3
        const p2 = (baseIdx + j) * 2
        if (!s.active) {
          outPos[p3] = 0
          outPos[p3 + 1] = -9
          outPos[p3 + 2] = -5
          outMeta[p2] = 0.01
          outMeta[p2 + 1] = 0
          continue
        }
        const t = j / SHELL_PARTICLES
        const len = Math.max(0.01, Math.hypot(s.vx, s.vy))
        const px = s.x - (s.vx / len) * t * 0.25
        const py = s.y - (s.vy / len) * t * 0.25
        const pz = 0.26
        this.simPos[p3] = px
        this.simPos[p3 + 1] = py
        this.simPos[p3 + 2] = pz
        outPos[p3] = px + shakeX
        outPos[p3 + 1] = py + shakeY
        outPos[p3 + 2] = pz
        outCol[p3] = s.colorR
        outCol[p3 + 1] = s.colorG
        outCol[p3 + 2] = s.colorB
        outMeta[p2] = 1.12 - t * 0.5
        outMeta[p2 + 1] = 0.96 - t * 0.55
      }
    }

    // 6. Active Power-Up
    for (let j = 0; j < POWERUP_PARTICLES; j++) {
      const p3 = (POWERUP_START + j) * 3
      const p2 = (POWERUP_START + j) * 2
      if (!this.powerUp.active) {
        outPos[p3] = 0
        outPos[p3 + 1] = 9
        outPos[p3 + 2] = -5
        outMeta[p2] = 0.01
        outMeta[p2 + 1] = 0
        continue
      }
      const ang = (j / POWERUP_PARTICLES) * Math.PI * 2 + this.elapsed * 4.5
      const r = 0.16 + 0.05 * Math.sin(4 * ang)
      outPos[p3] = this.powerUp.x + Math.cos(ang) * r + shakeX
      outPos[p3 + 1] = this.powerUp.y + Math.sin(ang) * r + shakeY
      outPos[p3 + 2] = 0.3
      if (this.powerUp.kind === 'repair') {
        outCol[p3] = 0.35
        outCol[p3 + 1] = 1.3
        outCol[p3 + 2] = 0.85
      } else {
        outCol[p3] = 1.35
        outCol[p3 + 1] = 1.05
        outCol[p3 + 2] = 0.25
      }
      outMeta[p2] = 1.15
      outMeta[p2 + 1] = 0.95
    }

    // 7. Pinch Movement Guide Ring (Emerald)
    for (let j = 0; j < MOVE_RETICLE_PARTICLES; j++) {
      const p3 = (MOVE_RETICLE_START + j) * 3
      const p2 = (MOVE_RETICLE_START + j) * 2
      if (!this.moveHandActive) {
        outPos[p3] = 0
        outPos[p3 + 1] = -9
        outPos[p3 + 2] = -5
        outMeta[p2] = 0.01
        outMeta[p2 + 1] = 0
        continue
      }
      const ang = (j / MOVE_RETICLE_PARTICLES) * Math.PI * 2 + this.elapsed * 3.0
      outPos[p3] = this.moveWorldX + Math.cos(ang) * 0.19
      outPos[p3 + 1] = this.moveWorldY + Math.sin(ang) * 0.19
      outPos[p3 + 2] = 0.3
      outCol[p3] = 0.25
      outCol[p3 + 1] = 1.18
      outCol[p3 + 2] = 0.78
      outMeta[p2] = 0.82
      outMeta[p2 + 1] = 0.65
    }

    // 8. Open-Hand / Fist Aim Crosshair (Cyan when ready, Gold during 6-shot burst, Red-Amber while reloading)
    for (let j = 0; j < AIM_RETICLE_PARTICLES; j++) {
      const p3 = (AIM_RETICLE_START + j) * 3
      const p2 = (AIM_RETICLE_START + j) * 2
      if (!this.aimHandActive) {
        outPos[p3] = 0
        outPos[p3 + 1] = -9
        outPos[p3 + 2] = -5
        outMeta[p2] = 0.01
        outMeta[p2 + 1] = 0
        continue
      }
      let ox = 0
      let oy = 0
      if (j < 46) {
        const ang = (j / 46) * Math.PI * 2 - this.elapsed * 4.5
        const rad = this.burstRemaining > 0 ? 0.16 : 0.22
        ox = Math.cos(ang) * rad
        oy = Math.sin(ang) * rad
      } else {
        // Crosshair ticks
        const t = ((j - 46) / 23) * 2 - 1
        if (j % 2 === 0) ox = t * 0.28
        else oy = t * 0.28
      }
      outPos[p3] = this.aimWorldX + ox
      outPos[p3 + 1] = this.aimWorldY + oy
      outPos[p3 + 2] = 0.34
      if (this.burstRemaining > 0 || this.aimBurstFist) {
        outCol[p3] = 1.35
        outCol[p3 + 1] = 0.92
        outCol[p3 + 2] = 0.22
      } else if (isReloading) {
        outCol[p3] = 1.15
        outCol[p3 + 1] = 0.38
        outCol[p3 + 2] = 0.22
      } else {
        outCol[p3] = 0.35
        outCol[p3 + 1] = 0.95
        outCol[p3 + 2] = 1.35
      }
      outMeta[p2] = 0.9
      outMeta[p2 + 1] = isReloading ? 0.5 : 0.8
    }

    // 9. Arena Perimeter Neon Frame
    const borderPull = 1 - Math.exp(-8 * dt)
    for (let j = 0; j < BORDER_COUNT; j++) {
      const idx = BORDER_START + j
      const p3 = idx * 3
      const p2 = idx * 2
      const side = j % 4
      const u = Math.floor(j / 4) / (BORDER_COUNT / 4)
      let tx = 0
      let ty = 0
      if (side === 0) {
        tx = -HALF_W + u * ARENA_W
        ty = HALF_H
      } else if (side === 1) {
        tx = -HALF_W + u * ARENA_W
        ty = -HALF_H
      } else if (side === 2) {
        tx = -HALF_W
        ty = -HALF_H + u * ARENA_H
      } else {
        tx = HALF_W
        ty = -HALF_H + u * ARENA_H
      }
      this.simPos[p3] += (tx - this.simPos[p3]) * borderPull
      this.simPos[p3 + 1] += (ty - this.simPos[p3 + 1]) * borderPull
      this.simPos[p3 + 2] += (0.08 - this.simPos[p3 + 2]) * borderPull
      outPos[p3] = this.simPos[p3]
      outPos[p3 + 1] = this.simPos[p3 + 1]
      outPos[p3 + 2] = this.simPos[p3 + 2]
      outCol[p3] = 0.45
      outCol[p3 + 1] = 0.65
      outCol[p3 + 2] = 0.92
      outMeta[p2] = 0.62
      outMeta[p2 + 1] = 0.34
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
