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

// PlayRequestResult tells callers whether a track (or Artist Radio / DJ Vibe Set queue) is immediately playable
// from local cache or a background download job was started to prepare it.
type PlayRequestResult struct {
	ImmediateTrack *domain.Track       `json:"track,omitempty"`
	Queue          []domain.Track      `json:"queue,omitempty"`
	ArtistLabel    string              `json:"artistLabel,omitempty"`
	VibeKey        string              `json:"vibeKey,omitempty"`
	VibeLabel      string              `json:"vibeLabel,omitempty"`
	IsDJSet        bool                `json:"isDjSet,omitempty"`
	Job            *domain.DownloadJob `json:"job,omitempty"`
	MusicMode      bool                `json:"musicMode"`
}

// ManageMusicUseCase orchestrates local music library lookup, optional read-only SpotifyUltimate
// catalog with synced karaoke lyrics, semantic vibe/mood sets, random base selection, and async yt-dlp jobs.
type ManageMusicUseCase struct {
	repo           domain.LibraryRepositoryPort
	downloader     domain.AudioDownloaderPort
	external       domain.ExternalCatalogPort
	lyricsSync     domain.LyricsSyncProviderPort
	vibeRepo       domain.VibeRepositoryPort
	vibeClassifier domain.VibeTagClassifierPort
	vibeReranker   domain.VibeRerankerPort

	mu            sync.RWMutex
	vibeSaveMu    sync.Mutex
	lyricsSyncSem chan struct{}
	downloadSem   chan struct{}
	jobs          map[string]*domain.DownloadJob
	lyricsJobs    map[string]*domain.LyricsSyncState
	lyricsCancels map[string]context.CancelFunc
	vibes         map[string]domain.TrackVibeProfile
}

func NewManageMusicUseCase(
	repo domain.LibraryRepositoryPort,
	downloader domain.AudioDownloaderPort,
	external domain.ExternalCatalogPort,
	lyricsSync domain.LyricsSyncProviderPort,
) *ManageMusicUseCase {
	return &ManageMusicUseCase{
		repo:          repo,
		downloader:    downloader,
		external:      external,
		lyricsSync:    lyricsSync,
		lyricsSyncSem: make(chan struct{}, 1),
		downloadSem:   make(chan struct{}, 2),
		jobs:          make(map[string]*domain.DownloadJob),
		lyricsJobs:    make(map[string]*domain.LyricsSyncState),
		lyricsCancels: make(map[string]context.CancelFunc),
		vibes:         make(map[string]domain.TrackVibeProfile),
	}
}

// ConfigureVibes loads cached semantic track moods/vibes and classifies any uncached tracks in the background.
func (uc *ManageMusicUseCase) ConfigureVibes(repo domain.VibeRepositoryPort, classifier domain.VibeTagClassifierPort) {
	uc.mu.Lock()
	uc.vibeRepo = repo
	uc.vibeClassifier = classifier
	if repo != nil {
		if loaded, err := repo.LoadAll(); err == nil && len(loaded) > 0 {
			uc.vibes = loaded
		}
	}
	cachedCount := len(uc.vibes)
	uc.mu.Unlock()

	log.Printf("[music-vibes] loaded %d cached track vibe profiles", cachedCount)
	if classifier != nil {
		go uc.indexMissingVibesAsync()
	}
}

// SetVibeReranker injects the optional TypeSafe JEV System One reranker for lyric-aware DJ curation.
func (uc *ManageMusicUseCase) SetVibeReranker(reranker domain.VibeRerankerPort) {
	uc.mu.Lock()
	uc.vibeReranker = reranker
	uc.mu.Unlock()
}

func (uc *ManageMusicUseCase) extractTrackLyricSnippet(ctx context.Context, trackID string) string {
	doc, ok, err := uc.GetTrackLyrics(ctx, trackID)
	if err != nil || !ok || doc == nil {
		return ""
	}
	return domain.ExtractLyricSnippet(doc)
}

