import { useEffect } from 'react'
import { setFallbackShipTargets } from '../state/gameRuntime'
import { useGameStore } from '../state/useGameStore'

/**
 * Zero-HUD arcade controller for Sera's 3D Particle Games:
 * - Score popups, broken hearts, and leaderboard are rendered in 14,000 3D particles.
 * - Keeps WASD / Arrows / Space / Esc keyboard fallback active during gameplay.
 * - Secret PC key `R` toggles the optional Glass Leaderboard Drawer for inspection.
 */
export function SwarmGameHud() {
  const hud = useGameStore((s) => s.hud)
  const leaderboardByGame = useGameStore((s) => s.leaderboardByGame)
  const activeTab = useGameStore((s) => s.activeLeaderboardTab)
  const isLeaderboardOpen = useGameStore((s) => s.isLeaderboardOpen)
  const lastRecorded = useGameStore((s) => s.lastRecorded)
  const stopGame = useGameStore((s) => s.stopGame)
  const setLeaderboardTab = useGameStore((s) => s.setLeaderboardTab)
  const openLeaderboard = useGameStore((s) => s.openLeaderboard)
  const closeLeaderboard = useGameStore((s) => s.closeLeaderboard)

  // Secret PC shortcut `R` to toggle optional HTML leaderboard drawer
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }
      if (event.key.toLowerCase() === 'r' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (useGameStore.getState().isLeaderboardOpen) {
          closeLeaderboard()
        } else {
          void openLeaderboard()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [openLeaderboard, closeLeaderboard])

  // Optional keyboard fallback while playing (WASD / Arrows + Esc to exit)
  useEffect(() => {
    if (hud.phase !== 'playing') {
      setFallbackShipTargets({ left: null, right: null })
      return
    }

    const keys = new Set<string>()
    let leftPos = { x: -1.4, y: hud.gameId === 'neon_pong' ? 0 : -1.35 }
    let rightPos = { x: 1.4, y: -1.35 }
    let usingLeftKey = false
    let usingRightKey = false
    let rafId: number | null = null
    let lastTs = performance.now()

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
      const k = e.key.toLowerCase()
      if (['w', 'a', 's', 'd', ' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
        keys.add(k)
      }
      if (k === 'escape') {
        stopGame()
      }
    }

    const onKeyUp = (e: KeyboardEvent) => {
      keys.delete(e.key.toLowerCase())
    }

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000)
      lastTs = now
      const speed = 4.6

      if (hud.gameId === 'neon_pong') {
        const dy =
          (keys.has('w') || keys.has('arrowup') ? 1 : 0) -
          (keys.has('s') || keys.has('arrowdown') ? 1 : 0)
        if (dy !== 0) {
          usingLeftKey = true
          leftPos = {
            x: leftPos.x,
            y: Math.max(-1.55, Math.min(1.55, leftPos.y + dy * speed * dt)),
          }
        }
      } else if (hud.gameId === 'tank_1990') {
        const dx =
          (keys.has('d') || keys.has('arrowright') ? 1 : 0) -
          (keys.has('a') || keys.has('arrowleft') ? 1 : 0)
        const dy =
          (keys.has('w') || keys.has('arrowup') ? 1 : 0) -
          (keys.has('s') || keys.has('arrowdown') ? 1 : 0)
        if (dx !== 0 || dy !== 0) {
          usingLeftKey = true
          leftPos = {
            x: Math.max(-3.4, Math.min(3.4, leftPos.x + dx * speed * dt)),
            y: Math.max(-2.3, Math.min(2.3, leftPos.y + dy * speed * dt)),
          }
        }
      } else {
        const ldx = (keys.has('d') ? 1 : 0) - (keys.has('a') ? 1 : 0)
        const ldy = (keys.has('w') ? 1 : 0) - (keys.has('s') ? 1 : 0)
        if (ldx !== 0 || ldy !== 0) {
          usingLeftKey = true
          leftPos = {
            x: Math.max(-3.5, Math.min(3.5, leftPos.x + ldx * speed * dt)),
            y: Math.max(-2.05, Math.min(2.05, leftPos.y + ldy * speed * dt)),
          }
        }

        const rdx = (keys.has('arrowright') ? 1 : 0) - (keys.has('arrowleft') ? 1 : 0)
        const rdy = (keys.has('arrowup') ? 1 : 0) - (keys.has('arrowdown') ? 1 : 0)
        if (rdx !== 0 || rdy !== 0) {
          usingRightKey = true
          rightPos = {
            x: Math.max(-3.5, Math.min(3.5, rightPos.x + rdx * speed * dt)),
            y: Math.max(-2.05, Math.min(2.05, rightPos.y + rdy * speed * dt)),
          }
        }
      }

      setFallbackShipTargets({
        left: usingLeftKey ? leftPos : null,
        right: usingRightKey ? rightPos : null,
        burst: keys.has(' '),
      })

      rafId = window.requestAnimationFrame(tick)
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    rafId = window.requestAnimationFrame(tick)

    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      setFallbackShipTargets({ left: null, right: null })
    }
  }, [hud.phase, hud.gameId, stopGame])

  const visibleEntries = leaderboardByGame[activeTab] ?? []

  if (!isLeaderboardOpen || hud.phase === 'playing') {
    return null
  }

  return (
    <aside
      aria-label="Tabla de clasificación"
      style={{
        top: 'max(1rem, env(safe-area-inset-top, 0px))',
        left: 'max(1rem, env(safe-area-inset-left, 0px))',
      }}
      className="pointer-events-none fixed z-30 flex max-w-[calc(100vw-8.5rem)] flex-col items-start gap-2.5"
    >
      <div className="pointer-events-auto w-[min(19rem,calc(100vw-2rem))] rounded-2xl border border-white/12 bg-black/74 p-4 text-[#F4F6FA] shadow-[0_14px_40px_rgba(0,0,0,0.75)] backdrop-blur-xl">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h2 className="text-xs font-semibold tracking-[0.16em] text-white/90 uppercase">
                  Tabla de Clasificación
                </h2>
                {lastRecorded && lastRecorded.gameId === activeTab && (
                  <p className="mt-0.5 text-[11px] text-amber-300/90">
                    {lastRecorded.isNewHighScore
                      ? `¡${lastRecorded.entry.playerName} es #1!`
                      : `${lastRecorded.entry.playerName} · Puesto #${lastRecorded.rank}`}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={closeLeaderboard}
                aria-label="Cerrar tabla de clasificación"
                className="rounded-full border border-white/10 px-2 py-0.5 text-[11px] text-white/65 transition hover:border-white/25 hover:text-white"
              >
                ✕
              </button>
            </div>

            {/* 3-Game switcher tabs */}
            <div className="mb-3 grid grid-cols-3 gap-1 rounded-xl border border-white/8 bg-white/[0.03] p-1">
              <button
                type="button"
                onClick={() => setLeaderboardTab('space_shooter')}
                className={`rounded-lg py-1.5 text-[11px] font-medium transition ${
                  activeTab === 'space_shooter'
                    ? 'bg-white/14 text-white'
                    : 'text-white/55 hover:text-white/80'
                }`}
              >
                Naves
              </button>
              <button
                type="button"
                onClick={() => setLeaderboardTab('neon_pong')}
                className={`rounded-lg py-1.5 text-[11px] font-medium transition ${
                  activeTab === 'neon_pong'
                    ? 'bg-[#FF1F4B]/28 text-[#FFE4EC]'
                    : 'text-white/55 hover:text-white/80'
                }`}
              >
                Pong
              </button>
              <button
                type="button"
                onClick={() => setLeaderboardTab('tank_1990')}
                className={`rounded-lg py-1.5 text-[11px] font-medium transition ${
                  activeTab === 'tank_1990'
                    ? 'bg-emerald-400/24 text-emerald-100'
                    : 'text-white/55 hover:text-white/80'
                }`}
              >
                Tanques
              </button>
            </div>

            {visibleEntries.length === 0 ? (
              <p className="py-3 text-center text-xs text-white/45">
                Aún no hay puntajes en{' '}
                {activeTab === 'neon_pong'
                  ? 'Pong'
                  : activeTab === 'tank_1990'
                    ? 'Tanques'
                    : 'Naves'}
                . ¡Sé el primero!
              </p>
            ) : (
              <ol className="flex flex-col gap-1.5">
                {visibleEntries.slice(0, 6).map((entry, idx) => {
                  const isJustRecorded = lastRecorded?.entry.id === entry.id
                  return (
                    <li
                      key={entry.id}
                      className={`flex items-center justify-between rounded-xl border px-3 py-2 text-xs ${
                        isJustRecorded
                          ? 'border-amber-300/40 bg-amber-300/10'
                          : 'border-white/[0.06] bg-white/[0.03]'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={`w-5 font-mono text-[11px] font-bold ${
                            idx === 0
                              ? 'text-amber-300'
                              : idx === 1
                                ? 'text-slate-200'
                                : idx === 2
                                  ? 'text-amber-500'
                                  : 'text-white/45'
                          }`}
                        >
                          #{idx + 1}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate font-medium text-white">{entry.playerName}</p>
                          <p className="text-[10px] text-white/45">
                            {activeTab === 'neon_pong'
                              ? `Nivel ${entry.wave} · ${entry.shipsDestroyed} jugadas`
                              : activeTab === 'tank_1990'
                                ? `Oleada ${entry.wave} · ${entry.shipsDestroyed} tanques`
                                : `Oleada ${entry.wave} · ${entry.shipsDestroyed} naves`}
                          </p>
                        </div>
                      </div>
                      <span className="font-mono text-xs font-bold text-amber-200 tabular-nums">
                        {entry.score.toLocaleString('es-ES')}
                      </span>
                    </li>
                  )
                })}
              </ol>
            )}
      </div>
    </aside>
  )
}
