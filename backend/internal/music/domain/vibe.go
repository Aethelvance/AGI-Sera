package domain

import (
	"context"
	mrand "math/rand/v2"
	"sort"
	"strings"
)

// TrackVibeProfile stores semantic mood and energy metadata for a track so Sera can curate
// coherent Spotify-DJ-style sets AND answer open-ended mood requests (e.g. "corazón roto").
type TrackVibeProfile struct {
	TrackID string   `json:"trackId"`
	Vibe    string   `json:"vibe"`   // macro vibe slug: urbano_perreo | pop_dance | indie_etereo | rock_espanol | electronica_edm | chill_melancolico | nostalgia_clasicos | epico_anime
	Energy  int      `json:"energy"` // 1 (very soft) .. 5 (explosive)
	Lang    string   `json:"lang"`   // "es" | "en" | "other"
	Moods   []string `json:"moods"`  // 4-6 free semantic mood/situation tags in Spanish
}

// VibeBucketSummary is a compact view of an available macro-vibe in the local library for Sera DJ.
type VibeBucketSummary struct {
	Vibe        string
	DisplayName string
	Count       int
	Samples     []Track
}

// VibeTagClassifierPort classifies batches of tracks into semantic vibe + mood profiles.
type VibeTagClassifierPort interface {
	ClassifyBatch(ctx context.Context, tracks []Track) ([]TrackVibeProfile, error)
}

// VibeRepositoryPort persists cached semantic track profiles locally (never modifying external catalogs).
type VibeRepositoryPort interface {
	LoadAll() (map[string]TrackVibeProfile, error)
	SaveAll(profiles map[string]TrackVibeProfile) error
}

// MoodCurateCriteria holds open-ended semantic filters produced by the LLM for curate_dj_set.
type MoodCurateCriteria struct {
	Vibe          string
	MoodLabel     string
	Keywords      []string
	EnergyMin     int
	EnergyMax     int
	Language      string
	ExcludeVibe   string
	ExcludeTitles []string
	LeadArtist    string
	Limit         int
}

// VibeCandidate represents a pre-filtered local track enriched with an excerpt of its real lyrics
// for fast calibrated reranking via JEV System One.
type VibeCandidate struct {
	Track        Track
	Vibe         string
	LocalScore   float64
	JEVScore     float64
	LyricSnippet string
}

// VibeRerankerPort judges candidate tracks against an open-ended mood using calibrated probabilities (JEV).
type VibeRerankerPort interface {
	RerankCandidates(
		ctx context.Context,
		criteria MoodCurateCriteria,
		candidates []VibeCandidate,
	) (scores map[string]float64, source string, latencyMs int64, inputTokens int, err error)
}

// ExtractLyricSnippet pulls up to 4 opening lines + 3 mid-song lines from synced lyrics (<= 240 runes)
// so both vibe indexing and JEV reranking judge tracks on their actual lyrical emotion, not just title.
func ExtractLyricSnippet(doc *SyncedLyrics) string {
	if doc == nil || len(doc.Lines) == 0 {
		return ""
	}
	n := len(doc.Lines)
	indices := make([]int, 0, 8)
	for i := 0; i < n && i < 4; i++ {
		indices = append(indices, i)
	}
	if n > 8 {
		mid := n * 42 / 100
		if mid < 4 {
			mid = 4
		}
		for i := mid; i < n && i < mid+3; i++ {
			indices = append(indices, i)
		}
	}

	seen := make(map[string]bool, len(indices))
	parts := make([]string, 0, len(indices))
	for _, idx := range indices {
		txt := strings.TrimSpace(doc.Lines[idx].Text)
		if txt == "" || txt == "♪" {
			continue
		}
		norm := NormalizeText(txt)
		if norm == "" || seen[norm] {
			continue
		}
		seen[norm] = true
		parts = append(parts, txt)
	}
	joined := strings.Join(parts, " / ")
	runes := []rune(joined)
	if len(runes) > 240 {
		return strings.TrimSpace(string(runes[:240])) + "…"
	}
	return joined
}

