package domain

import (
	"context"
	"math"
	mrand "math/rand/v2"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
)

type DownloadStatus string

const (
	StatusSearching   DownloadStatus = "searching"
	StatusDownloading DownloadStatus = "downloading"
	StatusNormalizing DownloadStatus = "normalizing"
	StatusReady       DownloadStatus = "ready"
	StatusError       DownloadStatus = "error"

	// MaxTrackDurationSec enforces a strict 10-minute hard ceiling so 1-5h mixes or livestreams are never downloaded.
	MaxTrackDurationSec = 600
	MinTrackDurationSec = 25
)

// Track represents a normalized local audio asset ready for instant playback and repeat.
type Track struct {
	ID          string    `json:"id"`
	Title       string    `json:"title"`
	Artist      string    `json:"artist"`
	DurationSec int       `json:"durationSec"`
	FileName    string    `json:"fileName"`
	Source      string    `json:"source,omitempty"` // "local" | "spotify_local"
	HasLyrics   bool      `json:"hasLyrics,omitempty"`
	LyricSnippet string   `json:"-"` // Optional short excerpt from synced lyrics used for semantic vibe indexing/reranking
	SourceURL   string    `json:"sourceUrl,omitempty"`
	Query       string    `json:"query,omitempty"`
	IsBase      bool      `json:"isBase"`
	CreatedAt   time.Time `json:"createdAt"`
}

// LyricSyllable represents a single word/syllable timing span for 3D particle karaoke.
type LyricSyllable struct {
	Text         string `json:"text"`
	StartMs      int    `json:"start_ms"`
	EndMs        int    `json:"end_ms"`
	IsPartOfWord bool   `json:"is_part_of_word"`
}

// LyricLine represents one timed vocal line containing optional syllable timings.
type LyricLine struct {
	Text      string          `json:"text"`
	StartMs   int             `json:"start_ms"`
	EndMs     int             `json:"end_ms"`
	Syllables []LyricSyllable `json:"syllables,omitempty"`
}

// SyncedLyrics carries syllable- or line-synced karaoke timing data for a track.
type SyncedLyrics struct {
	SyncType   string      `json:"sync_type"`
	Language   string      `json:"language,omitempty"`
	OffsetMs   int         `json:"offset_ms"`
	DurationMs int         `json:"duration_ms"`
	Lines      []LyricLine `json:"lines"`
}

// ExternalCatalogPort mounts an optional read-only external local library (e.g. SpotifyUltimate).
type ExternalCatalogPort interface {
	List(ctx context.Context) ([]Track, error)
	GetByID(ctx context.Context, id string) (Track, string, bool)
	GetLyrics(ctx context.Context, id string) (*SyncedLyrics, bool, error)
}

// SearchCandidate is a normalized YouTube entry returned by yt-dlp search.
type SearchCandidate struct {
	ID          string
	URL         string
	Title       string
	Channel     string
	DurationSec int
	Verified    bool
}

// DownloadJob tracks live progress while preparing a newly requested track.
type DownloadJob struct {
	ID                   string         `json:"id"`
	Query                string         `json:"query"`
	Status               DownloadStatus `json:"status"`
	Percent              int            `json:"percent"`
	Title                string         `json:"title,omitempty"`
	Artist               string         `json:"artist,omitempty"`
	Message              string         `json:"message"`
	Error                string         `json:"error,omitempty"`
	MusicMode            bool           `json:"musicMode"`
	IsBase               bool           `json:"isBase"`
	ArtistLabel          string         `json:"artistLabel,omitempty"`
	PendingArtistQueries []string       `json:"pendingArtistQueries,omitempty"`
	Track                *Track         `json:"track,omitempty"`
	UpdatedAt            time.Time      `json:"updatedAt"`
}

