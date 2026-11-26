package application

import (
	"context"
	crand "crypto/rand"
	"encoding/hex"
	"fmt"
	"log"
	mrand "math/rand/v2"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"agi-sera/backend/internal/music/domain"
)

// PlayRequestResult tells callers whether a track (or Artist Radio queue) is immediately playable
// from local cache or a background download job was started to prepare it.
type PlayRequestResult struct {
	ImmediateTrack *domain.Track       `json:"track,omitempty"`
	Queue          []domain.Track      `json:"queue,omitempty"`
	ArtistLabel    string              `json:"artistLabel,omitempty"`
	Job            *domain.DownloadJob `json:"job,omitempty"`
	MusicMode      bool                `json:"musicMode"`
}

// ManageMusicUseCase orchestrates local music library lookup, optional read-only SpotifyUltimate
// catalog with synced karaoke lyrics, random base selection, and async yt-dlp download jobs.
type ManageMusicUseCase struct {
	repo       domain.LibraryRepositoryPort
	downloader domain.AudioDownloaderPort
	external   domain.ExternalCatalogPort
	lyricsSync domain.LyricsSyncProviderPort

	mu         sync.RWMutex
	jobs       map[string]*domain.DownloadJob
	lyricsJobs map[string]*domain.LyricsSyncState
}

func NewManageMusicUseCase(
	repo domain.LibraryRepositoryPort,
	downloader domain.AudioDownloaderPort,
	external domain.ExternalCatalogPort,
	lyricsSync domain.LyricsSyncProviderPort,
) *ManageMusicUseCase {
	return &ManageMusicUseCase{
		repo:       repo,
		downloader: downloader,
		external:   external,
		lyricsSync: lyricsSync,
		jobs:       make(map[string]*domain.DownloadJob),
		lyricsJobs: make(map[string]*domain.LyricsSyncState),
	}
}

func newShortID(prefix string) string {
	var b [6]byte
	_, _ = crand.Read(b[:])
	return prefix + "_" + hex.EncodeToString(b[:])
}

func (uc *ManageMusicUseCase) ListTracks(ctx context.Context) ([]domain.Track, error) {
	tracks, err := uc.repo.List(ctx)
	if err != nil {
		return nil, err
	}
	for i := range tracks {
		if tracks[i].Source == "" {
			tracks[i].Source = "local"
		}
	}
	// Base tracks first, then most recently added local tracks.
	sort.SliceStable(tracks, func(i, j int) bool {
		if tracks[i].IsBase != tracks[j].IsBase {
			return tracks[i].IsBase
		}
		return tracks[i].CreatedAt.After(tracks[j].CreatedAt)
	})

	if uc.external != nil {
		if extTracks, extErr := uc.external.List(ctx); extErr == nil && len(extTracks) > 0 {
			tracks = append(tracks, extTracks...)
		}
	}
	return tracks, nil
}

func (uc *ManageMusicUseCase) GetTrackAudioPath(ctx context.Context, id string) (domain.Track, string, error) {
	if uc.external != nil {
		if tr, p, ok := uc.external.GetByID(ctx, id); ok {
			return tr, p, nil
		}
	}
	tr, ok, err := uc.repo.GetByID(ctx, id)
	if err != nil {
		return domain.Track{}, "", err
	}
	if !ok {
		return domain.Track{}, "", fmt.Errorf("track not found: %s", id)
	}
	p, err := uc.repo.AudioPath(tr.FileName)
	if err != nil {
		return domain.Track{}, "", err
	}
	return tr, p, nil
}

func (uc *ManageMusicUseCase) GetTrackLyrics(ctx context.Context, id string) (*domain.SyncedLyrics, bool, error) {
	if uc.external != nil {
		if lyrics, ok, err := uc.external.GetLyrics(ctx, id); err == nil && ok {
			return lyrics, true, nil
		}
	}
	if lyrics, ok, err := uc.repo.LoadLyrics(ctx, id); err == nil && ok {
		return lyrics, true, nil
	}
	return nil, false, nil
}