func (uc *ManageMusicUseCase) indexMissingVibesAsync() {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()

	tracks, err := uc.ListTracks(ctx)
	if err != nil || len(tracks) == 0 {
		return
	}

	uc.mu.RLock()
	classifier := uc.vibeClassifier
	repo := uc.vibeRepo
	missing := make([]domain.Track, 0, len(tracks))
	for _, tr := range tracks {
		if tr.IsBase {
			continue
		}
		if _, ok := uc.vibes[tr.ID]; !ok {
			missing = append(missing, tr)
		}
	}
	uc.mu.RUnlock()

	if classifier == nil || len(missing) == 0 {
		return
	}

	for i := range missing {
		if missing[i].HasLyrics {
			missing[i].LyricSnippet = uc.extractTrackLyricSnippet(ctx, missing[i].ID)
		}
	}

	log.Printf("[music-vibes] indexing %d uncached tracks in parallel batches...", len(missing))
	const batchSize = 25
	sem := make(chan struct{}, 4)
	var wg sync.WaitGroup
	var countMu sync.Mutex
	classifiedTotal := 0

	for start := 0; start < len(missing); start += batchSize {
		end := start + batchSize
		if end > len(missing) {
			end = len(missing)
		}
		batch := missing[start:end]
		sIdx, eIdx := start, end
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer wg.Done()
			defer func() { <-sem }()

			profiles, batchErr := classifier.ClassifyBatch(ctx, batch)
			if batchErr != nil {
				log.Printf("[music-vibes] batch %d..%d failed: %v", sIdx, eIdx, batchErr)
				return
			}
			if len(profiles) == 0 {
				return
			}

			uc.mu.Lock()
			for _, p := range profiles {
				uc.vibes[p.TrackID] = p
			}
			uc.mu.Unlock()

			countMu.Lock()
			classifiedTotal += len(profiles)
			totalNow := classifiedTotal
			countMu.Unlock()

			if repo != nil {
				// Serialize disk persistence & snapshot freshly under vibeSaveMu so older snapshots
				// can never overwrite newer concurrent batch writes!
				uc.vibeSaveMu.Lock()
				snapshot := uc.snapshotVibes()
				_ = repo.SaveAll(snapshot)
				uc.vibeSaveMu.Unlock()
			}
			log.Printf("[music-vibes] batch %d..%d ok (+%d, total=%d)", sIdx, eIdx, len(profiles), totalNow)
		}()
	}
	wg.Wait()
	log.Printf("[music-vibes] finished indexing +%d tracks (total cached=%d)", classifiedTotal, len(uc.snapshotVibes()))
}

func (uc *ManageMusicUseCase) classifySingleTrackAsync(track domain.Track) {
	uc.mu.RLock()
	classifier := uc.vibeClassifier
	repo := uc.vibeRepo
	_, already := uc.vibes[track.ID]
	uc.mu.RUnlock()
	if classifier == nil || already || track.IsBase {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		profiles, err := classifier.ClassifyBatch(ctx, []domain.Track{track})
		if err != nil || len(profiles) == 0 {
			return
		}
		uc.mu.Lock()
		for _, p := range profiles {
			uc.vibes[p.TrackID] = p
		}
		uc.mu.Unlock()
		if repo != nil {
			uc.vibeSaveMu.Lock()
			snapshot := uc.snapshotVibes()
			_ = repo.SaveAll(snapshot)
			uc.vibeSaveMu.Unlock()
		}
	}()
}

func (uc *ManageMusicUseCase) snapshotVibes() map[string]domain.TrackVibeProfile {
	uc.mu.RLock()
	defer uc.mu.RUnlock()
	out := make(map[string]domain.TrackVibeProfile, len(uc.vibes))
	for k, v := range uc.vibes {
		out[k] = v
	}
	return out
}