var vibeDisplayNames = map[string]string{
	"urbano_perreo":      "Urbano & Perreo",
	"pop_dance":          "Pop & Dance Club",
	"indie_etereo":       "Indie & Etéreo",
	"rock_espanol":       "Rock en Español",
	"electronica_edm":    "Electrónica & EDM",
	"chill_melancolico":  "Chill & Corazón Roto",
	"nostalgia_clasicos": "Clásicos & Nostalgia",
	"epico_anime":        "Épico, Gamer & Anime",
}

func VibeDisplayName(slug string) string {
	s := strings.ToLower(strings.TrimSpace(slug))
	if name, ok := vibeDisplayNames[s]; ok {
		return name
	}
	if s == "" {
		return "Mix Fiesta"
	}
	return strings.ReplaceAll(s, "_", " ")
}

// SelectTopMoodCandidates pre-filters the local library in <1ms down to the top poolLimit candidates
// (typically 30-36) ready for calibrated JEV lyric-aware reranking or direct set assembly.
func SelectTopMoodCandidates(
	tracks []Track,
	profiles map[string]TrackVibeProfile,
	criteria MoodCurateCriteria,
	poolLimit int,
) []VibeCandidate {
	if poolLimit <= 0 {
		poolLimit = 36
	}
	if len(tracks) == 0 {
		return nil
	}

	excludedTitles := make(map[string]bool, len(criteria.ExcludeTitles))
	for _, t := range criteria.ExcludeTitles {
		if n := NormalizeText(t); n != "" {
			excludedTitles[n] = true
		}
	}

	targetVibe := strings.ToLower(strings.TrimSpace(criteria.Vibe))
	excludeVibe := strings.ToLower(strings.TrimSpace(criteria.ExcludeVibe))
	targetLang := strings.ToLower(strings.TrimSpace(criteria.Language))
	leadTokens := meaningfulTokens(NormalizeText(criteria.LeadArtist))

	rawKw := append([]string{}, criteria.Keywords...)
	if strings.TrimSpace(criteria.MoodLabel) != "" {
		rawKw = append(rawKw, criteria.MoodLabel)
	}
	normPhrases := make([]string, 0, len(rawKw))
	kwTokens := make([]string, 0, len(rawKw)*2)
	seenTok := make(map[string]bool)
	for _, kw := range rawKw {
		n := NormalizeText(kw)
		if n == "" {
			continue
		}
		normPhrases = append(normPhrases, n)
		for _, tok := range meaningfulTokens(n) {
			if !seenTok[tok] {
				seenTok[tok] = true
				kwTokens = append(kwTokens, tok)
			}
		}
	}

	candidates := make([]VibeCandidate, 0, 64)
	for _, tr := range tracks {
		if tr.IsBase {
			continue
		}
		if excludedTitles[NormalizeText(tr.Title)] {
			continue
		}
		prof, hasProf := profiles[tr.ID]
		if !hasProf {
			continue
		}
		profVibe := strings.ToLower(strings.TrimSpace(prof.Vibe))
		if excludeVibe != "" && profVibe == excludeVibe {
			continue
		}
		if targetLang != "" && prof.Lang != "" && !strings.EqualFold(prof.Lang, targetLang) {
			continue
		}

		score := 0.0
		if targetVibe != "" {
			if profVibe == targetVibe {
				score += 3.2
			} else if strings.Contains(profVibe, targetVibe) || strings.Contains(targetVibe, profVibe) {
				score += 1.8
			}
		}

		moodNorms := make([]string, 0, len(prof.Moods)+1)
		moodAllTokens := make([]string, 0, len(prof.Moods)*2+2)
		if profVibe != "" {
			nv := NormalizeText(strings.ReplaceAll(profVibe, "_", " "))
			moodNorms = append(moodNorms, nv)
			moodAllTokens = append(moodAllTokens, meaningfulTokens(nv)...)
		}
		for _, m := range prof.Moods {
			nm := NormalizeText(m)
			if nm != "" {
				moodNorms = append(moodNorms, nm)
				moodAllTokens = append(moodAllTokens, meaningfulTokens(nm)...)
			}
		}

		phraseHits := 0
		for _, ph := range normPhrases {
			for _, mn := range moodNorms {
				if mn == ph || strings.Contains(mn, ph) || strings.Contains(ph, mn) {
					phraseHits++
					break
				}
			}
		}
		score += float64(phraseHits) * 2.4

		if len(kwTokens) > 0 && len(moodAllTokens) > 0 {
			cov := fuzzyCoverage(kwTokens, moodAllTokens)
			score += cov * 3.8
		}

		if criteria.EnergyMin > 0 || criteria.EnergyMax > 0 {
			eMin := criteria.EnergyMin
			eMax := criteria.EnergyMax
			if eMin <= 0 {
				eMin = 1
			}
			if eMax <= 0 {
				eMax = 5
			}
			if prof.Energy >= eMin && prof.Energy <= eMax {
				score += 1.0
			} else {
				dist := 0
				if prof.Energy < eMin {
					dist = eMin - prof.Energy
				} else {
					dist = prof.Energy - eMax
				}
				score -= float64(dist) * 0.9
			}
		}

		isLeadArtist := false
		if len(leadTokens) > 0 {
			aTokens := meaningfulTokens(NormalizeText(tr.Artist))
			if len(aTokens) > 0 && fuzzyCoverage(leadTokens, aTokens) >= 0.78 {
				isLeadArtist = true
				score += 2.6
			}
		}

		minThreshold := 1.5
		if targetVibe == "" && len(kwTokens) == 0 {
			minThreshold = 0.0
		}
		if !isLeadArtist && score < minThreshold {
			continue
		}

		if tr.HasLyrics {
			score += 0.65
		}
		score += mrand.Float64() * 0.45

		candidates = append(candidates, VibeCandidate{
			Track:      tr,
			Vibe:       profVibe,
			LocalScore: score,
		})
	}

	if len(candidates) == 0 {
		return nil
	}

	sort.SliceStable(candidates, func(i, j int) bool {
		return candidates[i].LocalScore > candidates[j].LocalScore
	})

	// Deduplicate identical titles before capping pool so JEV never wastes slots on duplicates
	deduped := make([]VibeCandidate, 0, min(poolLimit, len(candidates)))
	seenTitle := make(map[string]bool, poolLimit)
	for _, c := range candidates {
		if len(deduped) >= poolLimit {
			break
		}
		tk := dedupTrackTitleKey(c.Track.Title)
		if tk != "" && seenTitle[tk] {
			continue
		}
		if tk != "" {
			seenTitle[tk] = true
		}
		deduped = append(deduped, c)
	}
	return deduped
}