func (uc *ManageMusicUseCase) GetLyricsSyncState(trackID string) (domain.LyricsSyncState, bool) {
	uc.mu.RLock()
	defer uc.mu.RUnlock()
	st, ok := uc.lyricsJobs[trackID]
	if !ok {
		return domain.LyricsSyncState{}, false
	}
	return *st, true
}

// EnsureLyricsForTrack kicks off background lyrics sync for a local downloaded track that doesn't have lyrics yet.
func (uc *ManageMusicUseCase) EnsureLyricsForTrack(ctx context.Context, trackID string) (domain.LyricsSyncState, bool) {
	if uc.lyricsSync == nil || trackID == "" || strings.HasPrefix(trackID, "sp_") {
		return domain.LyricsSyncState{}, false
	}
	if st, ok := uc.GetLyricsSyncState(trackID); ok {
		return st, true
	}
	tr, ok, err := uc.repo.GetByID(ctx, trackID)
	if err != nil || !ok || tr.IsBase || tr.HasLyrics {
		return domain.LyricsSyncState{}, false
	}
	audioPath, pathErr := uc.repo.AudioPath(tr.FileName)
	if pathErr != nil || audioPath == "" {
		return domain.LyricsSyncState{}, false
	}
	uc.StartLyricsSync(tr, audioPath)
	return uc.GetLyricsSyncState(trackID)
}

// StartLyricsSync kicks off background multi-source + calibrated/streaming Whisper GPU lyric sync for a local track.
func (uc *ManageMusicUseCase) StartLyricsSync(track domain.Track, audioPath string) {
	if uc.lyricsSync == nil || track.ID == "" || audioPath == "" || track.IsBase {
		return
	}
	absPath := audioPath
	if resolved, err := filepath.Abs(audioPath); err == nil {
		absPath = resolved
	}

	uc.mu.Lock()
	if existing, ok := uc.lyricsJobs[track.ID]; ok && (existing.Status == "fetching" || existing.Status == "aligning" || existing.Status == "ready") {
		uc.mu.Unlock()
		return
	}
	uc.lyricsJobs[track.ID] = &domain.LyricsSyncState{
		TrackID:    track.ID,
		TrackTitle: track.Title,
		Status:     "fetching",
		Message:    fmt.Sprintf("Buscando y sincronizando letra de «%s»…", track.Title),
		UpdatedAt:  time.Now(),
	}
	uc.mu.Unlock()

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
		defer cancel()

		onPartial := func(partial *domain.SyncedLyrics, source string) {
			if partial == nil || len(partial.Lines) == 0 {
				return
			}
			_ = uc.repo.SaveLyrics(ctx, track.ID, partial)
			uc.mu.Lock()
			uc.lyricsJobs[track.ID] = &domain.LyricsSyncState{
				TrackID:    track.ID,
				TrackTitle: track.Title,
				Status:     "aligning",
				Source:     source,
				LinesCount: len(partial.Lines),
				Message:    fmt.Sprintf("Sincronizando en vivo (%d líneas)…", len(partial.Lines)),
				UpdatedAt:  time.Now(),
			}
			uc.mu.Unlock()
		}

		lyricsDoc, source, err := uc.lyricsSync.FetchAndSync(ctx, track, absPath, onPartial)
		if err != nil || lyricsDoc == nil || len(lyricsDoc.Lines) == 0 {
			uc.mu.Lock()
			uc.lyricsJobs[track.ID] = &domain.LyricsSyncState{
				TrackID:    track.ID,
				TrackTitle: track.Title,
				Status:     "unavailable",
				Message:    "Sin letra sincronizada disponible",
				UpdatedAt:  time.Now(),
			}
			uc.mu.Unlock()
			return
		}

		if saveErr := uc.repo.SaveLyrics(ctx, track.ID, lyricsDoc); saveErr == nil {
			updatedTrack := track
			updatedTrack.HasLyrics = true
			_ = uc.repo.Save(ctx, updatedTrack)
		}

		uc.mu.Lock()
		uc.lyricsJobs[track.ID] = &domain.LyricsSyncState{
			TrackID:    track.ID,
			TrackTitle: track.Title,
			Status:     "ready",
			Source:     source,
			LinesCount: len(lyricsDoc.Lines),
			Message:    fmt.Sprintf("Letra lista (%s)", source),
			UpdatedAt:  time.Now(),
		}
		uc.mu.Unlock()
	}()
}