// CurateDJSet builds a coherent 4-20 track set from local tracks matching open-ended mood keywords,
// macro-vibe, energy range, language, and optional lead artist — using real lyric snippets + JEV reranking when configured.
func (uc *ManageMusicUseCase) CurateDJSet(
	ctx context.Context,
	criteria domain.MoodCurateCriteria,
) (PlayRequestResult, float64, error) {
	tracks, err := uc.ListTracks(ctx)
	if err != nil || len(tracks) == 0 {
		return PlayRequestResult{}, 0, fmt.Errorf("biblioteca local vacía")
	}

	limit := criteria.Limit
	if limit <= 0 {
		limit = 5
	}
	if limit < 4 {
		limit = 4
	}
	if limit > 20 {
		limit = 20
	}
	criteria.Limit = limit

	profiles := uc.snapshotVibes()
	if len(profiles) == 0 {
		// Graceful fallback before initial indexing finishes
		sample := uc.SamplePartyTracks(ctx, criteria.ExcludeTitles, limit)
		if len(sample) == 0 {
			return PlayRequestResult{}, 0, fmt.Errorf("sin pistas disponibles")
		}
		first := sample[0]
		return PlayRequestResult{
			ImmediateTrack: &first,
			Queue:          sample,
			VibeKey:        criteria.Vibe,
			VibeLabel:      domain.VibeDisplayName(criteria.MoodLabel),
			IsDJSet:        true,
			MusicMode:      true,
		}, 1.0, nil
	}

	poolLimit := max(36, limit*2)
	if poolLimit > 36 {
		poolLimit = 36
	}
	candidates := domain.SelectTopMoodCandidates(tracks, profiles, criteria, poolLimit)

	// Ensure requested lead artist (e.g. "De La Rose", "Tiago PZK") is present in candidates even if tagged under another macro-vibe
	leadPinnedID := ""
	if strings.TrimSpace(criteria.LeadArtist) != "" {
		leadTracks := domain.FindTracksByArtist(criteria.LeadArtist, tracks)
		if len(leadTracks) > 0 {
			leadPinnedID = leadTracks[0].ID
			hasLead := false
			for _, c := range candidates {
				if c.Track.ID == leadTracks[0].ID {
					hasLead = true
					break
				}
			}
			if !hasLead {
				leadVibe := criteria.Vibe
				if p, ok := profiles[leadTracks[0].ID]; ok && p.Vibe != "" {
					leadVibe = p.Vibe
				}
				candidates = append([]domain.VibeCandidate{{
					Track:      leadTracks[0],
					Vibe:       leadVibe,
					LocalScore: 9.0,
				}}, candidates...)
				if len(candidates) > 36 {
					candidates = candidates[:36]
				}
			}
		}
	}

	if len(candidates) == 0 {
		return PlayRequestResult{}, 0, nil
	}

	// Stage 2: Enrich top <=36 candidates with real local lyric snippets (<4ms SSD reads)
	// and rerank via JEV System One in <=2 parallel batches of <=18 rows (~600ms total!)
	uc.mu.RLock()
	reranker := uc.vibeReranker
	uc.mu.RUnlock()

	if reranker != nil && len(candidates) >= 3 {
		for i := range candidates {
			if candidates[i].Track.HasLyrics {
				candidates[i].LyricSnippet = uc.extractTrackLyricSnippet(ctx, candidates[i].Track.ID)
			}
		}
		jevCtx, cancel := context.WithTimeout(ctx, 3800*time.Millisecond)
		scores, src, latMs, inTok, rErr := reranker.RerankCandidates(jevCtx, criteria, candidates)
		cancel()
		if rErr == nil && len(scores) > 0 {
			passedStrict := make([]domain.VibeCandidate, 0, len(candidates))
			passedRelaxed := make([]domain.VibeCandidate, 0, len(candidates))
			for i := range candidates {
				if prob, ok := scores[candidates[i].Track.ID]; ok {
					candidates[i].JEVScore = prob
					if prob >= 0.55 {
						passedStrict = append(passedStrict, candidates[i])
					}
					if prob >= 0.40 {
						passedRelaxed = append(passedRelaxed, candidates[i])
					}
				}
			}
			minTarget := min(4, limit)
			chosenPool := candidates
			if len(passedStrict) >= minTarget {
				chosenPool = passedStrict
			} else if len(passedRelaxed) >= minTarget {
				chosenPool = passedRelaxed
			}
			// Preserve explicitly requested lead_artist track even if JEV scored it below threshold
			if leadPinnedID != "" {
				foundLead := false
				for _, c := range chosenPool {
					if c.Track.ID == leadPinnedID {
						foundLead = true
						break
					}
				}
				if !foundLead {
					for _, c := range candidates {
						if c.Track.ID == leadPinnedID {
							chosenPool = append([]domain.VibeCandidate{c}, chosenPool...)
							break
						}
					}
				}
			}
			sort.SliceStable(chosenPool, func(i, j int) bool {
				si := chosenPool[i].JEVScore*0.80 + minFloat(1.0, chosenPool[i].LocalScore/10.0)*0.20
				sj := chosenPool[j].JEVScore*0.80 + minFloat(1.0, chosenPool[j].LocalScore/10.0)*0.20
				return si > sj
			})
			candidates = chosenPool
			log.Printf(
				"[music-jev] source=%s mood=%q candidates=%d strict>=0.55=%d selected_pool=%d latency=%dms in_tok=%d",
				src, criteria.MoodLabel, len(scores), len(passedStrict), len(candidates), latMs, inTok,
			)
		} else if rErr != nil {
			log.Printf("[music-jev] fallback to local vibes (%s): %v", src, rErr)
		}
	}

	set, dominantVibe, avgScore := domain.OrderDiverseSet(candidates, limit, criteria.LeadArtist, criteria.Vibe)
	if len(set) == 0 {
		return PlayRequestResult{}, 0, nil
	}
	label := strings.TrimSpace(criteria.MoodLabel)
	if label == "" {
		label = domain.VibeDisplayName(dominantVibe)
	}
	first := set[0]
	return PlayRequestResult{
		ImmediateTrack: &first,
		Queue:          set,
		VibeKey:        dominantVibe,
		VibeLabel:      label,
		IsDJSet:        true,
		MusicMode:      true,
	}, avgScore, nil
}