// LyricsSyncState tracks background multi-source / Whisper GPU lyrics generation for a track.
type LyricsSyncState struct {
	TrackID    string    `json:"trackId"`
	TrackTitle string    `json:"trackTitle"`
	Status     string    `json:"status"` // "fetching" | "aligning" | "ready" | "unavailable"
	Source     string    `json:"source,omitempty"`
	LinesCount int       `json:"linesCount,omitempty"`
	Message    string    `json:"message"`
	UpdatedAt  time.Time `json:"updatedAt"`
}

// PartialLyricsFunc receives incremental synced lyrics chunks while Whisper aligns long songs.
type PartialLyricsFunc func(partial *SyncedLyrics, source string)

// LyricsSyncProviderPort resolves synced karaoke lyrics from external sources or local Whisper GPU.
type LyricsSyncProviderPort interface {
	FetchAndSync(ctx context.Context, track Track, audioPath string, onPartial PartialLyricsFunc) (*SyncedLyrics, string, error)
}

// LibraryRepositoryPort persists track metadata, local synced lyrics, and resolves safe audio paths.
type LibraryRepositoryPort interface {
	List(ctx context.Context) ([]Track, error)
	GetByID(ctx context.Context, id string) (Track, bool, error)
	Save(ctx context.Context, track Track) error
	Delete(ctx context.Context, id string) error
	SaveLyrics(ctx context.Context, trackID string, lyrics *SyncedLyrics) error
	LoadLyrics(ctx context.Context, trackID string) (*SyncedLyrics, bool, error)
	AudioPath(fileName string) (string, error)
	DataDir() string
}

// ProgressFunc receives live status updates during yt-dlp download and ffmpeg normalization.
type ProgressFunc func(status DownloadStatus, percent int, message string)

// AudioDownloaderPort decouples music use cases from yt-dlp and ffmpeg binaries.
type AudioDownloaderPort interface {
	Search(ctx context.Context, query string, maxResults int) ([]SearchCandidate, error)
	DownloadAndNormalize(ctx context.Context, candidate SearchCandidate, destPath string, onProgress ProgressFunc) error
}

var (
	noiseBracketRe = regexp.MustCompile(`(?i)[\(\[\{]\s*(?:official(?:\s+(?:music\s+)?(?:video|audio|lyric(?:s)?\s*video|visualizer))?|audio|video|visualizer|hd|4k|hq|explicit|clean|remaster(?:ed)?(?:\s*\d{4})?|lyrics?|feat\.?[^\)\]\}]*|ft\.?[^\)\]\}]*)\s*[\)\]\}]`)
	featTailRe     = regexp.MustCompile(`(?i)\b(?:feat\.?|ft\.?|featuring)\b.*$`)
	nonAlnumRe     = regexp.MustCompile(`[^a-z0-9\s]+`)
	variantTerms   = []string{
		"live", "en vivo", "remix", "acoustic", "acustico",
		"karaoke", "cover", "sped up", "slowed", "nightcore", "8d",
	}
	noiseTitleTerms = []string{
		"lyrics", "letra", "karaoke", "8d audio", "cover", "reaction", "reaccion", "tutorial", "piano cover",
	}
	queryStopwords = map[string]struct{}{
		"de": {}, "del": {}, "la": {}, "el": {}, "los": {}, "las": {}, "un": {}, "una": {},
		"por": {}, "con": {}, "y": {}, "e": {}, "en": {}, "para": {}, "al": {}, "a": {},
		"pon": {}, "ponme": {}, "reproduce": {}, "musica": {}, "cancion": {}, "canciones": {},
		"tema": {}, "temas": {}, "algo": {}, "feat": {}, "ft": {}, "by": {}, "from": {}, "the": {},
	}
)

// NormalizeText folds Spanish accents, removes official media/feat bracket tags, and collapses whitespace.
func NormalizeText(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = foldAccents(s)
	s = noiseBracketRe.ReplaceAllString(s, " ")
	s = featTailRe.ReplaceAllString(s, " ")
	s = nonAlnumRe.ReplaceAllString(s, " ")
	return strings.Join(strings.Fields(s), " ")
}

