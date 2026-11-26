export type DownloadStatus = 'searching' | 'downloading' | 'normalizing' | 'ready' | 'error'

export type MusicPlaybackMode = 'ambient' | 'music_mode'

export type MusicControlAction =
  | 'pause'
  | 'resume'
  | 'next'
  | 'previous'
  | 'stop'
  | 'volume_up'
  | 'volume_down'
  | 'enter_music_mode'
  | 'exit_music_mode'
  | 'toggle_base'

export interface MusicTrack {
  readonly id: string
  readonly title: string
  readonly artist: string
  readonly durationSec: number
  readonly fileName: string
  readonly source?: 'local' | 'spotify_local'
  readonly hasLyrics?: boolean
  readonly sourceUrl?: string
  readonly query?: string
  readonly isBase: boolean
  readonly createdAt: string
}

export interface LyricSyllable {
  readonly text: string
  readonly start_ms: number
  readonly end_ms: number
  readonly is_part_of_word?: boolean
}

export interface LyricLine {
  readonly text: string
  readonly start_ms: number
  readonly end_ms: number
  readonly syllables?: readonly LyricSyllable[]
}

export interface SyncedLyrics {
  readonly sync_type: string
  readonly language?: string
  readonly offset_ms: number
  readonly duration_ms: number
  readonly lines: readonly LyricLine[]
}

export interface LyricsSyncStatus {
  readonly trackId: string
  readonly trackTitle?: string
  readonly status: 'fetching' | 'aligning' | 'ready' | 'unavailable'
  readonly source?: string
  readonly linesCount?: number
  readonly message?: string
}

export interface MusicDownloadJob {
  readonly id: string
  readonly query: string
  readonly status: DownloadStatus
  readonly percent: number
  readonly title?: string
  readonly artist?: string
  readonly message: string
  readonly error?: string
  readonly musicMode: boolean
  readonly isBase: boolean
  readonly artistLabel?: string
  readonly pendingArtistQueries?: readonly string[]
  readonly track?: MusicTrack
  readonly updatedAt: string
}

export interface PlayMusicResponse {
  readonly track?: MusicTrack
  readonly queue?: readonly MusicTrack[]
  readonly artistLabel?: string
  readonly job?: MusicDownloadJob
  readonly musicMode: boolean
}

export interface MusicLibraryResponse {
  readonly tracks: MusicTrack[]
  readonly activeJobs: MusicDownloadJob[]
}

export interface MusicAudioSample {
  bass: number
  mid: number
  treble: number
  rms: number
  active: boolean
  musicMode: boolean
  clapPulse: number
}