func minFloat(a, b float64) float64 {
	if a < b {
		return a
	}
	return b
}

// SampleDJVibes summarizes distinct local karaoke vibes (excluding current/skipped vibe) for Sera DJ.
func (uc *ManageMusicUseCase) SampleDJVibes(ctx context.Context, excludeVibe string, excludeTitles []string) []domain.VibeBucketSummary {
	tracks, err := uc.ListTracks(ctx)
	if err != nil || len(tracks) == 0 {
		return nil
	}
	return domain.SummarizeAvailableVibes(tracks, uc.snapshotVibes(), excludeVibe, excludeTitles)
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

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)

	uc.mu.Lock()
	if existing, ok := uc.lyricsJobs[track.ID]; ok && (existing.Status == "fetching" || existing.Status == "aligning" || existing.Status == "ready") {
		uc.mu.Unlock()
		cancel()
		return
	}
	uc.lyricsCancels[track.ID] = cancel
	uc.lyricsJobs[track.ID] = &domain.LyricsSyncState{
		TrackID:    track.ID,
		TrackTitle: track.Title,
		Status:     "fetching",
		Message:    fmt.Sprintf("Buscando y sincronizando letra de «%s»…", track.Title),
		UpdatedAt:  time.Now(),
	}
	uc.pruneOldLyricsJobsLocked()
	uc.mu.Unlock()

	go func() {
		defer func() {
			cancel()
			uc.mu.Lock()
			delete(uc.lyricsCancels, track.ID)
			uc.mu.Unlock()
		}()

		// Serialize background lyrics sync (max 1 concurrent) so GPU/STT alignment never starves live voice.
		if uc.lyricsSyncSem != nil {
			select {
			case uc.lyricsSyncSem <- struct{}{}:
				defer func() { <-uc.lyricsSyncSem }()
			case <-ctx.Done():
				return
			}
		}

		onPartial := func(partial *domain.SyncedLyrics, source string) {
			if ctx.Err() != nil || partial == nil || len(partial.Lines) == 0 {
				return
			}
			// Guard against resurrected writes if track was deleted mid-sync
			if _, exists, _ := uc.repo.GetByID(ctx, track.ID); !exists {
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
		if ctx.Err() != nil {
			return
		}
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

		// Verify track still exists before persisting lyrics/metadata (prevents deleted-track resurrection)
		if _, exists, _ := uc.repo.GetByID(ctx, track.ID); !exists {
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

func (uc *ManageMusicUseCase) pruneOldLyricsJobsLocked() {
	if len(uc.lyricsJobs) <= 64 {
		return
	}
	cutoff := time.Now().Add(-30 * time.Minute)
	for id, st := range uc.lyricsJobs {
		if st.Status != "fetching" && st.Status != "aligning" && st.UpdatedAt.Before(cutoff) {
			delete(uc.lyricsJobs, id)
		}
	}
}

// SamplePartyTracks returns a diverse random sample of local tracks with synced karaoke lyrics,
// prioritizing distinct artists and excluding recently played or skipped titles.
func (uc *ManageMusicUseCase) SamplePartyTracks(ctx context.Context, excludeTitles []string, limit int) []domain.Track {
	if limit <= 0 {
		limit = 10
	}
	tracks, err := uc.ListTracks(ctx)
	if err != nil || len(tracks) == 0 {
		return nil
	}
	excluded := make(map[string]bool, len(excludeTitles))
	for _, t := range excludeTitles {
		if norm := domain.NormalizeText(t); norm != "" {
			excluded[norm] = true
		}
	}

	pool := make([]domain.Track, 0, len(tracks))
	for _, tr := range tracks {
		if !tr.HasLyrics || tr.IsBase {
			continue
		}
		if excluded[domain.NormalizeText(tr.Title)] {
			continue
		}
		pool = append(pool, tr)
	}
	if len(pool) == 0 {
		for _, tr := range tracks {
			if tr.HasLyrics {
				pool = append(pool, tr)
			}
		}
	}
	if len(pool) == 0 {
		return nil
	}

	mrand.Shuffle(len(pool), func(i, j int) { pool[i], pool[j] = pool[j], pool[i] })

	seenArtist := make(map[string]bool, limit)
	chosen := make([]domain.Track, 0, limit)
	// Pass 1: maximize artist variety
	for _, tr := range pool {
		ak := domain.NormalizeText(tr.Artist)
		if ak != "" && seenArtist[ak] {
			continue
		}
		if ak != "" {
			seenArtist[ak] = true
		}
		chosen = append(chosen, tr)
		if len(chosen) >= limit {
			return chosen
		}
	}
	// Pass 2: fill remaining slots if needed
	for _, tr := range pool {
		if len(chosen) >= limit {
			break
		}
		dup := false
		for _, c := range chosen {
			if c.ID == tr.ID {
				dup = true
				break
			}
		}
		if !dup {
			chosen = append(chosen, tr)
		}
	}
	return chosen
}

// RequestLocalOnlyPlay resolves a DJ song or artist request strictly from the local/SpotifyUltimate
// catalog (never invoking yt-dlp), guaranteeing instant crossfades with 3D karaoke.
func (uc *ManageMusicUseCase) RequestLocalOnlyPlay(
	ctx context.Context,
	rawQuery string,
	musicMode bool,
	byArtist bool,
) (PlayRequestResult, error) {
	query := strings.TrimSpace(rawQuery)
	tracks, err := uc.ListTracks(ctx)
	if err != nil || len(tracks) == 0 {
		return PlayRequestResult{}, fmt.Errorf("biblioteca local vacía")
	}

	if query != "" {
		if byArtist {
			artistTracks := domain.FindTracksByArtist(query, tracks)
			if len(artistTracks) > 0 {
				first := artistTracks[0]
				return PlayRequestResult{
					ImmediateTrack: &first,
					Queue:          artistTracks,
					ArtistLabel:    query,
					MusicMode:      musicMode,
				}, nil
			}
		}

		if match, score := domain.FindLocalMatch(query, tracks); score >= 0.52 && match.ID != "" {
			matchCopy := match
			return PlayRequestResult{
				ImmediateTrack: &matchCopy,
				MusicMode:      musicMode,
			}, nil
		}

		if artistTracks := domain.FindTracksByArtist(query, tracks); len(artistTracks) > 0 {
			first := artistTracks[0]
			return PlayRequestResult{
				ImmediateTrack: &first,
				Queue:          artistTracks,
				ArtistLabel:    query,
				MusicMode:      musicMode,
			}, nil
		}

		if fuzzy := domain.SearchLocalTracks(query, tracks, 3); len(fuzzy) > 0 {
			first := fuzzy[0]
			return PlayRequestResult{
				ImmediateTrack: &first,
				MusicMode:      musicMode,
			}, nil
		}
	}

	if fallback, ok := uc.PickRandomPartyTrack(ctx); ok {
		return PlayRequestResult{
			ImmediateTrack: &fallback,
			MusicMode:      musicMode,
		}, nil
	}
	return PlayRequestResult{}, fmt.Errorf("no se encontró pista local para %q", query)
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
	uc.mu.Lock()
	if cancel, ok := uc.lyricsCancels[id]; ok {
		cancel()
		delete(uc.lyricsCancels, id)
	}
	delete(uc.lyricsJobs, id)
	delete(uc.vibes, id)
	uc.mu.Unlock()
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

	// Cap concurrent yt-dlp/ffmpeg pipelines to 2 to avoid CPU/disk/process spikes.
	if uc.downloadSem != nil {
		select {
		case uc.downloadSem <- struct{}{}:
			defer func() { <-uc.downloadSem }()
		case <-ctx.Done():
			uc.updateJob(jobID, func(j *domain.DownloadJob) {
				j.Status = domain.StatusError
				j.Error = "tiempo de espera agotado en cola de descargas"
				j.Message = "La cola de descargas estaba llena. Intenta de nuevo."
			})
			return
		}
	}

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

	// Snapshot local library to prevent downloading any duplicate YouTube URL or title across attempts
	existingTracks, _ := uc.repo.List(ctx)
	findExistingDuplicate := func(cand domain.SearchCandidate) (domain.Track, bool) {
		candNormTitle := domain.NormalizeText(cand.Title)
		for _, tr := range existingTracks {
			if (tr.SourceURL != "" && cand.URL != "" && tr.SourceURL == cand.URL) ||
				(candNormTitle != "" && domain.NormalizeText(tr.Title) == candNormTitle) {
				return tr, true
			}
		}
		return domain.Track{}, false
	}

	var lastErr error
	maxAttempts := 2
	if len(candidates) < maxAttempts {
		maxAttempts = len(candidates)
	}

	for _, cand := range candidates[:maxAttempts] {
		if existing, ok := findExistingDuplicate(cand); ok {
			trCopy := existing
			uc.updateJob(jobID, func(j *domain.DownloadJob) {
				j.Status = domain.StatusReady
				j.Percent = 100
				j.Title = trCopy.Title
				j.Artist = trCopy.Artist
				j.Track = &trCopy
				j.PendingArtistQueries = pendingArtistQueries
				j.Message = fmt.Sprintf("Lista: %s", trCopy.Title)
			})
			return
		}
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
		// Kick off background multi-source + Whisper GPU lyric sync & semantic vibe tagging without delaying playback!
		uc.StartLyricsSync(track, destPath)
		uc.classifySingleTrackAsync(track)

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
