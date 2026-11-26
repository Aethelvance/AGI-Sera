const DIGIT_BITMAPS: Record<string, readonly string[]> = {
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
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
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

interface CellPoint {
  readonly x: number
  readonly y: number
  readonly cellSize: number
  readonly isAccent: boolean
}

function sampleGlyphLine(
  text: string,
  centerY: number,
  cellSize: number,
  letterGapCols: number,
  isAccent: boolean,
): CellPoint[] {
  const chars = text.split('')
  const totalCols = chars.length * 5 + Math.max(0, chars.length - 1) * letterGapCols
  const totalWidth = totalCols * cellSize
  const totalHeight = 7 * cellSize
  const startX = -totalWidth * 0.5
  const topY = centerY + totalHeight * 0.5

  const cells: CellPoint[] = []
  for (let c = 0; c < chars.length; c++) {
    const glyph = DIGIT_BITMAPS[chars[c]]
    if (!glyph) continue
    const colOffset = c * (5 + letterGapCols)
    for (let row = 0; row < 7; row++) {
      const rowStr = glyph[row]
      for (let col = 0; col < 5; col++) {
        if (rowStr[col] === '1') {
          cells.push({
            x: startX + (colOffset + col + 0.5) * cellSize,
            y: topY - (row + 0.5) * cellSize,
            cellSize,
            isAccent,
          })
        }
      }
    }
  }
  return cells
}

/**
 * Generates crisp 3D volumetric particle coordinates spelling out the final game score
 * (e.g. "2450" with a compact "PTS" subtitle) surrounded by a celebratory stardust ring.
 */
export function buildScoreParticleTargets(
  score: number,
  isNewHighScore: boolean,
  particleCount: number,
  outPositions: Float32Array,
  outColors: Float32Array,
  outMeta: Float32Array,
): void {
  const safeScore = Math.max(0, Math.round(score))
  const scoreText = String(safeScore)
  const rand = mulberry32(safeScore * 31 + (isNewHighScore ? 777 : 13))

  // Dynamically scale glyph width so 1..6 digit scores always fill the 3D viewport legibly
  const maxWidth = 5.4
  const cols = scoreText.length * 5 + Math.max(0, scoreText.length - 1) * 1.4
  const digitCellSize = Math.min(0.24, maxWidth / Math.max(1, cols))

  const mainCells = sampleGlyphLine(scoreText, 0.32, digitCellSize, 1.4, false)
  const subCells = sampleGlyphLine('PTS', -0.96, 0.088, 1.5, true)

  const digitBudget = Math.floor(particleCount * 0.64)
  const subBudget = Math.floor(particleCount * 0.14)

  // Palette: Luminous Warm Gold for standard finish, Radiant Crimson-Gold for New High Score
  const mainR = isNewHighScore ? 1.0 : 1.0
  const mainG = isNewHighScore ? 0.34 : 0.84
  const mainB = isNewHighScore ? 0.52 : 0.42

  const subR = isNewHighScore ? 1.0 : 0.44
  const subG = isNewHighScore ? 0.86 : 0.86
  const subB = isNewHighScore ? 0.42 : 1.0

  for (let i = 0; i < particleCount; i++) {
    const p3 = i * 3
    const p2 = i * 2

    if (i < digitBudget && mainCells.length > 0) {
      const cell = mainCells[i % mainCells.length]
      const spread = cell.cellSize * 0.78
      outPositions[p3] = cell.x + (rand() - 0.5) * spread
      outPositions[p3 + 1] = cell.y + (rand() - 0.5) * spread
      outPositions[p3 + 2] = 0.25 + (rand() - 0.5) * 0.22

      const hot = rand() > 0.68 ? 0.45 : 0.1
      outColors[p3] = Math.min(1.35, mainR + hot)
      outColors[p3 + 1] = Math.min(1.35, mainG + hot * 0.85)
      outColors[p3 + 2] = Math.min(1.35, mainB + hot * 0.7)

      outMeta[p2] = 1.05 + rand() * 0.55
      outMeta[p2 + 1] = 0.92
    } else if (i < digitBudget + subBudget && subCells.length > 0) {
      const cell = subCells[(i - digitBudget) % subCells.length]
      const spread = cell.cellSize * 0.72
      outPositions[p3] = cell.x + (rand() - 0.5) * spread
      outPositions[p3 + 1] = cell.y + (rand() - 0.5) * spread
      outPositions[p3 + 2] = 0.18 + (rand() - 0.5) * 0.14

      outColors[p3] = subR
      outColors[p3 + 1] = subG
      outColors[p3 + 2] = subB

      outMeta[p2] = 0.85 + rand() * 0.35
      outMeta[p2 + 1] = 0.82
    } else {
      // Celebratory cosmic halo orbiting gently around the 3D score
      const angle = rand() * Math.PI * 2
      const rx = 2.8 + rand() * 2.2
      const ry = 1.6 + rand() * 1.4
      const z = -0.7 + (rand() - 0.5) * 1.8
      outPositions[p3] = Math.cos(angle) * rx
      outPositions[p3 + 1] = Math.sin(angle) * ry
      outPositions[p3 + 2] = z

      const isSpark = rand() > 0.72
      outColors[p3] = isSpark ? mainR : 0.78
      outColors[p3 + 1] = isSpark ? mainG : 0.86
      outColors[p3 + 2] = isSpark ? mainB : 1.0

      outMeta[p2] = isSpark ? 0.95 : 0.55
      outMeta[p2 + 1] = isSpark ? 0.55 : 0.26
    }
  }
}