// PickRandomPartyTrack picks a random track with synced karaoke lyrics for instant Modo Fiesta.
func (uc *ManageMusicUseCase) PickRandomPartyTrack(ctx context.Context) (domain.Track, bool) {
	if uc.external != nil {
		if ext, err := uc.external.List(ctx); err == nil && len(ext) > 0 {
			withLyrics := make([]domain.Track, 0, len(ext))
			for _, tr := range ext {
				if tr.HasLyrics {
					withLyrics = append(withLyrics, tr)
				}
			}
			if len(withLyrics) > 0 {
				return withLyrics[mrand.IntN(len(withLyrics))], true
			}
			return ext[mrand.IntN(len(ext))], true
		}
	}
	if tr, ok, err := uc.PickRandomBase(ctx, ""); err == nil && ok {
		return tr, true
	}
	return domain.Track{}, false
}

func (uc *ManageMusicUseCase) PickRandomBase(ctx context.Context, excludeID string) (domain.Track, bool, error) {
	tracks, err := uc.repo.List(ctx)
	if err != nil || len(tracks) == 0 {
		return domain.Track{}, false, err
	}
	pool := make([]domain.Track, 0, len(tracks))
	for _, tr := range tracks {
		if tr.IsBase && tr.ID != excludeID {
			pool = append(pool, tr)
		}
	}
	if len(pool) == 0 {
		for _, tr := range tracks {
			if tr.IsBase {
				pool = append(pool, tr)
			}
		}
	}
	if len(pool) == 0 {
		for _, tr := range tracks {
			if tr.ID != excludeID {
				pool = append(pool, tr)
			}
		}
	}
	if len(pool) == 0 {
		pool = tracks
	}
	return pool[mrand.IntN(len(pool))], true, nil
}

func (uc *ManageMusicUseCase) SetBaseTrack(ctx context.Context, id string, isBase bool) (domain.Track, error) {
	tr, ok, err := uc.repo.GetByID(ctx, id)
	if err != nil {
		return domain.Track{}, err
	}
	if !ok {
		return domain.Track{}, fmt.Errorf("track not found: %s", id)
	}
	tr.IsBase = isBase
	if err := uc.repo.Save(ctx, tr); err != nil {
		return domain.Track{}, err
	}
	return tr, nil
}

func (uc *ManageMusicUseCase) DeleteTrack(ctx context.Context, id string) error {
	return uc.repo.Delete(ctx, id)
}

func (uc *ManageMusicUseCase) GetJob(jobID string) (domain.DownloadJob, bool) {
	uc.mu.RLock()
	defer uc.mu.RUnlock()
	j, ok := uc.jobs[jobID]
	if !ok {
		return domain.DownloadJob{}, false
	}
	copyJob := *j
	if j.Track != nil {
		trCopy := *j.Track
		copyJob.Track = &trCopy
	}
	return copyJob, true
}

func (uc *ManageMusicUseCase) ActiveJobs() []domain.DownloadJob {
	uc.mu.RLock()
	defer uc.mu.RUnlock()
	out := make([]domain.DownloadJob, 0, len(uc.jobs))
	cutoff := time.Now().Add(-90 * time.Second)
	for _, j := range uc.jobs {
		if j.Status == domain.StatusSearching || j.Status == domain.StatusDownloading || j.Status == domain.StatusNormalizing || j.UpdatedAt.After(cutoff) {
			copyJob := *j
			if j.Track != nil {
				trCopy := *j.Track
				copyJob.Track = &trCopy
			}
			out = append(out, copyJob)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].UpdatedAt.After(out[j].UpdatedAt)
	})
	return out
}