// OrderDiverseSet selects up to limit tracks from ranked candidates, placing an optional leadArtist
// track at index 0 and balancing high scores with artist variety across 5..20 song playlists.
func OrderDiverseSet(
	candidates []VibeCandidate,
	limit int,
	leadArtist string,
	fallbackVibe string,
) ([]Track, string, float64) {
	if limit <= 0 {
		limit = 5
	}
	if len(candidates) == 0 {
		return nil, "", 0
	}

	chosen := make([]Track, 0, limit)
	seenID := make(map[string]bool, limit)
	seenTitle := make(map[string]bool, limit)
	artistCounts := make(map[string]int, limit)
	vibeCounts := make(map[string]int)
	totalScore := 0.0

	addCand := func(c VibeCandidate) {
		chosen = append(chosen, c.Track)
		seenID[c.Track.ID] = true
		if tk := dedupTrackTitleKey(c.Track.Title); tk != "" {
			seenTitle[tk] = true
		}
		if ak := NormalizeText(c.Track.Artist); ak != "" {
			artistCounts[ak]++
		}
		if c.Vibe != "" {
			vibeCounts[c.Vibe]++
		}
		if c.JEVScore > 0 {
			totalScore += c.JEVScore
		} else {
			totalScore += c.LocalScore
		}
	}

	// Pass 0: guarantee the requested lead artist opens track #1 when present
	if leadTokens := meaningfulTokens(NormalizeText(leadArtist)); len(leadTokens) > 0 {
		for _, c := range candidates {
			aTokens := meaningfulTokens(NormalizeText(c.Track.Artist))
			if len(aTokens) > 0 && fuzzyCoverage(leadTokens, aTokens) >= 0.78 {
				addCand(c)
				break
			}
		}
	}

	// Pass 1: maximize artist variety (at most 1 song per artist)
	for _, c := range candidates {
		if len(chosen) >= limit {
			break
		}
		if seenID[c.Track.ID] {
			continue
		}
		if tk := dedupTrackTitleKey(c.Track.Title); tk != "" && seenTitle[tk] {
			continue
		}
		ak := NormalizeText(c.Track.Artist)
		if ak != "" && artistCounts[ak] >= 1 {
			continue
		}
		addCand(c)
	}

	// Pass 2: allow up to 3 tracks per artist for longer 10-20 song playlists
	for maxPerArtist := 2; len(chosen) < limit && maxPerArtist <= 4; maxPerArtist++ {
		for _, c := range candidates {
			if len(chosen) >= limit {
				break
			}
			if seenID[c.Track.ID] {
				continue
			}
			if tk := dedupTrackTitleKey(c.Track.Title); tk != "" && seenTitle[tk] {
				continue
			}
			ak := NormalizeText(c.Track.Artist)
			if ak != "" && artistCounts[ak] >= maxPerArtist {
				continue
			}
			addCand(c)
		}
	}

	dominantVibe := strings.ToLower(strings.TrimSpace(fallbackVibe))
	bestCnt := 0
	for v, cnt := range vibeCounts {
		if cnt > bestCnt {
			bestCnt = cnt
			dominantVibe = v
		}
	}
	return chosen, dominantVibe, totalScore / float64(max(1, len(chosen)))
}