func foldAccents(s string) string {
	replacer := strings.NewReplacer(
		"á", "a", "à", "a", "ä", "a", "â", "a",
		"é", "e", "è", "e", "ë", "e", "ê", "e",
		"í", "i", "ì", "i", "ï", "i", "î", "i",
		"ó", "o", "ò", "o", "ö", "o", "ô", "o",
		"ú", "u", "ù", "u", "ü", "u", "û", "u",
		"ñ", "n", "ø", "o",
	)
	out := replacer.Replace(s)
	var b strings.Builder
	b.Grow(len(out))
	for _, r := range out {
		if unicode.Is(unicode.Mn, r) {
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

// spanishPhoneticKey normalizes common Spanish/English STT spelling variations
// (e.g. "clona"~"qlona", "provensa"~"provenza", "avici"~"avicii", "bili"~"billie").
func spanishPhoneticKey(tok string) string {
	s := strings.ToLower(tok)
	s = strings.ReplaceAll(s, "qu", "k")
	s = strings.ReplaceAll(s, "q", "k")
	s = strings.ReplaceAll(s, "ck", "k")
	s = strings.ReplaceAll(s, "ce", "se")
	s = strings.ReplaceAll(s, "ci", "si")
	s = strings.ReplaceAll(s, "c", "k")
	s = strings.ReplaceAll(s, "z", "s")
	s = strings.ReplaceAll(s, "v", "b")
	s = strings.ReplaceAll(s, "ll", "y")
	s = strings.ReplaceAll(s, "ph", "f")
	s = strings.ReplaceAll(s, "h", "")
	// Collapse repeated adjacent letters ("avicii" -> "abisi", "billie" -> "biye")
	var b strings.Builder
	var prev rune
	for _, r := range s {
		if r != prev {
			b.WriteRune(r)
			prev = r
		}
	}
	return b.String()
}

func levenshtein(a, b string) int {
	ra, rb := []rune(a), []rune(b)
	la, lb := len(ra), len(rb)
	if la == 0 {
		return lb
	}
	if lb == 0 {
		return la
	}
	prev := make([]int, lb+1)
	cur := make([]int, lb+1)
	for j := 0; j <= lb; j++ {
		prev[j] = j
	}
	for i := 1; i <= la; i++ {
		cur[0] = i
		for j := 1; j <= lb; j++ {
			cost := 1
			if ra[i-1] == rb[j-1] {
				cost = 0
			}
			del := prev[j] + 1
			ins := cur[j-1] + 1
			sub := prev[j-1] + cost
			m := del
			if ins < m {
				m = ins
			}
			if sub < m {
				m = sub
			}
			cur[j] = m
		}
		prev, cur = cur, prev
	}
	return prev[lb]
}

// fuzzyTokenSimilarity returns a similarity score in [0..1] combining exact, phonetic, and Levenshtein match.
func fuzzyTokenSimilarity(a, b string) float64 {
	if a == b {
		return 1.0
	}
	if len(a) <= 1 || len(b) <= 1 {
		return 0
	}
	pa, pb := spanishPhoneticKey(a), spanishPhoneticKey(b)
	if pa != "" && pa == pb {
		return 0.96
	}
	maxLen := len([]rune(a))
	if lb := len([]rune(b)); lb > maxLen {
		maxLen = lb
	}
	rawSim := 1.0 - float64(levenshtein(a, b))/float64(maxLen)

	pMax := len([]rune(pa))
	if lpb := len([]rune(pb)); lpb > pMax {
		pMax = lpb
	}
	phonSim := 0.0
	if pMax > 0 {
		phonSim = (1.0 - float64(levenshtein(pa, pb))/float64(pMax)) * 0.94
	}
	if phonSim > rawSim {
		return phonSim
	}
	return rawSim
}

func meaningfulTokens(normalized string) []string {
	fields := strings.Fields(normalized)
	out := make([]string, 0, len(fields))
	for _, f := range fields {
		if _, stop := queryStopwords[f]; stop {
			continue
		}
		// Keep single-letter artist suffixes like "g" in "karol g" only if adjacent? No, safer to drop 1-char noise
		if len(f) <= 1 {
			continue
		}
		out = append(out, f)
	}
	return out
}

func fuzzyCoverage(queryTokens, targetTokens []string) float64 {
	if len(queryTokens) == 0 || len(targetTokens) == 0 {
		return 0
	}
	sum := 0.0
	for _, qt := range queryTokens {
		best := 0.0
		for _, tt := range targetTokens {
			sim := fuzzyTokenSimilarity(qt, tt)
			if sim > best {
				best = sim
			}
		}
		if best >= 0.72 {
			sum += best
		}
	}
	return sum / float64(len(queryTokens))
}

func tokenSet(normalized string) map[string]struct{} {
	fields := meaningfulTokens(normalized)
	set := make(map[string]struct{}, len(fields))
	for _, f := range fields {
		set[f] = struct{}{}
	}
	return set
}

func tokenOverlap(a, b string) float64 {
	qa := meaningfulTokens(a)
	tb := meaningfulTokens(b)
	if len(qa) == 0 || len(tb) == 0 {
		return 0
	}
	recall := fuzzyCoverage(qa, tb)
	precision := fuzzyCoverage(tb, qa)
	return 0.68*recall + 0.32*precision
}

func detectVariants(normalized string) map[string]bool {
	padded := " " + normalized + " "
	out := make(map[string]bool)
	for _, v := range variantTerms {
		if strings.Contains(padded, " "+v+" ") {
			out[v] = true
		}
	}
	return out
}

// IsAllowedCandidate enforces the strict 10-minute ceiling and excludes livestreams/tiny clips.
func IsAllowedCandidate(cand SearchCandidate) bool {
	return cand.DurationSec >= MinTrackDurationSec && cand.DurationSec <= MaxTrackDurationSec
}

// ScoreCandidate ranks a YouTube search result for a free-form user/AI music query.
// Enforces the strict 10-minute ceiling and guards against Shorts and unwanted variants.
func ScoreCandidate(query string, cand SearchCandidate) float64 {
	normQuery := NormalizeText(query)
	normTitle := NormalizeText(cand.Title)
	normChannel := NormalizeText(cand.Channel)
	if normQuery == "" || normTitle == "" {
		return -10
	}

	combined := strings.TrimSpace(normTitle + " " + normChannel)
	score := tokenOverlap(normQuery, combined) * 0.72

	if strings.Contains(normTitle, normQuery) || strings.Contains(normQuery, normTitle) {
		score += 0.22
	}

	if cand.DurationSec <= 0 || cand.DurationSec > MaxTrackDurationSec {
		return -100 // hard reject livestreams and tracks over 10 minutes
	} else if cand.DurationSec < 45 {
		score -= 0.75 // avoid Shorts / intros
	} else {
		score += 0.14 // ideal song/track duration (45s..10m)
	}

	qVariants := detectVariants(normQuery)
	cVariants := detectVariants(normTitle)
	for v := range cVariants {
		if !qVariants[v] {
			score -= 0.24
		}
	}

	lowQuery := " " + normQuery + " "
	lowTitle := " " + normTitle + " "
	for _, noise := range noiseTitleTerms {
		if strings.Contains(lowTitle, " "+noise+" ") && !strings.Contains(lowQuery, " "+noise+" ") {
			score -= 0.14
		}
	}

	lowChannel := strings.ToLower(strings.TrimSpace(cand.Channel))
	rawTitleLower := strings.ToLower(cand.Title)
	rawQueryLower := strings.ToLower(query)

	// Strongly prefer YouTube Music "- Topic" studio masters and "Official Audio" releases
	// so downloaded audio matches Spotify/LRCLIB timestamps without cinematic music-video intros.
	if strings.HasSuffix(lowChannel, "- topic") {
		score += 0.34
	} else if cand.Verified || strings.Contains(lowChannel, "vevo") {
		score += 0.08
	}

	if strings.Contains(rawTitleLower, "official audio") ||
		strings.Contains(rawTitleLower, "audio oficial") ||
		strings.Contains(rawTitleLower, "(audio)") ||
		strings.Contains(rawTitleLower, "[audio]") {
		score += 0.18
	}

	wantsVideo := strings.Contains(rawQueryLower, "video") || strings.Contains(rawQueryLower, "clip")
	if !wantsVideo &&
		(strings.Contains(rawTitleLower, "official video") ||
			strings.Contains(rawTitleLower, "video oficial") ||
			strings.Contains(rawTitleLower, "official music video") ||
			strings.Contains(rawTitleLower, "music video") ||
			strings.Contains(rawTitleLower, "videoclip")) {
		score -= 0.16
	}

	return math.Round(score*10000) / 10000
}

// FindLocalMatch performs smart fuzzy+phonetic matching for a SPECIFIC song query against local tracks.
// Prevents artist-only false positives (e.g. "TQG de Karol G" will NOT falsely match "QLONA | Karol G")
// while matching minor typos/STT errors ("clona de karol g" -> "QLONA") and preferring tracks with lyrics.
func FindLocalMatch(query string, tracks []Track) (Track, float64) {
	normQuery := NormalizeText(query)
	qTokens := meaningfulTokens(normQuery)
	if len(qTokens) == 0 || len(tracks) == 0 {
		return Track{}, 0
	}

	var best Track
	bestScore := 0.0

	for _, tr := range tracks {
		normTitle := NormalizeText(tr.Title)
		normArtist := NormalizeText(tr.Artist)
		tTokens := meaningfulTokens(normTitle)
		aTokens := meaningfulTokens(normArtist)
		if len(tTokens) == 0 {
			continue
		}

		// Partition query tokens into title-matching vs artist-matching tokens
		titleMatchedWeight := 0.0
		artistMatchedWeight := 0.0
		unmatchedCount := 0
		titleHits := 0

		for _, qt := range qTokens {
			bestTitleSim := 0.0
			for _, tt := range tTokens {
				if sim := fuzzyTokenSimilarity(qt, tt); sim > bestTitleSim {
					bestTitleSim = sim
				}
			}
			bestArtistSim := 0.0
			for _, at := range aTokens {
				if sim := fuzzyTokenSimilarity(qt, at); sim > bestArtistSim {
					bestArtistSim = sim
				}
			}

			if bestTitleSim >= 0.74 && bestTitleSim >= bestArtistSim {
				titleMatchedWeight += bestTitleSim
				titleHits++
			} else if bestArtistSim >= 0.78 {
				artistMatchedWeight += bestArtistSim
			} else if bestTitleSim >= 0.74 {
				titleMatchedWeight += bestTitleSim
				titleHits++
			} else {
				unmatchedCount++
			}
		}

		// A specific track match MUST actually match the track's TITLE (not only the artist!)
		if titleHits == 0 {
			continue
		}

		// Measure how much of the track title itself was covered by the query
		titleReverseCov := fuzzyCoverage(tTokens, qTokens)
		queryCov := (titleMatchedWeight + artistMatchedWeight) / float64(len(qTokens))

		// Penalize unmatched query words strongly so "TQG Karol G" never matches "QLONA Karol G"
		if unmatchedCount > 0 && float64(unmatchedCount)/float64(len(qTokens)) > 0.34 {
			continue
		}

		score := 0.56*queryCov + 0.44*titleReverseCov
		if normTitle == normQuery {
			score = 1.0
		}
		if tr.HasLyrics {
			// Strongly prefer the syllable-synced karaoke copy when duplicates exist
			score += 0.06
		}
		if tr.Source == "spotify_local" && tr.HasLyrics {
			score += 0.02
		}

		if score > bestScore {
			bestScore = score
			best = tr
		}
	}

	return best, math.Round(bestScore*10000) / 10000
}

func dedupTrackTitleKey(rawTitle string) string {
	t := strings.TrimSpace(rawTitle)
	if idx := strings.Index(t, " - "); idx > 1 && idx < len(t)-2 {
		t = strings.TrimSpace(t[idx+3:])
	}
	return NormalizeText(t)
}

// FindTracksByArtist returns all local tracks matching an artist query (fuzzy+phonetic),
// prioritizing tracks with synced karaoke lyrics and shuffling within tiers for fresh radio order.
func FindTracksByArtist(artistQuery string, tracks []Track) []Track {
	normQ := NormalizeText(artistQuery)
	qTokens := meaningfulTokens(normQ)
	if len(qTokens) == 0 || len(tracks) == 0 {
		return nil
	}

	var withLyrics []Track
	var withoutLyrics []Track
	seenTitle := make(map[string]bool)

	// Pass 1: collect tracks WITH synced karaoke lyrics first so they always win deduplication
	for _, tr := range tracks {
		if !tr.HasLyrics {
			continue
		}
		aTokens := meaningfulTokens(NormalizeText(tr.Artist))
		if len(aTokens) == 0 || fuzzyCoverage(qTokens, aTokens) < 0.78 {
			continue
		}
		key := dedupTrackTitleKey(tr.Title)
		if key != "" && seenTitle[key] {
			continue
		}
		seenTitle[key] = true
		withLyrics = append(withLyrics, tr)
	}

	// Pass 2: collect remaining tracks without lyrics if not already represented
	for _, tr := range tracks {
		if tr.HasLyrics {
			continue
		}
		aTokens := meaningfulTokens(NormalizeText(tr.Artist))
		if len(aTokens) == 0 || fuzzyCoverage(qTokens, aTokens) < 0.78 {
			continue
		}
		key := dedupTrackTitleKey(tr.Title)
		if key != "" && seenTitle[key] {
			continue
		}
		seenTitle[key] = true
		withoutLyrics = append(withoutLyrics, tr)
	}

	mrand.Shuffle(len(withLyrics), func(i, j int) { withLyrics[i], withLyrics[j] = withLyrics[j], withLyrics[i] })
	mrand.Shuffle(len(withoutLyrics), func(i, j int) { withoutLyrics[i], withoutLyrics[j] = withoutLyrics[j], withoutLyrics[i] })
	return append(withLyrics, withoutLyrics...)
}

// SearchLocalTracks performs smart fuzzy search across title and artist for Sera's list_music tool.
func SearchLocalTracks(query string, tracks []Track, limit int) []Track {
	if limit <= 0 {
		limit = 15
	}
	normQ := NormalizeText(query)
	qTokens := meaningfulTokens(normQ)
	if len(qTokens) == 0 {
		return nil
	}

	type scored struct {
		tr    Track
		score float64
	}
	matches := make([]scored, 0, 24)
	for _, tr := range tracks {
		combined := meaningfulTokens(NormalizeText(tr.Title + " " + tr.Artist))
		cov := fuzzyCoverage(qTokens, combined)
		if cov >= 0.65 {
			bonus := 0.0
			if tr.HasLyrics {
				bonus = 0.05
			}
			matches = append(matches, scored{tr: tr, score: cov + bonus})
		}
	}
	sort.SliceStable(matches, func(i, j int) bool {
		return matches[i].score > matches[j].score
	})
	if len(matches) > limit {
		matches = matches[:limit]
	}
	out := make([]Track, 0, len(matches))
	for _, m := range matches {
		out = append(out, m.tr)
	}
	return out
}