// SearchLibrary lets Sera search across all 425+ local tracks with fuzzy matching or pull a fresh random karaoke sample.
func (uc *ManageMusicUseCase) SearchLibrary(ctx context.Context, query string, randomSample bool, limit int) ([]domain.Track, int, error) {
	all, err := uc.ListTracks(ctx)
	if err != nil {
		return nil, 0, err
	}
	if limit <= 0 || limit > 30 {
		limit = 15
	}
	trimmed := strings.TrimSpace(query)
	if trimmed != "" {
		found := domain.SearchLocalTracks(trimmed, all, limit)
		return found, len(all), nil
	}
	if randomSample {
		pool := make([]domain.Track, len(all))
		copy(pool, all)
		mrand.Shuffle(len(pool), func(i, j int) { pool[i], pool[j] = pool[j], pool[i] })
		if len(pool) > limit {
			pool = pool[:limit]
		}
		return pool, len(all), nil
	}
	if len(all) > limit {
		return all[:limit], len(all), nil
	}
	return all, len(all), nil
}

// RequestPlay checks local cache first (smart fuzzy song match + Artist Radio queue);
// otherwise starts an async yt-dlp search + download + normalization job with live progress updates.
func (uc *ManageMusicUseCase) RequestPlay(
	ctx context.Context,
	rawQuery string,
	musicMode bool,
	markAsBase bool,
	byArtist bool,
) (PlayRequestResult, error) {
	query := strings.TrimSpace(rawQuery)
	if query == "" {
		return PlayRequestResult{}, fmt.Errorf("la búsqueda de música no puede estar vacía")
	}

	// 1. Instant local match across BOTH AGI-Sera library AND read-only SpotifyUltimate catalog (<10ms!)
	if allTracks, err := uc.ListTracks(ctx); err == nil {
		if byArtist {
			artistTracks := domain.FindTracksByArtist(query, allTracks)
			if len(artistTracks) > 0 {
				first := artistTracks[0]
				return PlayRequestResult{
					ImmediateTrack: &first,
					Queue:          artistTracks,
					ArtistLabel:    query,
					MusicMode:      musicMode,
				}, nil
			}
		} else {
			if matched, score := domain.FindLocalMatch(query, allTracks); score >= 0.72 {
				if markAsBase && matched.Source != "spotify_local" && !matched.IsBase {
					matched.IsBase = true
					_ = uc.repo.Save(ctx, matched)
				}
				trCopy := matched
				return PlayRequestResult{
					ImmediateTrack: &trCopy,
					MusicMode:      musicMode,
				}, nil
			}
			// Smart auto-detection: if the user typed/asked ONLY an artist name we already have locally
			// (e.g. "Karol G", "Avicii"), start their local Artist Radio queue immediately!
			artistTracks := domain.FindTracksByArtist(query, allTracks)
			if len(artistTracks) > 0 && len(strings.Fields(domain.NormalizeText(query))) <= 3 {
				first := artistTracks[0]
				return PlayRequestResult{
					ImmediateTrack: &first,
					Queue:          artistTracks,
					ArtistLabel:    query,
					MusicMode:      musicMode,
				}, nil
			}
		}
	}

	// 2. Deduplicate an already-running download for the same normalized query
	normQuery := domain.NormalizeText(query)
	uc.mu.Lock()
	for _, existing := range uc.jobs {
		if (existing.Status == domain.StatusSearching || existing.Status == domain.StatusDownloading || existing.Status == domain.StatusNormalizing) &&
			domain.NormalizeText(existing.Query) == normQuery {
			existing.MusicMode = musicMode
			copyJob := *existing
			uc.mu.Unlock()
			return PlayRequestResult{
				Job:         &copyJob,
				ArtistLabel: existing.ArtistLabel,
				MusicMode:   musicMode,
			}, nil
		}
	}

	jobID := newShortID("job")
	artistLabel := ""
	if byArtist {
		artistLabel = query
	}
	job := &domain.DownloadJob{
		ID:          jobID,
		Query:       query,
		Status:      domain.StatusSearching,
		Percent:     6,
		Message:     fmt.Sprintf("Buscando «%s»…", query),
		MusicMode:   musicMode,
		IsBase:      markAsBase,
		ArtistLabel: artistLabel,
		UpdatedAt:   time.Now(),
	}
	uc.jobs[jobID] = job
	uc.pruneOldJobsLocked()
	initialCopy := *job
	uc.mu.Unlock()

	go uc.runDownloadJob(jobID, query, markAsBase, artistLabel)

	return PlayRequestResult{
		Job:         &initialCopy,
		ArtistLabel: artistLabel,
		MusicMode:   musicMode,
	}, nil
}