// CurateMoodSet scores local tracks against semantic keywords, macro-vibe, energy range, and language,
// returning a diverse karaoke-prioritized set and the best average match score.
func CurateMoodSet(
	tracks []Track,
	profiles map[string]TrackVibeProfile,
	criteria MoodCurateCriteria,
) ([]Track, string, float64) {
	limit := criteria.Limit
	if limit <= 0 {
		limit = 5
	}
	pool := SelectTopMoodCandidates(tracks, profiles, criteria, max(36, limit*3))
	if len(pool) == 0 {
		return nil, "", 0
	}
	return OrderDiverseSet(pool, limit, criteria.LeadArtist, criteria.Vibe)
}

// SummarizeAvailableVibes groups karaoke-ready local tracks by macro-vibe (excluding current/skipped vibe)
// so Sera DJ can smoothly pivot between genuine vibes in the user's library.
func SummarizeAvailableVibes(
	tracks []Track,
	profiles map[string]TrackVibeProfile,
	excludeVibe string,
	excludeTitles []string,
) []VibeBucketSummary {
	exVibe := strings.ToLower(strings.TrimSpace(excludeVibe))
	exTitles := make(map[string]bool, len(excludeTitles))
	for _, t := range excludeTitles {
		if n := NormalizeText(t); n != "" {
			exTitles[n] = true
		}
	}

	byVibe := make(map[string][]Track)
	for _, tr := range tracks {
		if !tr.HasLyrics || tr.IsBase {
			continue
		}
		if exTitles[NormalizeText(tr.Title)] {
			continue
		}
		prof, ok := profiles[tr.ID]
		if !ok || strings.TrimSpace(prof.Vibe) == "" {
			continue
		}
		v := strings.ToLower(strings.TrimSpace(prof.Vibe))
		if exVibe != "" && v == exVibe {
			continue
		}
		byVibe[v] = append(byVibe[v], tr)
	}

	out := make([]VibeBucketSummary, 0, len(byVibe))
	for v, list := range byVibe {
		if len(list) < 2 {
			continue
		}
		mrand.Shuffle(len(list), func(i, j int) { list[i], list[j] = list[j], list[i] })
		samples := make([]Track, 0, 3)
		seenArt := make(map[string]bool)
		for _, tr := range list {
			ak := NormalizeText(tr.Artist)
			if ak != "" && seenArt[ak] {
				continue
			}
			if ak != "" {
				seenArt[ak] = true
			}
			samples = append(samples, tr)
			if len(samples) >= 3 {
				break
			}
		}
		out = append(out, VibeBucketSummary{
			Vibe:        v,
			DisplayName: VibeDisplayName(v),
			Count:       len(list),
			Samples:     samples,
		})
	}
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].Count > out[j].Count
	})
	return out
}
