import type {
  LyricsSyncStatus,
  MusicDownloadJob,
  MusicLibraryResponse,
  MusicTrack,
  PlayMusicResponse,
  SyncedLyrics,
} from '../../domain/MusicTypes'

const API_BASE = ''

export class MusicApiClient {
  async fetchLibrary(): Promise<MusicLibraryResponse> {
    const resp = await fetch(`${API_BASE}/api/v1/music/library`)
    if (!resp.ok) {
      throw new Error(`No se pudo cargar la biblioteca musical (HTTP ${resp.status})`)
    }
    return (await resp.json()) as MusicLibraryResponse
  }

  async requestPlay(
    query: string,
    options?: { musicMode?: boolean; isBase?: boolean; byArtist?: boolean },
  ): Promise<PlayMusicResponse> {
    const resp = await fetch(`${API_BASE}/api/v1/music/play`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query,
        musicMode: Boolean(options?.musicMode),
        isBase: Boolean(options?.isBase),
        byArtist: Boolean(options?.byArtist),
      }),
    })
    if (!resp.ok) {
      const msg = (await resp.text()).trim()
      throw new Error(msg || `Error preparando música (HTTP ${resp.status})`)
    }
    return (await resp.json()) as PlayMusicResponse
  }

  async fetchJob(jobId: string): Promise<MusicDownloadJob> {
    const resp = await fetch(`${API_BASE}/api/v1/music/jobs/${encodeURIComponent(jobId)}`)
    if (!resp.ok) {
      throw new Error(`Job no encontrado (HTTP ${resp.status})`)
    }
    return (await resp.json()) as MusicDownloadJob
  }

  async setBaseTrack(trackId: string, isBase: boolean): Promise<MusicTrack> {
    const resp = await fetch(`${API_BASE}/api/v1/music/tracks/${encodeURIComponent(trackId)}/base`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isBase }),
    })
    if (!resp.ok) {
      throw new Error(`No se pudo actualizar la pista (HTTP ${resp.status})`)
    }
    return (await resp.json()) as MusicTrack
  }

  async deleteTrack(trackId: string): Promise<void> {
    const resp = await fetch(`${API_BASE}/api/v1/music/tracks/${encodeURIComponent(trackId)}`, {
      method: 'DELETE',
    })
    if (!resp.ok) {
      throw new Error(`No se pudo eliminar la pista (HTTP ${resp.status})`)
    }
  }

  streamUrl(trackId: string): string {
    return `${API_BASE}/api/v1/music/stream/${encodeURIComponent(trackId)}`
  }

  async fetchLyrics(trackId: string): Promise<SyncedLyrics | null> {
    const resp = await fetch(`${API_BASE}/api/v1/music/lyrics/${encodeURIComponent(trackId)}`)
    if (resp.status === 204 || resp.status === 404) {
      return null
    }
    if (!resp.ok) {
      return null
    }
    return (await resp.json()) as SyncedLyrics
  }

  async fetchLyricsStatus(trackId: string): Promise<LyricsSyncStatus | null> {
    const resp = await fetch(`${API_BASE}/api/v1/music/lyrics-status/${encodeURIComponent(trackId)}`)
    if (!resp.ok) return null
    return (await resp.json()) as LyricsSyncStatus
  }
}