func (uc *ManageMusicUseCase) pruneOldJobsLocked() {
	if len(uc.jobs) <= 32 {
		return
	}
	cutoff := time.Now().Add(-10 * time.Minute)
	for id, j := range uc.jobs {
		if (j.Status == domain.StatusReady || j.Status == domain.StatusError) && j.UpdatedAt.Before(cutoff) {
			delete(uc.jobs, id)
		}
	}
}

func (uc *ManageMusicUseCase) updateJob(jobID string, mutate func(j *domain.DownloadJob)) {
	uc.mu.Lock()
	defer uc.mu.Unlock()
	if j, ok := uc.jobs[jobID]; ok {
		mutate(j)
		j.UpdatedAt = time.Now()
	}
}

func (uc *ManageMusicUseCase) runDownloadJob(jobID, query string, markAsBase bool, artistLabel string) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()

	searchQuery := query
	if artistLabel != "" {
		searchQuery = artistLabel + " official audio"
	}

	// Search slightly wider so after enforcing the strict 10-minute ceiling we still have great matches.
	candidates, err := uc.downloader.Search(ctx, searchQuery, 8)
	if err != nil || len(candidates) == 0 {
		msg := "No encontré esa canción en YouTube."
		errStr := "sin resultados"
		if err != nil {
			errStr = err.Error()
		}
		log.Printf("[music] search failed job=%s query=%q err=%s", jobID, query, errStr)
		uc.updateJob(jobID, func(j *domain.DownloadJob) {
			j.Status = domain.StatusError
			j.Error = errStr
			j.Message = msg
		})
		return
	}

	// Hard filter: reject livestreams (0s) and any track longer than 10 minutes (600s).
	eligible := make([]domain.SearchCandidate, 0, len(candidates))
	for _, cand := range candidates {
		if domain.IsAllowedCandidate(cand) {
			eligible = append(eligible, cand)
		}
	}
	if len(eligible) == 0 {
		uc.updateJob(jobID, func(j *domain.DownloadJob) {
			j.Status = domain.StatusError
			j.Error = "solo se encontraron pistas mayores a 10 minutos o transmisiones en vivo"
			j.Message = "Esa búsqueda solo devolvió videos de más de 10 minutos. Prueba con una canción específica."
		})
		return
	}
	candidates = eligible

	sort.SliceStable(candidates, func(i, j int) bool {
		return domain.ScoreCandidate(query, candidates[i]) > domain.ScoreCandidate(query, candidates[j])
	})

	// When building an Artist Radio from YouTube, collect 2 extra distinct song titles for on-demand queue
	var pendingArtistQueries []string
	if artistLabel != "" && len(candidates) > 1 {
		firstNorm := domain.NormalizeText(candidates[0].Title)
		seen := map[string]bool{firstNorm: true}
		for _, extra := range candidates[1:] {
			nt := domain.NormalizeText(extra.Title)
			if nt == "" || seen[nt] {
				continue
			}
			seen[nt] = true
			pendingArtistQueries = append(pendingArtistQueries, extra.Title)
			if len(pendingArtistQueries) >= 3 {
				break
			}
		}
	}

	// Re-check local library by exact SourceURL / Title in case it already exists under another query
	if tracks, listErr := uc.repo.List(ctx); listErr == nil {
		for _, cand := range candidates[:1] {
			for _, tr := range tracks {
				if (tr.SourceURL != "" && tr.SourceURL == cand.URL) ||
					(domain.NormalizeText(tr.Title) == domain.NormalizeText(cand.Title) && tr.Title != "") {
					trCopy := tr
					uc.updateJob(jobID, func(j *domain.DownloadJob) {
						j.Status = domain.StatusReady
						j.Percent = 100
						j.Title = trCopy.Title
						j.Artist = trCopy.Artist
						j.Track = &trCopy
						j.Message = fmt.Sprintf("Lista: %s", trCopy.Title)
					})
					return
				}
			}
		}
	}

	var lastErr error
	maxAttempts := 2
	if len(candidates) < maxAttempts {
		maxAttempts = len(candidates)
	}

	for _, cand := range candidates[:maxAttempts] {
		trackID := newShortID("trk")
		fileName := trackID + ".m4a"
		destPath, pathErr := uc.repo.AudioPath(fileName)
		if pathErr != nil {
			lastErr = pathErr
			continue
		}

		cleanArtist := strings.TrimSpace(strings.TrimSuffix(cand.Channel, " - Topic"))
		uc.updateJob(jobID, func(j *domain.DownloadJob) {
			j.Title = cand.Title
			j.Artist = cleanArtist
			j.Status = domain.StatusDownloading
			j.Percent = 12
			j.Message = fmt.Sprintf("Preparando «%s»…", cand.Title)
		})

		dlErr := uc.downloader.DownloadAndNormalize(ctx, cand, destPath, func(st domain.DownloadStatus, pct int, msg string) {
			uc.updateJob(jobID, func(j *domain.DownloadJob) {
				j.Status = st
				j.Percent = pct
				j.Message = msg
			})
		})
		if dlErr != nil {
			lastErr = dlErr
			log.Printf("[music] attempt failed job=%s url=%s err=%v", jobID, cand.URL, dlErr)
			continue
		}

		track := domain.Track{
			ID:          trackID,
			Title:       cand.Title,
			Artist:      cleanArtist,
			DurationSec: cand.DurationSec,
			FileName:    fileName,
			SourceURL:   cand.URL,
			Query:       query,
			IsBase:      markAsBase,
			CreatedAt:   time.Now().UTC(),
		}
		if saveErr := uc.repo.Save(ctx, track); saveErr != nil {
			lastErr = saveErr
			continue
		}

		log.Printf("[music] ready job=%s id=%s title=%q artist=%q base=%v", jobID, track.ID, track.Title, track.Artist, track.IsBase)
		// Kick off background multi-source + Whisper GPU lyric sync without delaying playback!
		uc.StartLyricsSync(track, destPath)

		trCopy := track
		uc.updateJob(jobID, func(j *domain.DownloadJob) {
			j.Status = domain.StatusReady
			j.Percent = 100
			j.Title = trCopy.Title
			j.Artist = trCopy.Artist
			j.Track = &trCopy
			j.PendingArtistQueries = pendingArtistQueries
			j.Message = fmt.Sprintf("Lista para sonar: %s", trCopy.Title)
		})
		return
	}

	errMsg := "No se pudo descargar el audio."
	if lastErr != nil {
		errMsg = lastErr.Error()
	}
	uc.updateJob(jobID, func(j *domain.DownloadJob) {
		j.Status = domain.StatusError
		j.Error = errMsg
		j.Message = "Error preparando la música."
	})
}
