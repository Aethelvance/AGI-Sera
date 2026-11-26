import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { useVisionStore } from '../../../vision/infrastructure/state/useVisionStore'
import { useVoiceStore } from '../../../voice/infrastructure/state/useVoiceStore'
import { useMusicStore } from '../state/useMusicStore'

function formatDuration(sec: number): string {
  if (!sec || sec <= 0) return '--:--'
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return `${m}:${s < 10 ? '0' : ''}${s}`
}

/**
 * Zero-HUD Music & Modo Fiesta controller:
 * - Initializes the music catalog on startup.
 * - Volume, DJ crossfade skip triangles, download progress ring, and Karaoke lyrics
 *   are rendered strictly by 14,000 3D particles.
 * - Secret PC key `M` toggles the optional 2-tab Library Drawer.
 * - Renders a minimal fallback exit tap ONLY if Modo Fiesta is active and camera permission was denied.
 */
export function MusicPresenceHud() {
  const initialize = useMusicStore((s) => s.initialize)
  const tracks = useMusicStore((s) => s.tracks)
  const currentTrack = useMusicStore((s) => s.currentTrack)
  const hasLoadedLyrics = useMusicStore((s) => s.hasLoadedLyrics)
  const isPlaying = useMusicStore((s) => s.isPlaying)
  const armedForFirstGesture = useMusicStore((s) => s.armedForFirstGesture)
  const mode = useMusicStore((s) => s.mode)
  const djBoothPhase = useMusicStore((s) => s.djBoothPhase)
  const volume = useMusicStore((s) => s.volume)
  const partyVolume = useMusicStore((s) => s.partyVolume)
  const artistRadioLabel = useMusicStore((s) => s.artistRadioLabel)
  const currentVibeLabel = useMusicStore((s) => s.currentVibeLabel)
  const artistQueue = useMusicStore((s) => s.artistQueue)
  const headphonesMode = useMusicStore((s) => s.headphonesMode)
  const repeatTrack = useMusicStore((s) => s.repeatTrack)
  const isDrawerOpen = useMusicStore((s) => s.isDrawerOpen)
  const errorMessage = useMusicStore((s) => s.errorMessage)

  const cameraStatus = useVisionStore((s) => s.cameraStatus)
  const micStatus = useVoiceStore((s) => s.micStatus)
  const isHearingSpeech = useVoiceStore((s) => s.isHearingSpeech)
  const liveTranscript = useVoiceStore((s) => s.liveTranscript)

  const toggleDrawer = useMusicStore((s) => s.toggleDrawer)
  const closeDrawer = useMusicStore((s) => s.closeDrawer)
  const clearArtistRadio = useMusicStore((s) => s.clearArtistRadio)
  const playTrack = useMusicStore((s) => s.playTrack)
  const requestPlayQuery = useMusicStore((s) => s.requestPlayQuery)
  const togglePlayPause = useMusicStore((s) => s.togglePlayPause)
  const playNext = useMusicStore((s) => s.playNext)
  const playPrevious = useMusicStore((s) => s.playPrevious)
  const setVolume = useMusicStore((s) => s.setVolume)
  const setPartyVolume = useMusicStore((s) => s.setPartyVolume)
  const toggleHeadphonesMode = useMusicStore((s) => s.toggleHeadphonesMode)
  const toggleRepeat = useMusicStore((s) => s.toggleRepeat)
  const toggleTrackBase = useMusicStore((s) => s.toggleTrackBase)
  const deleteTrack = useMusicStore((s) => s.deleteTrack)
  const enterMusicMode = useMusicStore((s) => s.enterMusicMode)
  const wakeFromMusicMode = useMusicStore((s) => s.wakeFromMusicMode)

  const [searchQuery, setSearchQuery] = useState('')
  const [searchPartyMode, setSearchPartyMode] = useState(true)
  const [libraryTab, setLibraryTab] = useState<'local' | 'karaoke'>('local')
  const [catalogFilter, setCatalogFilter] = useState('')

  useEffect(() => {
    void initialize()
  }, [initialize])

  // Secret PC shortcut `M` to toggle optional Music Library Drawer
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
      if (event.key.toLowerCase() === 'm' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        toggleDrawer()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toggleDrawer])

  const localTracks = useMemo(
    () => tracks.filter((t) => t.source !== 'spotify_local'),
    [tracks],
  )
  const karaokeTracks = useMemo(
    () => tracks.filter((t) => t.source === 'spotify_local'),
    [tracks],
  )

  const filteredVisibleTracks = useMemo(() => {
    const pool = libraryTab === 'karaoke' ? karaokeTracks : localTracks
    const q = catalogFilter.trim().toLowerCase()
    if (!q) return pool.slice(0, 60)
    return pool
      .filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          (t.artist && t.artist.toLowerCase().includes(q)),
      )
      .slice(0, 60)
  }, [libraryTab, karaokeTracks, localTracks, catalogFilter])

  const handleSearchSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const trimmed = searchQuery.trim()
    if (!trimmed) return
    setSearchQuery('')
    void requestPlayQuery(trimmed, { musicMode: searchPartyMode })
  }

  const showCameraDeniedExit =
    mode === 'music_mode' && (cameraStatus === 'denied' || cameraStatus === 'error')
  const showDjBoothPill = mode === 'music_mode' && djBoothPhase !== 'idle'

  return (
    <>
      {/* Minimal live DJ Booth voice cue ONLY while Cabina DJ (🤘+✋) is active */}
      {showDjBoothPill && (
        <div
          role="status"
          aria-live="polite"
          style={{
            bottom: showCameraDeniedExit
              ? 'max(3.75rem, calc(env(safe-area-inset-bottom, 0px) + 2.75rem))'
              : 'max(1.25rem, env(safe-area-inset-bottom, 0px))',
          }}
          className="pointer-events-none fixed left-1/2 z-30 -translate-x-1/2"
        >
          <div className="flex max-w-[min(28rem,calc(100vw-2rem))] items-center gap-2.5 rounded-full border border-white/15 bg-black/72 px-4 py-2 text-xs text-white/90 shadow-[0_8px_32px_rgba(0,0,0,0.75)] backdrop-blur-xl">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                djBoothPhase === 'listening'
                  ? isHearingSpeech
                    ? 'animate-ping bg-emerald-400'
                    : 'animate-pulse bg-sky-400'
                  : 'animate-pulse bg-fuchsia-400'
              }`}
            />
            <span className="truncate font-medium">
              {djBoothPhase === 'asking'
                ? 'Cabina DJ · Sera preguntando…'
                : djBoothPhase === 'responding'
                  ? 'Cabina DJ · Sera preparando tu música…'
                  : micStatus === 'denied' || micStatus === 'error'
                    ? 'Micrófono bloqueado en el navegador'
                    : liveTranscript.trim().length > 0
                      ? `"${liveTranscript.trim()}"`
                      : 'Cabina DJ · Habla ahora (directo a Sera)'}
            </span>
          </div>
        </div>
      )}

      {/* Subtle escape tap ONLY if camera was denied so user is never trapped in Modo Fiesta */}
      {showCameraDeniedExit && (
        <div
          style={{
            bottom: 'max(1rem, env(safe-area-inset-bottom, 0px))',
          }}
          className="pointer-events-none fixed left-1/2 z-30 -translate-x-1/2"
        >
          <button
            type="button"
            onClick={() => void wakeFromMusicMode(false)}
            className="pointer-events-auto cursor-pointer rounded-full border border-white/15 bg-black/60 px-4 py-1.5 text-[11px] font-medium text-white/75 backdrop-blur-md transition hover:border-white/30 hover:text-white"
          >
            Salir Fiesta
          </button>
        </div>
      )}

      {/* Expandable Music & Karaoke Library Drawer (hidden by default; toggle with M) */}
      {isDrawerOpen && (
        <aside
          aria-label="Panel de música y Modo Fiesta"
          style={{
            top: 'max(1rem, env(safe-area-inset-top, 0px))',
            left: 'max(1rem, env(safe-area-inset-left, 0px))',
          }}
          className="pointer-events-auto fixed z-40 flex max-h-[min(76dvh,35rem)] w-[min(22rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-white/12 bg-black/84 p-4 text-[#F4F6FA] shadow-[0_18px_50px_rgba(0,0,0,0.88)] backdrop-blur-xl"
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-xs font-semibold tracking-[0.16em] text-white/90 uppercase">
                Música & Fiesta · Sera
              </h2>
              <p className="mt-0.5 text-[11px] text-white/50">
                {mode === 'music_mode'
                  ? 'Modo Fiesta · 🤘+✋ cabina DJ · 🙌 salir'
                  : armedForFirstGesture && currentTrack
                    ? 'Lista al primer toque · Auto-Ducking EQ'
                    : 'Modo Ambiente · Auto-Ducking vocal'}
              </p>
            </div>
            <button
              type="button"
              onClick={closeDrawer}
              aria-label="Cerrar panel de música"
              className="inline-flex cursor-pointer items-center justify-center rounded-full border border-white/10 px-2.5 py-1 text-[11px] text-white/65 transition hover:border-white/25 hover:text-white"
            >
              ✕
            </button>
          </div>

          {errorMessage && (
            <p className="mb-2.5 rounded-xl border border-[#ff1f4b]/35 bg-[#ff1f4b]/12 px-3 py-1.5 text-[11px] text-[#ffd4de]">
              {errorMessage}
            </p>
          )}

          {/* Now Playing + Playback Controls */}
          <div className="mb-3 rounded-xl border border-white/10 bg-white/[0.04] p-3">
            <div className="flex items-center justify-between gap-2">
              <p className="truncate text-xs font-semibold text-white">
                {currentTrack ? currentTrack.title : 'Sin pista activa'}
              </p>
              {hasLoadedLyrics && (
                <span className="shrink-0 rounded-full border border-cyan-400/40 bg-cyan-400/15 px-1.5 py-0.5 text-[9px] font-semibold text-cyan-200 uppercase">
                  Karaoke
                </span>
              )}
            </div>
            <p className="truncate text-[11px] text-white/55">
              {currentTrack ? currentTrack.artist || 'Biblioteca local' : 'Pide una canción a Sera o búscala abajo'}
            </p>

            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void playPrevious(true)}
                className="inline-flex cursor-pointer items-center rounded-full border border-white/12 bg-white/[0.05] px-2.5 py-1 text-[11px] text-white/80 transition hover:bg-white/12"
              >
                Anterior
              </button>
              <button
                type="button"
                onClick={() => void togglePlayPause()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-white/18 bg-white/12 px-3 py-1 text-[11px] font-medium text-white transition hover:bg-white/20"
              >
                {isPlaying ? 'Pausar' : 'Reproducir'}
              </button>
              <button
                type="button"
                onClick={() => void playNext(true)}
                className="inline-flex cursor-pointer items-center rounded-full border border-white/12 bg-white/[0.05] px-2.5 py-1 text-[11px] text-white/80 transition hover:bg-white/12"
              >
                Siguiente
              </button>
              <button
                type="button"
                aria-pressed={repeatTrack}
                onClick={toggleRepeat}
                className={`inline-flex cursor-pointer items-center rounded-full border px-2.5 py-1 text-[11px] transition ${
                  repeatTrack
                    ? 'border-sky-400/50 bg-sky-400/20 text-sky-100'
                    : 'border-white/12 bg-white/[0.04] text-white/65 hover:text-white'
                }`}
              >
                Repetir
              </button>
            </div>

            {artistRadioLabel && (
              <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-amber-300/25 bg-amber-400/10 px-2.5 py-1 text-[11px] text-amber-100">
                <span className="truncate">
                  {currentVibeLabel ? 'Set DJ' : 'Radio Artista'}: <strong>{artistRadioLabel}</strong> ({artistQueue.length})
                </span>
                <button
                  type="button"
                  onClick={clearArtistRadio}
                  aria-label="Quitar set o radio activa"
                  className="cursor-pointer text-[10px] text-amber-200/80 hover:text-white"
                >
                  ✕
                </button>
              </div>
            )}

            <div className="mt-2.5 flex items-center gap-2">
              <span className="text-[10px] text-white/50">
                {mode === 'music_mode' && partyVolume > 1.02 ? 'BOOST' : 'Vol'}
              </span>
              <input
                type="range"
                min={mode === 'music_mode' ? 0.1 : 0.08}
                max={mode === 'music_mode' ? 2.0 : 1.0}
                step={0.02}
                value={mode === 'music_mode' ? partyVolume : volume}
                aria-label="Volumen de música"
                onChange={(e) =>
                  mode === 'music_mode'
                    ? setPartyVolume(Number(e.target.value))
                    : setVolume(Number(e.target.value))
                }
                className="h-1.5 flex-1 cursor-pointer accent-fuchsia-400"
              />
              <span
                className={`w-10 text-right font-mono text-[10px] tabular-nums ${
                  mode === 'music_mode' && partyVolume > 1.02 ? 'font-bold text-amber-300' : 'text-white/60'
                }`}
              >
                {Math.round((mode === 'music_mode' ? partyVolume : volume) * 100)}%
              </span>
            </div>

            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                aria-pressed={mode === 'music_mode'}
                onClick={() =>
                  mode === 'music_mode' ? void wakeFromMusicMode(false) : void enterMusicMode(false)
                }
                className={`inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition ${
                  mode === 'music_mode'
                    ? 'border-fuchsia-400/60 bg-gradient-to-r from-cyan-500/25 via-fuchsia-500/30 to-amber-400/25 text-white'
                    : 'border-white/12 bg-white/[0.04] text-white/85 hover:border-fuchsia-400/45 hover:bg-fuchsia-500/15'
                }`}
              >
                {mode === 'music_mode' ? 'Salir Modo Fiesta' : 'Activar Modo Fiesta'}
              </button>
              <button
                type="button"
                aria-pressed={headphonesMode}
                onClick={toggleHeadphonesMode}
                title="Quita el límite suave cuando usas audífonos en Modo Ambiente"
                className={`inline-flex cursor-pointer items-center rounded-xl border px-2.5 py-1.5 text-[11px] transition ${
                  headphonesMode
                    ? 'border-emerald-400/45 bg-emerald-400/18 text-emerald-100'
                    : 'border-white/12 bg-white/[0.04] text-white/60 hover:text-white'
                }`}
              >
                Audífonos
              </button>
            </div>
          </div>

          {/* Search & Download via yt-dlp (or instant match from 425 local catalog) */}
          <form onSubmit={handleSearchSubmit} className="mb-3 space-y-1.5">
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar o descargar canción (máx 10m)…"
                aria-label="Buscar o descargar canción"
                className="min-w-0 flex-1 rounded-xl border border-white/12 bg-white/[0.05] px-3 py-1.5 text-xs text-white placeholder:text-white/40 focus:border-white/30 focus:outline-none"
              />
              <button
                type="submit"
                className="inline-flex shrink-0 cursor-pointer items-center rounded-xl border border-white/18 bg-white/12 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-white/20"
              >
                Poner
              </button>
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-[11px] text-white/60">
              <input
                type="checkbox"
                checked={searchPartyMode}
                onChange={(e) => setSearchPartyMode(e.target.checked)}
                className="h-3.5 w-3.5 accent-fuchsia-400"
              />
              <span>Abrir en Modo Fiesta (colores + karaoke 3D)</span>
            </label>
          </form>

          {/* 2-Tab Catalog Switcher: Local Base/Downloads vs SpotifyUltimate Karaoke 425 */}
          <div className="mb-2 grid grid-cols-2 gap-1 rounded-xl border border-white/10 bg-white/[0.03] p-1">
            <button
              type="button"
              onClick={() => setLibraryTab('local')}
              className={`cursor-pointer rounded-lg py-1.5 text-[11px] font-medium transition ${
                libraryTab === 'local'
                  ? 'bg-white/14 text-white'
                  : 'text-white/55 hover:text-white/85'
              }`}
            >
              Ambiente ({localTracks.length})
            </button>
            <button
              type="button"
              onClick={() => setLibraryTab('karaoke')}
              className={`cursor-pointer rounded-lg py-1.5 text-[11px] font-medium transition ${
                libraryTab === 'karaoke'
                  ? 'bg-fuchsia-500/28 text-fuchsia-100'
                  : 'text-white/55 hover:text-white/85'
              }`}
            >
              Karaoke ({karaokeTracks.length})
            </button>
          </div>

          {libraryTab === 'karaoke' && karaokeTracks.length > 0 && (
            <input
              type="search"
              value={catalogFilter}
              onChange={(e) => setCatalogFilter(e.target.value)}
              placeholder="Filtrar tus canciones con karaoke…"
              aria-label="Filtrar catálogo karaoke"
              className="mb-2 w-full rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-white placeholder:text-white/40 focus:border-fuchsia-400/40 focus:outline-none"
            />
          )}

          {/* Track List */}
          <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
            {filteredVisibleTracks.length === 0 ? (
              <p className="py-4 text-center text-xs text-white/45">
                {libraryTab === 'karaoke'
                  ? 'Sin coincidencias en el catálogo karaoke.'
                  : 'Aún no hay pistas locales.'}
              </p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {filteredVisibleTracks.map((tr) => {
                  const isCurrent = currentTrack?.id === tr.id
                  const isSpotifyCatalog = tr.source === 'spotify_local'
                  return (
                    <li
                      key={tr.id}
                      className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 text-xs transition ${
                        isCurrent
                          ? 'border-fuchsia-400/45 bg-white/10'
                          : 'border-white/[0.07] bg-white/[0.03] hover:bg-white/[0.06]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          void playTrack(tr, {
                            crossfade: true,
                            musicMode: isSpotifyCatalog ? true : undefined,
                          })
                        }
                        className="min-w-0 flex-1 cursor-pointer text-left"
                      >
                        <div className="flex items-center gap-1.5">
                          <p className="truncate font-medium text-white">{tr.title}</p>
                          {tr.hasLyrics && (
                            <span
                              title="Letra sincronizada sílaba por sílaba"
                              className="shrink-0 rounded bg-cyan-400/15 px-1 py-0.5 text-[9px] font-medium text-cyan-200"
                            >
                              LRC
                            </span>
                          )}
                        </div>
                        <p className="truncate text-[10px] text-white/45">
                          {tr.artist || 'Biblioteca'} · {formatDuration(tr.durationSec)}
                        </p>
                      </button>

                      {!isSpotifyCatalog && (
                        <>
                          <button
                            type="button"
                            onClick={() => void toggleTrackBase(tr.id)}
                            aria-label={
                              tr.isBase
                                ? `Quitar ${tr.title} de la rotación base`
                                : `Añadir ${tr.title} a la rotación base`
                            }
                            title={tr.isBase ? 'En rotación base al azar' : 'Agregar a rotación base'}
                            className={`inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg px-1.5 py-1 text-xs transition ${
                              tr.isBase ? 'text-amber-300' : 'text-white/30 hover:text-white/75'
                            }`}
                          >
                            ★
                          </button>

                          <button
                            type="button"
                            onClick={() => void deleteTrack(tr.id)}
                            aria-label={`Eliminar ${tr.title}`}
                            title="Eliminar de biblioteca"
                            className="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg px-1.5 py-1 text-[11px] text-white/35 transition hover:text-[#ff6b86]"
                          >
                            ✕
                          </button>
                        </>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </aside>
      )}
    </>
  )
}
