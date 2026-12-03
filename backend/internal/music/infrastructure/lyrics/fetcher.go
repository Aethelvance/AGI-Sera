package lyrics

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"agi-sera/backend/internal/music/domain"
)

var (
	lrcTimestampRe      = regexp.MustCompile(`\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]`)
	lrcMetaRe           = regexp.MustCompile(`(?i)^\[(ar|ti|al|au|by|re|ve|length|offset):.*\]$`)
	sectionRe           = regexp.MustCompile(`^\s*\[[^\[\]]{1,60}\]\s*$`)
	creditLineRe        = regexp.MustCompile(`(?i)^(?:作词|作曲|编曲|制作人|混音|词|曲|lyrics by|composed by)\s*[:：]`)
	geniusHeaderRe      = regexp.MustCompile(`(?i)^\d+\s+contributors?.*lyrics\s*$`)
	geniusBoilerplateRe = regexp.MustCompile(`(?i)^(?:translations|you might also like|see .* live|get tickets.*)$`)
	geniusEmbedRe       = regexp.MustCompile(`(?i)\d*embed\s*$`)
	geniusBrRe          = regexp.MustCompile(`(?i)<br\s*/?>`)
	htmlTagRe           = regexp.MustCompile(`<[^>]+>`)
	ytBracketNoiseRe    = regexp.MustCompile(`(?i)\s*[\(\[\{][^)\]}]*(?:official|oficial|video|audio|lyric|letra|subtitul|subt[íi]tul|traducid|subs?\b|karaoke|en\s*vivo|live|hq|mv|nightcore|amv|slowed|reverb|sped\s*up|hd|4k|sub\s*espa|espanol|español|version|versión|remix|ft\.?|feat\.?)[^)\]}]*[\)\]\}]`)
	ytPrefixNoiseRe     = regexp.MustCompile(`(?i)^\s*(?:nightcore|amv|slowed|sped\s*up)\s*[-:|~]+\s*`)
	ytSuffixNoiseRe     = regexp.MustCompile(`(?i)\s*[-:|~]+\s*(?:nightcore|amv|official\s*(?:music\s*)?(?:video|audio)|lyrics?|con\s*letra|letra|subtitulad[oa]|sub\s*español|sub\s*espanol|slowed(?:\s*\+\s*reverb)?).*$`)
)

// MultiSourceLyricsProvider queries LRCLIB, NetEase, Kugou, and Genius concurrently,
// upgrades karaoke via the optional local Studio Aligner (HTDemucs + MMS-FA, zero idle VRAM),
// and falls back to the hardened local Faster-Whisper STT worker when needed.
type MultiSourceLyricsProvider struct {
	httpClient      *http.Client
	sttURL          string
	studioPythonBin string
	studioScript    string
	studioSem       chan struct{}
}

func NewMultiSourceLyricsProvider(sttURL string) *MultiSourceLyricsProvider {
	return &MultiSourceLyricsProvider{
		httpClient: &http.Client{Timeout: 8 * time.Second},
		sttURL:     strings.TrimRight(strings.TrimSpace(sttURL), "/"),
		studioSem:  make(chan struct{}, 1),
	}
}

// ConfigureStudioAligner enables the on-demand HTDemucs + MMS-FA Python aligner when installed.
func (p *MultiSourceLyricsProvider) ConfigureStudioAligner(pythonBin, scriptPath string) bool {
	py := strings.TrimSpace(pythonBin)
	sc := strings.TrimSpace(scriptPath)
	if py == "" || sc == "" {
		return false
	}
	if _, err := os.Stat(py); err != nil {
		return false
	}
	if _, err := os.Stat(sc); err != nil {
		return false
	}
	p.studioPythonBin = py
	p.studioScript = sc
	return true
}

type providerResult struct {
	source      string
	synced      *domain.SyncedLyrics
	plainLyrics string
	score       float64
}

func (p *MultiSourceLyricsProvider) FetchAndSync(
	ctx context.Context,
	track domain.Track,
	audioPath string,
	onPartial domain.PartialLyricsFunc,
) (*domain.SyncedLyrics, string, error) {
	absAudioPath := strings.TrimSpace(audioPath)
	if absAudioPath != "" {
		if resolved, err := filepath.Abs(absAudioPath); err == nil {
			absAudioPath = resolved
		}
	}

	// 1. Fan out across LRCLIB, NetEase, Kugou, and Genius in parallel (~500-1100ms, 0% GPU!)
	searchCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()

	cleanTitle, cleanArtist := splitCleanMetadata(track.Title, track.Artist)
	resultsCh := make(chan providerResult, 4)

	var wg sync.WaitGroup
	wg.Add(4)
	go func() {
		defer wg.Done()
		if res, ok := p.fetchLRCLIB(searchCtx, cleanTitle, cleanArtist, track.DurationSec); ok {
			resultsCh <- res
		}
	}()
	go func() {
		defer wg.Done()
		if res, ok := p.fetchNetEase(searchCtx, cleanTitle, cleanArtist, track.DurationSec); ok {
			resultsCh <- res
		}
	}()
	go func() {
		defer wg.Done()
		if res, ok := p.fetchKugou(searchCtx, cleanTitle, cleanArtist, track.DurationSec); ok {
			resultsCh <- res
		}
	}()
	go func() {
		defer wg.Done()
		if res, ok := p.fetchGenius(searchCtx, cleanTitle, cleanArtist); ok {
			resultsCh <- res
		}
	}()
	wg.Wait()
	close(resultsCh)

	var allResults []providerResult
	for r := range resultsCh {
		if (r.synced != nil && len(r.synced.Lines) >= 3) || strings.TrimSpace(r.plainLyrics) != "" {
			allResults = append(allResults, r)
		}
	}

	bestSynced, bestPlain, agreedCount := SelectConsensusLyrics(allResults)

	// 1a. Audio-Verified Web Lyrics Rescue:
	//     When YouTube AMV / Nightcore / channel metadata broke artist+title search (e.g. "Inuyasha y Aome - Oye Niña")
	//     or returned no web lyrics at all, sample ~30-60s of real vocals via Whisper, search LRCLIB + Genius by
	//     cleaned title & sung phrase, and ONLY accept a web candidate whose lyrics genuinely match the real audio!
	if (bestSynced == nil && bestPlain == "") || (agreedCount < 2 && hasYouTubeUploadNoise(track.Title, track.Artist)) {
		if p.sttURL != "" && absAudioPath != "" {
			if rescued, ok := p.rescueWebLyricsViaAudio(ctx, cleanTitle, track.Title, track.DurationSec, absAudioPath); ok {
				if rescued.synced != nil && len(rescued.synced.Lines) >= 3 {
					bestSynced = &rescued
				}
				if strings.TrimSpace(rescued.plainLyrics) != "" {
					bestPlain = rescued.plainLyrics
				} else if rescued.synced != nil {
					bestPlain = joinSyncedLinesAsPlain(rescued.synced)
				}
			}
		}
	}

	// 1b. Studio Aligner path (HTDemucs vocal separation + MMS-FA CTC Viterbi + Instrumental Gate):
	//     Gives SpotifyUltimate-grade 20ms syllable accuracy with zero instrumental hallucinations!
	if p.studioPythonBin != "" && p.studioScript != "" && absAudioPath != "" {
		// Emit fast preliminary LRC preview immediately so 3D karaoke never waits on GPU separation!
		if bestSynced != nil && onPartial != nil {
			onPartial(bestSynced.synced, bestSynced.source)
		}
		studioRes, studioErr := p.runStudioAligner(ctx, absAudioPath, bestSynced, bestPlain, track.DurationSec*1000)
		if studioErr == nil && studioRes != nil {
			switch studioRes.Status {
			case "ok":
				if studioRes.Lyrics != nil && len(studioRes.Lyrics.Lines) >= 2 {
					src := studioRes.Source
					if src == "" {
						src = "studio_mms_fa"
					}
					log.Printf("[music-lyrics] studio aligned via %s (%d lines) for %q", src, len(studioRes.Lyrics.Lines), track.Title)
					return studioRes.Lyrics, src, nil
				}
			case "instrumental":
				log.Printf("[music-lyrics] instrumental confirmed (%s) for %q -> skipping fake lyrics", studioRes.Reason, track.Title)
				return nil, "", fmt.Errorf("instrumental track: %s", studioRes.Reason)
			default:
				log.Printf("[music-lyrics] studio aligner returned status=%q (%s) for %q -> falling back", studioRes.Status, studioRes.Reason, track.Title)
			}
		} else if studioErr != nil {
			log.Printf("[music-lyrics] studio aligner fallback (%v) for %q", studioErr, track.Title)
		}
	}

	// 2. Auto-calibrate external LRC against the real downloaded YouTube audio (~1.5-2.5s GPU check).
	//    - If constant intro offset detected (e.g. +19.8s YouTube music video intro), shift timestamps cleanly.
	//    - If remix/version drift detected, extract official text and fall through to Layer 3 monotone DP alignment.
	if bestSynced != nil {
		if p.sttURL != "" && absAudioPath != "" {
			cal, calErr := p.calibrateLRCViaWhisper(ctx, absAudioPath, bestSynced.synced)
			if calErr == nil {
				if cal.Status == "calibrated" {
					shiftLyricsByOffset(bestSynced.synced, cal.OffsetMs)
					if cal.DurationMs > 0 {
						bestSynced.synced.DurationMs = cal.DurationMs
					}
					if cal.Language != "" {
						bestSynced.synced.Language = cal.Language
					}
					log.Printf(
						"[music-lyrics] calibrated %s (offset=%+dms, matched=%d/%d, spread=%dms) for %q",
						bestSynced.source, cal.OffsetMs, cal.Matched, cal.TotalHits, cal.SpreadMs, track.Title,
					)
					return bestSynced.synced, bestSynced.source + "+calibrated", nil
				}
				log.Printf(
					"[music-lyrics] %s LRC needs full alignment (%s) for %q -> running Whisper DP aligner",
					bestSynced.source, cal.Reason, track.Title,
				)
				if bestPlain == "" {
					bestPlain = joinSyncedLinesAsPlain(bestSynced.synced)
				}
			} else {
				log.Printf("[music-lyrics] LRC calibration skipped (%v), returning raw %s for %q", calErr, bestSynced.source, track.Title)
				return bestSynced.synced, bestSynced.source, nil
			}
		} else {
			log.Printf("[music-lyrics] synced from %s (%d lines) for %q", bestSynced.source, len(bestSynced.synced.Lines), track.Title)
			return bestSynced.synced, bestSynced.source, nil
		}
	}

	// 3. Fallback / Drift-Rescue: stream-align via hardened Faster-Whisper GPU (30s windows, 0 extra VRAM!)
	if p.sttURL != "" && absAudioPath != "" {
		src := "whisper_gpu"
		if bestPlain != "" {
			src = "whisper_gpu+plain"
		}
		aligned, err := p.alignViaWhisperStream(ctx, absAudioPath, bestPlain, func(partial *domain.SyncedLyrics) {
			if onPartial != nil && partial != nil && len(partial.Lines) > 0 && bestPlain != "" {
				onPartial(partial, src)
			}
		})
		if err == nil && aligned != nil && len(aligned.Lines) >= 2 {
			if bestPlain == "" && !isPlausibleTranscribedLyrics(aligned, track.DurationSec*1000) {
				log.Printf("[music-lyrics] rejected sparse/hallucinated whisper output (%d lines) for %q (likely instrumental)", len(aligned.Lines), track.Title)
				return nil, "", fmt.Errorf("instrumental or low-confidence lyrics for %q", track.Title)
			}
			log.Printf("[music-lyrics] aligned via %s (%d lines) for %q", src, len(aligned.Lines), track.Title)
			return aligned, src, nil
		}
		if err != nil {
			log.Printf("[music-lyrics] whisper alignment failed for %q: %v", track.Title, err)
		}
	}

	return nil, "", fmt.Errorf("no synced lyrics found for %q", track.Title)
}

func splitCleanMetadata(rawTitle, rawArtist string) (string, string) {
	title := strings.TrimSpace(rawTitle)
	artist := strings.TrimSpace(strings.TrimSuffix(rawArtist, " - Topic"))
	// YouTube titles often follow "Artist - Song Title"
	if idx := strings.Index(title, " - "); idx > 1 && idx < len(title)-3 {
		left := strings.TrimSpace(title[:idx])
		right := strings.TrimSpace(title[idx+3:])
		if left != "" && right != "" {
			if artist == "" || strings.EqualFold(artist, "youtube") || !strings.Contains(strings.ToLower(artist), strings.ToLower(left)) {
				artist = left
			}
			title = right
		}
	}
	if stripped := StripYouTubeTitleNoise(title); stripped != "" {
		title = stripped
	}
	return title, artist
}

// StripYouTubeTitleNoise removes Nightcore/AMV/Official Video/Lyrics wrappers from a song title.
func StripYouTubeTitleNoise(raw string) string {
	s := strings.TrimSpace(raw)
	s = ytPrefixNoiseRe.ReplaceAllString(s, "")
	s = ytBracketNoiseRe.ReplaceAllString(s, " ")
	s = ytSuffixNoiseRe.ReplaceAllString(s, "")
	return strings.TrimSpace(strings.Join(strings.Fields(s), " "))
}

func hasYouTubeUploadNoise(title, artist string) bool {
	combined := strings.ToLower(title + " " + artist)
	for _, marker := range []string{"nightcore", "amv", "slowed", "sped up", "sub español", "sub espanol", "inuyasha", "naruto", "anime"} {
		if strings.Contains(combined, marker) {
			return true
		}
	}
	return false
}

var audioVerifyStopwords = map[string]bool{
	"que": true, "con": true, "por": true, "para": true, "una": true, "uno": true,
	"los": true, "las": true, "del": true, "como": true, "pero": true, "mas": true,
	"the": true, "and": true, "you": true, "for": true, "that": true, "this": true,
	"with": true, "your": true, "from": true, "are": true, "was": true,
}

func extractContentWordSet(text string) map[string]bool {
	out := make(map[string]bool)
	for _, w := range strings.Fields(domain.NormalizeText(text)) {
		if len(w) < 3 || audioVerifyStopwords[w] {
			continue
		}
		out[w] = true
	}
	return out
}

func lyricsResultText(r providerResult) string {
	if strings.TrimSpace(r.plainLyrics) != "" {
		return r.plainLyrics
	}
	if r.synced != nil {
		return joinSyncedLinesAsPlain(r.synced)
	}
	return ""
}

// isPlausibleLyricsLengthForDuration rejects giant mismatched cyphers or compilations
// whose character count exceeds what can physically be sung inside durationSec (and would
// overflow MMS-FA CTC targets > log_probs length).
func isPlausibleLyricsLengthForDuration(plain string, durationSec int) bool {
	charCount := len([]rune(strings.TrimSpace(plain)))
	if charCount == 0 {
		return false
	}
	if durationSec <= 0 {
		return charCount <= 9000
	}
	maxChars := durationSec * 32
	if maxChars < 2400 {
		maxChars = 2400
	}
	return charCount <= maxChars
}

func lyricsJaccard(textA, textB string) float64 {
	setA := extractContentWordSet(textA)
	setB := extractContentWordSet(textB)
	if len(setA) == 0 || len(setB) == 0 {
		return 0
	}
	inter := 0
	for w := range setA {
		if setB[w] {
			inter++
		}
	}
	union := len(setA) + len(setB) - inter
	if union <= 0 {
		return 0
	}
	return float64(inter) / float64(union)
}

// SelectConsensusLyrics mirrors SpotifyUltimate's multi-provider consensus:
// agreeing web providers (Jaccard >= 0.42) outvote outlier homonyms/covers.
func SelectConsensusLyrics(results []providerResult) (bestSynced *providerResult, bestPlain string, clusterSize int) {
	if len(results) == 0 {
		return nil, "", 0
	}

	type cluster struct {
		items []providerResult
		rep   string
	}
	var clusters []cluster
	for _, r := range results {
		txt := lyricsResultText(r)
		if txt == "" {
			continue
		}
		placed := false
		for i := range clusters {
			if lyricsJaccard(txt, clusters[i].rep) >= 0.42 {
				clusters[i].items = append(clusters[i].items, r)
				placed = true
				break
			}
		}
		if !placed {
			clusters = append(clusters, cluster{items: []providerResult{r}, rep: txt})
		}
	}
	if len(clusters) == 0 {
		return nil, "", 0
	}

	bestClusterIdx := 0
	bestClusterWeight := -1e9
	for i, cl := range clusters {
		hasSynced := 0.0
		topScore := -1e9
		for _, it := range cl.items {
			if it.synced != nil && len(it.synced.Lines) >= 3 {
				hasSynced = 1
			}
			if it.score > topScore {
				topScore = it.score
			}
		}
		weight := float64(len(cl.items))*100.0 + hasSynced*25.0 + topScore*0.4
		if weight > bestClusterWeight {
			bestClusterWeight = weight
			bestClusterIdx = i
		}
	}

	winning := clusters[bestClusterIdx].items
	bestPlainScore := -1e9
	for _, r := range winning {
		if r.synced != nil && len(r.synced.Lines) >= 3 {
			if bestSynced == nil || r.score > bestSynced.score {
				copyR := r
				bestSynced = &copyR
			}
		}
		txt := strings.TrimSpace(r.plainLyrics)
		if txt != "" && (r.score > bestPlainScore || (r.score == bestPlainScore && len(txt) > len(bestPlain))) {
			bestPlain = txt
			bestPlainScore = r.score
		}
	}
	return bestSynced, bestPlain, len(winning)
}

// phoneticFold folds common Spanish/English phonetic equivalences (v/b, s/z/ce/ci, ll/y, silent h,
// qu/k/c, double letters) so minor Whisper mishearings ("corason" vs "corazón", "bueno" vs "vuelo",
// "ase" vs "hace") still match the official web lyrics reliably.
func phoneticFold(w string) string {
	if w == "" {
		return ""
	}
	s := w
	s = strings.ReplaceAll(s, "ll", "y")
	s = strings.ReplaceAll(s, "qu", "c")
	s = strings.ReplaceAll(s, "ce", "se")
	s = strings.ReplaceAll(s, "ci", "si")
	s = strings.ReplaceAll(s, "ge", "je")
	s = strings.ReplaceAll(s, "gi", "ji")
	var b strings.Builder
	b.Grow(len(s))
	var prev byte
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if ch == 'h' && (i == 0 || s[i-1] != 'c') {
			continue
		}
		switch ch {
		case 'v':
			ch = 'b'
		case 'z':
			ch = 's'
		case 'k':
			ch = 'c'
		}
		if ch == prev {
			continue
		}
		b.WriteByte(ch)
		prev = ch
	}
	return b.String()
}

func boundedLevenshtein(a, b string, limit int) int {
	la, lb := len(a), len(b)
	if absDiff := la - lb; absDiff > limit || -absDiff > limit {
		return limit + 1
	}
	if la == 0 {
		return lb
	}
	if lb == 0 {
		return la
	}
	prev := make([]int, lb+1)
	curr := make([]int, lb+1)
	for j := 0; j <= lb; j++ {
		prev[j] = j
	}
	for i := 1; i <= la; i++ {
		curr[0] = i
		rowMin := curr[0]
		ai := a[i-1]
		for j := 1; j <= lb; j++ {
			cost := 1
			if ai == b[j-1] {
				cost = 0
			}
			v := prev[j] + 1
			if ins := curr[j-1] + 1; ins < v {
				v = ins
			}
			if sub := prev[j-1] + cost; sub < v {
				v = sub
			}
			curr[j] = v
			if v < rowMin {
				rowMin = v
			}
		}
		if rowMin > limit {
			return limit + 1
		}
		prev, curr = curr, prev
	}
	return prev[lb]
}

// ScoreLyricsAudioMatch computes phonetic + fuzzy similarity between candidate web lyrics and
// Whisper-sampled audio words, tolerating Whisper mishearings ("bueno"~"vuelo", "vaya"~"vayas",
// "arrebatao"~"arrebatado", "corason"~"corazón") while rejecting unrelated homonym tracks.
func ScoreLyricsAudioMatch(candidateLyrics, audioSample string) (matched int, score float64) {
	audioSet := extractContentWordSet(audioSample)
	if len(audioSet) == 0 {
		return 0, 0
	}
	candSet := extractContentWordSet(candidateLyrics)
	if len(candSet) == 0 {
		return 0, 0
	}

	candPhoneticSet := make(map[string]bool, len(candSet))
	candPhoneticList := make([]string, 0, len(candSet))
	for cw := range candSet {
		pf := phoneticFold(cw)
		if pf != "" && !candPhoneticSet[pf] {
			candPhoneticSet[pf] = true
			candPhoneticList = append(candPhoneticList, pf)
		}
	}

	totalCredit := 0.0
	for aw := range audioSet {
		if candSet[aw] {
			totalCredit += 1.0
			matched++
			continue
		}
		ap := phoneticFold(aw)
		if ap != "" && candPhoneticSet[ap] {
			totalCredit += 0.96
			matched++
			continue
		}

		// Stem/prefix & bounded phonetic edit-distance fallback for Whisper slips
		bestW := 0.0
		lap := len(ap)
		if lap >= 4 {
			maxEdits := 1
			if lap >= 7 {
				maxEdits = 2
			}
			for _, cp := range candPhoneticList {
				lcp := len(cp)
				if lcp < 4 {
					continue
				}
				// Shared stem/prefix (e.g. "baya" vs "bayas", "enamora" vs "enamorado")
				if (strings.HasPrefix(cp, ap) || strings.HasPrefix(ap, cp)) && math.Abs(float64(lap-lcp)) <= 2 {
					if 0.88 > bestW {
						bestW = 0.88
					}
					continue
				}
				dist := boundedLevenshtein(ap, cp, maxEdits)
				if dist <= maxEdits {
					maxLen := lap
					if lcp > maxLen {
						maxLen = lcp
					}
					sim := 1.0 - float64(dist)/float64(maxLen)
					if sim >= 0.70 {
						credit := 0.55 + (sim-0.70)*1.15 // maps [0.70..0.95] -> [0.55..0.84]
						if credit > bestW {
							bestW = credit
						}
					}
				}
			}
		}
		if bestW >= 0.60 {
			totalCredit += bestW
			matched++
		}
	}

	score = totalCredit / float64(len(audioSet))
	return matched, score
}

func (p *MultiSourceLyricsProvider) sampleAudioWordsViaWhisper(ctx context.Context, absAudioPath string) string {
	sampleCtx, cancel := context.WithTimeout(ctx, 18*time.Second)
	defer cancel()

	body, _ := json.Marshal(map[string]any{
		"audioPath":   absAudioPath,
		"plainLyrics": "",
	})
	req, err := http.NewRequestWithContext(sampleCtx, http.MethodPost, p.sttURL+"/api/v1/stt/align-song-stream", bytes.NewReader(body))
	if err != nil {
		return ""
	}
	req.Header.Set("Content-Type", "application/json")

	client := &http.Client{Timeout: 20 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return ""
	}

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	windowsSeen := 0
	bestSample := ""
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var ev struct {
			Partial bool                `json:"partial"`
			Lyrics  domain.SyncedLyrics `json:"lyrics"`
		}
		if err := json.Unmarshal(line, &ev); err != nil {
			continue
		}
		windowsSeen++
		var parts []string
		for _, ln := range ev.Lyrics.Lines {
			if !isHallucinationLine(ln.Text) {
				parts = append(parts, ln.Text)
			}
		}
		joined := strings.TrimSpace(strings.Join(parts, " "))
		if len(extractContentWordSet(joined)) > len(extractContentWordSet(bestSample)) {
			bestSample = joined
		}
		// Stop early as soon as we have a rich vocal sample (usually window 0 or 1 = ~1s on GPU!)
		if len(extractContentWordSet(bestSample)) >= 8 || windowsSeen >= 2 || !ev.Partial {
			cancel()
			break
		}
	}
	return bestSample
}

func (p *MultiSourceLyricsProvider) rescueWebLyricsViaAudio(
	ctx context.Context,
	cleanTitle, rawTitle string,
	durationSec int,
	absAudioPath string,
) (providerResult, bool) {
	audioSample := p.sampleAudioWordsViaWhisper(ctx, absAudioPath)
	audioWords := extractContentWordSet(audioSample)
	if len(audioWords) < 3 {
		return providerResult{}, false
	}

	titleQuery := StripYouTubeTitleNoise(cleanTitle)
	if titleQuery == "" {
		titleQuery = StripYouTubeTitleNoise(rawTitle)
	}
	if titleQuery == "" {
		return providerResult{}, false
	}

	searchCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	type rescuedCand struct {
		result   providerResult
		artist   string
		title    string
		matched  int
		recall   float64
		rank     float64
	}
	var best *rescuedCand

	consider := func(res providerResult, candTitle, candArtist string, candDurSec int) {
		txt := lyricsResultText(res)
		if len(strings.Split(strings.TrimSpace(txt), "\n")) < 4 {
			return
		}
		if !isPlausibleLyricsLengthForDuration(txt, durationSec) {
			return
		}
		matched, recall := ScoreLyricsAudioMatch(txt, audioSample)
		if !((matched >= 3 && recall >= 0.24) || (matched >= 5 && recall >= 0.20)) {
			return
		}
		// Guard against long multi-artist songs accidentally matching 3-4 common words
		if len(txt) > 3200 && matched < 6 {
			return
		}
		rank := recall*100.0 + float64(matched)*6.0
		if scoreLyricCandidate(titleQuery, "", 0, candTitle, candArtist, 0, false) >= 55 {
			rank += 16.0
		}
		if res.synced != nil && len(res.synced.Lines) >= 6 {
			rank += 14.0
		}
		if durationSec > 0 && candDurSec > 0 {
			diff := math.Abs(float64(durationSec - candDurSec))
			if diff <= 12 {
				rank += 10.0
			}
		}
		if best == nil || rank > best.rank {
			best = &rescuedCand{
				result:  res,
				artist:  candArtist,
				title:   candTitle,
				matched: matched,
				recall:  recall,
				rank:    rank,
			}
		}
	}

	// 1. Search LRCLIB by title-only (ignores junk YouTube AMV / Nightcore channel artist!)
	params := url.Values{}
	params.Set("q", titleQuery)
	if req, err := http.NewRequestWithContext(searchCtx, http.MethodGet, "https://lrclib.net/api/search?"+params.Encode(), nil); err == nil {
		req.Header.Set("User-Agent", "AGI-Sera/1.0 (local karaoke sync)")
		if resp, err := p.httpClient.Do(req); err == nil {
			if resp.StatusCode == http.StatusOK {
				var items []struct {
					TrackName    string  `json:"trackName"`
					ArtistName   string  `json:"artistName"`
					Duration     float64 `json:"duration"`
					Instrumental bool    `json:"instrumental"`
					SyncedLyrics string  `json:"syncedLyrics"`
					PlainLyrics  string  `json:"plainLyrics"`
				}
				if json.NewDecoder(io.LimitReader(resp.Body, 768<<10)).Decode(&items) == nil {
					for _, it := range items {
						if it.Instrumental {
							continue
						}
						plain := strings.TrimSpace(it.PlainLyrics)
						syncedRaw := strings.TrimSpace(it.SyncedLyrics)
						if plain == "" && syncedRaw == "" {
							continue
						}
						durMs := int(it.Duration * 1000)
						var syncedDoc *domain.SyncedLyrics
						if syncedRaw != "" {
							syncedDoc = ParseLRC(syncedRaw, durMs)
						}
						consider(providerResult{
							source:      "lrclib_audio_verified",
							synced:      syncedDoc,
							plainLyrics: plain,
							score:       100,
						}, it.TrackName, it.ArtistName, int(it.Duration+0.5))
					}
				}
			}
			_ = resp.Body.Close()
		}
	}

	// 2. If LRCLIB didn't hit a strong audio match (>= 55% recall), also search Genius by sung lyric snippet!
	if best == nil || best.recall < 0.55 {
		snippetWords := strings.Fields(audioSample)
		if len(snippetWords) > 7 {
			snippetWords = snippetWords[:7]
		}
		for _, q := range []string{strings.Join(snippetWords, " "), titleQuery} {
			q = strings.TrimSpace(q)
			if q == "" {
				continue
			}
			gParams := url.Values{}
			gParams.Set("per_page", "4")
			gParams.Set("q", q)
			req, err := http.NewRequestWithContext(searchCtx, http.MethodGet, "https://genius.com/api/search/multi?"+gParams.Encode(), nil)
			if err != nil {
				continue
			}
			req.Header.Set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36")
			resp, err := p.httpClient.Do(req)
			if err != nil {
				continue
			}
			if resp.StatusCode == http.StatusOK {
				var searchResp struct {
					Response struct {
						Sections []struct {
							Type string `json:"type"`
							Hits []struct {
								Type   string `json:"type"`
								Result struct {
									Title         string `json:"title"`
									URL           string `json:"url"`
									PrimaryArtist struct {
										Name string `json:"name"`
									} `json:"primary_artist"`
								} `json:"result"`
							} `json:"hits"`
						} `json:"sections"`
					} `json:"response"`
				}
				if json.NewDecoder(io.LimitReader(resp.Body, 512<<10)).Decode(&searchResp) == nil {
					checked := 0
					for _, sec := range searchResp.Response.Sections {
						if sec.Type != "song" && sec.Type != "top_hit" && sec.Type != "lyric" {
							continue
						}
						for _, h := range sec.Hits {
							if h.Type != "song" || h.Result.URL == "" || checked >= 3 {
								continue
							}
							checked++
							pageReq, pErr := http.NewRequestWithContext(searchCtx, http.MethodGet, h.Result.URL, nil)
							if pErr != nil {
								continue
							}
							pageReq.Header.Set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36")
							pageResp, pErr := p.httpClient.Do(pageReq)
							if pErr != nil {
								continue
							}
							if pageResp.StatusCode == http.StatusOK {
								bodyBytes, _ := io.ReadAll(io.LimitReader(pageResp.Body, 2<<20))
								plain := ExtractGeniusLyricsHTML(string(bodyBytes), h.Result.Title, h.Result.PrimaryArtist.Name)
								if len(strings.Split(plain, "\n")) >= 4 {
									consider(providerResult{
										source:      "genius_audio_verified",
										plainLyrics: plain,
										score:       95,
									}, h.Result.Title, h.Result.PrimaryArtist.Name, 0)
								}
							}
							_ = pageResp.Body.Close()
						}
					}
				}
			}
			_ = resp.Body.Close()
			if best != nil && best.recall >= 0.55 {
				break
			}
		}
	}

	if best == nil {
		return providerResult{}, false
	}
	log.Printf(
		"[music-lyrics] audio-verified web rescue matched %s (%q by %q, words=%d, recall=%.0f%%)",
		best.result.source, best.title, best.artist, best.matched, best.recall*100,
	)
	return best.result, true
}

func (p *MultiSourceLyricsProvider) fetchLRCLIB(
	ctx context.Context,
	title, artist string,
	durationSec int,
) (providerResult, bool) {
	params := url.Values{}
	if artist != "" {
		params.Set("q", artist+" "+title)
	} else {
		params.Set("q", title)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://lrclib.net/api/search?"+params.Encode(), nil)
	if err != nil {
		return providerResult{}, false
	}
	req.Header.Set("User-Agent", "AGI-Sera/1.0 (local karaoke sync)")

	resp, err := p.httpClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		if resp != nil {
			_ = resp.Body.Close()
		}
		return providerResult{}, false
	}
	defer resp.Body.Close()

	var items []struct {
		TrackName    string  `json:"trackName"`
		ArtistName   string  `json:"artistName"`
		Duration     float64 `json:"duration"`
		Instrumental bool    `json:"instrumental"`
		SyncedLyrics string  `json:"syncedLyrics"`
		PlainLyrics  string  `json:"plainLyrics"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 512<<10)).Decode(&items); err != nil || len(items) == 0 {
		return providerResult{}, false
	}

	bestScore := -1e9
	bestIdx := -1
	for i, it := range items {
		if it.Instrumental {
			continue
		}
		if strings.TrimSpace(it.SyncedLyrics) == "" && strings.TrimSpace(it.PlainLyrics) == "" {
			continue
		}
		s := scoreLyricCandidate(title, artist, durationSec, it.TrackName, it.ArtistName, int(it.Duration+0.5), strings.TrimSpace(it.SyncedLyrics) != "")
		if s > bestScore {
			bestScore = s
			bestIdx = i
		}
	}
	if bestIdx < 0 || bestScore < 20 {
		return providerResult{}, false
	}

	chosen := items[bestIdx]
	res := providerResult{
		source:      "lrclib",
		plainLyrics: strings.TrimSpace(chosen.PlainLyrics),
		score:       bestScore + 12, // LRCLIB tends to have very clean timestamps
	}
	if strings.TrimSpace(chosen.SyncedLyrics) != "" {
		if doc := ParseLRC(chosen.SyncedLyrics, durationSec*1000); doc != nil {
			res.synced = doc
		}
	}
	return res, true
}

func (p *MultiSourceLyricsProvider) fetchNetEase(
	ctx context.Context,
	title, artist string,
	durationSec int,
) (providerResult, bool) {
	q := strings.TrimSpace(artist + " " + title)
	params := url.Values{}
	params.Set("s", q)
	params.Set("type", "1")
	params.Set("limit", "5")
	params.Set("offset", "0")

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://music.163.com/api/search/get?"+params.Encode(), nil)
	if err != nil {
		return providerResult{}, false
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0 Safari/537.36")
	req.Header.Set("Referer", "https://music.163.com/")

	resp, err := p.httpClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		if resp != nil {
			_ = resp.Body.Close()
		}
		return providerResult{}, false
	}
	defer resp.Body.Close()

	var searchResp struct {
		Result struct {
			Songs []struct {
				ID       int64  `json:"id"`
				Name     string `json:"name"`
				Duration int    `json:"duration"`
				Artists  []struct {
					Name string `json:"name"`
				} `json:"artists"`
			} `json:"songs"`
		} `json:"result"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 256<<10)).Decode(&searchResp); err != nil || len(searchResp.Result.Songs) == 0 {
		return providerResult{}, false
	}

	bestScore := -1e9
	var bestID int64
	for _, s := range searchResp.Result.Songs {
		candArtist := ""
		if len(s.Artists) > 0 {
			candArtist = s.Artists[0].Name
		}
		sc := scoreLyricCandidate(title, artist, durationSec, s.Name, candArtist, s.Duration/1000, true)
		if sc > bestScore {
			bestScore = sc
			bestID = s.ID
		}
	}
	if bestID == 0 || bestScore < 45 {
		return providerResult{}, false
	}

	lrcURL := fmt.Sprintf("https://music.163.com/api/song/lyric?id=%d&lv=1&tv=-1", bestID)
	lrcReq, err := http.NewRequestWithContext(ctx, http.MethodGet, lrcURL, nil)
	if err != nil {
		return providerResult{}, false
	}
	lrcReq.Header.Set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0 Safari/537.36")
	lrcReq.Header.Set("Referer", "https://music.163.com/")

	lrcResp, err := p.httpClient.Do(lrcReq)
	if err != nil || lrcResp.StatusCode != http.StatusOK {
		if lrcResp != nil {
			_ = lrcResp.Body.Close()
		}
		return providerResult{}, false
	}
	defer lrcResp.Body.Close()

	var lrcData struct {
		Lrc struct {
			Lyric string `json:"lyric"`
		} `json:"lrc"`
	}
	if err := json.NewDecoder(io.LimitReader(lrcResp.Body, 256<<10)).Decode(&lrcData); err != nil {
		return providerResult{}, false
	}
	doc := ParseLRC(lrcData.Lrc.Lyric, durationSec*1000)
	if doc == nil {
		return providerResult{}, false
	}
	return providerResult{source: "netease", synced: doc, score: bestScore}, true
}

func (p *MultiSourceLyricsProvider) fetchKugou(
	ctx context.Context,
	title, artist string,
	durationSec int,
) (providerResult, bool) {
	q := strings.TrimSpace(artist + " - " + title)
	if artist == "" {
		q = title
	}
	params := url.Values{}
	params.Set("ver", "1")
	params.Set("man", "yes")
	params.Set("client", "mobi")
	params.Set("keyword", q)
	if durationSec > 0 {
		params.Set("duration", strconv.Itoa(durationSec*1000))
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://krcs.kugou.com/search?"+params.Encode(), nil)
	if err != nil {
		return providerResult{}, false
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0 Safari/537.36")

	resp, err := p.httpClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		if resp != nil {
			_ = resp.Body.Close()
		}
		return providerResult{}, false
	}
	defer resp.Body.Close()

	var searchResp struct {
		Candidates []struct {
			ID        string `json:"id"`
			AccessKey string `json:"accesskey"`
			Song      string `json:"song"`
			Singer    string `json:"singer"`
			Duration  int    `json:"duration"`
		} `json:"candidates"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 256<<10)).Decode(&searchResp); err != nil || len(searchResp.Candidates) == 0 {
		return providerResult{}, false
	}

	bestScore := -1e9
	bestIdx := -1
	for i, c := range searchResp.Candidates {
		sc := scoreLyricCandidate(title, artist, durationSec, c.Song, c.Singer, c.Duration/1000, true)
		if sc > bestScore {
			bestScore = sc
			bestIdx = i
		}
	}
	if bestIdx < 0 || bestScore < 45 {
		return providerResult{}, false
	}

	cand := searchResp.Candidates[bestIdx]
	dlParams := url.Values{}
	dlParams.Set("ver", "1")
	dlParams.Set("client", "pc")
	dlParams.Set("id", cand.ID)
	dlParams.Set("accesskey", cand.AccessKey)
	dlParams.Set("fmt", "lrc")
	dlParams.Set("charset", "utf8")

	dlReq, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://lyrics.kugou.com/download?"+dlParams.Encode(), nil)
	if err != nil {
		return providerResult{}, false
	}
	dlResp, err := p.httpClient.Do(dlReq)
	if err != nil || dlResp.StatusCode != http.StatusOK {
		if dlResp != nil {
			_ = dlResp.Body.Close()
		}
		return providerResult{}, false
	}
	defer dlResp.Body.Close()

	var dlData struct {
		Content string `json:"content"`
	}
	if err := json.NewDecoder(io.LimitReader(dlResp.Body, 256<<10)).Decode(&dlData); err != nil || dlData.Content == "" {
		return providerResult{}, false
	}
	decoded, err := base64.StdEncoding.DecodeString(dlData.Content)
	if err != nil {
		return providerResult{}, false
	}
	doc := ParseLRC(string(decoded), durationSec*1000)
	if doc == nil {
		return providerResult{}, false
	}
	return providerResult{source: "kugou", synced: doc, score: bestScore}, true
}

func (p *MultiSourceLyricsProvider) fetchGenius(
	ctx context.Context,
	title, artist string,
) (providerResult, bool) {
	q := strings.TrimSpace(artist + " " + title)
	if q == "" {
		return providerResult{}, false
	}
	params := url.Values{}
	params.Set("per_page", "5")
	params.Set("q", q)

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://genius.com/api/search/multi?"+params.Encode(), nil)
	if err != nil {
		return providerResult{}, false
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36")
	req.Header.Set("Accept-Language", "es-ES,es;q=0.9,en;q=0.8")

	resp, err := p.httpClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		if resp != nil {
			_ = resp.Body.Close()
		}
		return providerResult{}, false
	}
	defer resp.Body.Close()

	var searchResp struct {
		Response struct {
			Sections []struct {
				Type string `json:"type"`
				Hits []struct {
					Type   string `json:"type"`
					Result struct {
						Title         string `json:"title"`
						URL           string `json:"url"`
						PrimaryArtist struct {
							Name string `json:"name"`
						} `json:"primary_artist"`
					} `json:"result"`
				} `json:"hits"`
			} `json:"sections"`
		} `json:"response"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 512<<10)).Decode(&searchResp); err != nil {
		return providerResult{}, false
	}

	bestScore := -1e9
	bestURL := ""
	for _, sec := range searchResp.Response.Sections {
		if sec.Type != "song" && sec.Type != "top_hit" {
			continue
		}
		for _, h := range sec.Hits {
			if h.Type != "song" || h.Result.URL == "" {
				continue
			}
			sc := scoreLyricCandidate(title, artist, 0, h.Result.Title, h.Result.PrimaryArtist.Name, 0, false)
			if sc > bestScore {
				bestScore = sc
				bestURL = h.Result.URL
			}
		}
	}
	if bestURL == "" || bestScore < 42 {
		return providerResult{}, false
	}

	pageReq, err := http.NewRequestWithContext(ctx, http.MethodGet, bestURL, nil)
	if err != nil {
		return providerResult{}, false
	}
	pageReq.Header.Set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36")
	pageReq.Header.Set("Accept-Language", "es-ES,es;q=0.9,en;q=0.8")

	pageResp, err := p.httpClient.Do(pageReq)
	if err != nil || pageResp.StatusCode != http.StatusOK {
		if pageResp != nil {
			_ = pageResp.Body.Close()
		}
		return providerResult{}, false
	}
	defer pageResp.Body.Close()

	bodyBytes, err := io.ReadAll(io.LimitReader(pageResp.Body, 2<<20))
	if err != nil || len(bodyBytes) == 0 {
		return providerResult{}, false
	}

	plain := ExtractGeniusLyricsHTML(string(bodyBytes), title, artist)
	if len(strings.Split(plain, "\n")) < 4 {
		return providerResult{}, false
	}
	return providerResult{
		source:      "genius",
		plainLyrics: plain,
		score:       bestScore + 8, // Genius text quality is typically very clean for MMS-FA alignment
	}, true
}

// ExtractGeniusLyricsHTML extracts sung lines from Genius `<div data-lyrics-container="true">` blocks
// while stripping section labels (`[Chorus]`), contributor headers, and Embed footers.
func ExtractGeniusLyricsHTML(rawHTML, trackTitle, trackArtist string) string {
	const marker = `data-lyrics-container="true"`
	var blocks []string
	cursor := 0
	for {
		idx := strings.Index(rawHTML[cursor:], marker)
		if idx < 0 {
			break
		}
		startTag := strings.LastIndex(rawHTML[:cursor+idx], "<div")
		if startTag < 0 {
			cursor += idx + len(marker)
			continue
		}
		gt := strings.IndexByte(rawHTML[cursor+idx:], '>')
		if gt < 0 {
			break
		}
		contentStart := cursor + idx + gt + 1

		// Depth-balanced </div> scan
		depth := 1
		pos := contentStart
		for pos < len(rawHTML) && depth > 0 {
			nextOpen := strings.Index(rawHTML[pos:], "<div")
			nextClose := strings.Index(rawHTML[pos:], "</div")
			if nextClose < 0 {
				pos = len(rawHTML)
				break
			}
			if nextOpen >= 0 && nextOpen < nextClose {
				depth++
				pos += nextOpen + 4
			} else {
				depth--
				if depth == 0 {
					blocks = append(blocks, rawHTML[contentStart:pos+nextClose])
				}
				pos += nextClose + 6
			}
		}
		cursor = pos
	}

	if len(blocks) == 0 {
		return ""
	}
	joined := strings.Join(blocks, "\n")
	joined = geniusBrRe.ReplaceAllString(joined, "\n")
	joined = htmlTagRe.ReplaceAllString(joined, "")
	joined = html.UnescapeString(joined)
	return CleanPlainLyrics(joined, trackTitle, trackArtist)
}

// CleanPlainLyrics strips non-sung section brackets, contributor headers, credits, and Embed footers.
func CleanPlainLyrics(rawText, trackTitle, trackArtist string) string {
	normTitle := domain.NormalizeText(trackTitle)
	normArtist := domain.NormalizeText(trackArtist)
	var out []string
	for _, rawLine := range strings.Split(rawText, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || sectionRe.MatchString(line) || creditLineRe.MatchString(line) {
			continue
		}
		if geniusHeaderRe.MatchString(line) || geniusBoilerplateRe.MatchString(line) {
			continue
		}
		line = strings.TrimSpace(geniusEmbedRe.ReplaceAllString(line, ""))
		if line == "" {
			continue
		}
		if len(out) == 0 && normTitle != "" {
			nl := domain.NormalizeText(line)
			if nl == normTitle || (normArtist != "" && strings.Contains(nl, normTitle) && strings.Contains(nl, normArtist) && len(nl) < len(normTitle)+len(normArtist)+14) {
				continue
			}
		}
		out = append(out, line)
	}
	return strings.Join(out, "\n")
}

type studioAlignerResponse struct {
	Status string               `json:"status"` // "ok" | "instrumental" | "error"
	Source string               `json:"source"`
	Reason string               `json:"reason"`
	Lyrics *domain.SyncedLyrics `json:"lyrics"`
}

func (p *MultiSourceLyricsProvider) runStudioAligner(
	ctx context.Context,
	absAudioPath string,
	bestSynced *providerResult,
	bestPlain string,
	durationMs int,
) (*studioAlignerResponse, error) {
	// Context-aware GPU studio alignment gate so waiting callers cancel cleanly and never deadlock.
	if p.studioSem != nil {
		select {
		case p.studioSem <- struct{}{}:
			defer func() { <-p.studioSem }()
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}

	runCtx, cancel := context.WithTimeout(ctx, 180*time.Second)
	defer cancel()

	var linesPayload []map[string]any
	if bestSynced != nil && bestSynced.synced != nil && len(bestSynced.synced.Lines) > 0 {
		linesPayload = make([]map[string]any, 0, len(bestSynced.synced.Lines))
		for _, ln := range bestSynced.synced.Lines {
			linesPayload = append(linesPayload, map[string]any{
				"text":     ln.Text,
				"start_ms": ln.StartMs,
			})
		}
	}

	reqJSON, err := json.Marshal(map[string]any{
		"audioPath":   absAudioPath,
		"lines":       linesPayload,
		"plainLyrics": bestPlain,
		"durationMs":  durationMs,
	})
	if err != nil {
		return nil, err
	}

	cmd := exec.CommandContext(runCtx, p.studioPythonBin, p.studioScript, "--once")
	// Isolate child into its own process group so timeout/cancel kills aligner.py AND any ffmpeg grandchildren
	// without deadlocking stdout/stderr pipes.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
	cmd.WaitDelay = 3 * time.Second
	cmd.Stdin = bytes.NewReader(reqJSON)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil && stdout.Len() == 0 {
		return nil, fmt.Errorf("studio aligner exec: %w (%s)", err, strings.TrimSpace(stderr.String()))
	}

	// Parse last JSON line on stdout in case audio-separator logged banners to stdout
	rawOut := strings.TrimSpace(stdout.String())
	if rawOut == "" {
		return nil, fmt.Errorf("studio aligner empty output (%s)", strings.TrimSpace(stderr.String()))
	}
	lines := strings.Split(rawOut, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		cand := strings.TrimSpace(lines[i])
		if strings.HasPrefix(cand, "{") && strings.HasSuffix(cand, "}") {
			var parsed studioAlignerResponse
			if jsonErr := json.Unmarshal([]byte(cand), &parsed); jsonErr == nil {
				return &parsed, nil
			}
		}
	}
	return nil, fmt.Errorf("studio aligner non-json output: %.200s", rawOut)
}

var hallucinationExactNorms = map[string]bool{
	"gracias": true, "muchas gracias": true, "gracias por ver": true,
	"suscribete": true, "suscribete al canal": true, "suscribanse al canal": true,
	"you": true, "thank you": true, "thanks": true, "thanks for watching": true,
	"subscribe": true, "bye": true, "music": true, "musica": true, "aja": true,
}

func isHallucinationLine(text string) bool {
	norm := domain.NormalizeText(text)
	if norm == "" || hallucinationExactNorms[norm] {
		return true
	}
	for _, sub := range []string{"suscribete al canal", "subtitulos realizados por", "amara org", "thanks for watching"} {
		if strings.Contains(norm, sub) {
			return true
		}
	}
	return false
}

// isPlausibleTranscribedLyrics guards raw Whisper fallback against saving sparse 30s-boundary hallucinations on instrumentals.
func isPlausibleTranscribedLyrics(doc *domain.SyncedLyrics, durationMs int) bool {
	if doc == nil || len(doc.Lines) == 0 {
		return false
	}
	cleanCount := 0
	totalWords := 0
	boundaryHits := 0
	uniqueNorms := make(map[string]bool)
	for _, ln := range doc.Lines {
		if isHallucinationLine(ln.Text) {
			continue
		}
		norm := domain.NormalizeText(ln.Text)
		words := strings.Fields(norm)
		if len(words) == 0 {
			continue
		}
		cleanCount++
		totalWords += len(words)
		uniqueNorms[norm] = true
		if ln.StartMs%30000 <= 1200 {
			boundaryHits++
		}
	}
	isShort := durationMs > 0 && durationMs < 50000
	minLines := 6
	minWords := 22
	if isShort {
		minLines = 4
		minWords = 14
	}
	if cleanCount < minLines || totalWords < minWords {
		return false
	}
	if len(uniqueNorms) <= 2 && cleanCount < 10 {
		return false
	}
	if cleanCount <= 8 && boundaryHits >= maxInt(3, int(float64(cleanCount)*0.6)) {
		return false
	}
	return true
}

type calibrateLRCResponse struct {
	Status     string `json:"status"`
	OffsetMs   int    `json:"offset_ms"`
	Matched    int    `json:"matched"`
	TotalHits  int    `json:"total_hits"`
	SpreadMs   int    `json:"spread_ms"`
	DurationMs int    `json:"duration_ms"`
	Language   string `json:"language"`
	Reason     string `json:"reason"`
}

func (p *MultiSourceLyricsProvider) calibrateLRCViaWhisper(
	ctx context.Context,
	absAudioPath string,
	doc *domain.SyncedLyrics,
) (*calibrateLRCResponse, error) {
	calCtx, cancel := context.WithTimeout(ctx, 35*time.Second)
	defer cancel()

	payload, _ := json.Marshal(map[string]any{
		"audioPath": absAudioPath,
		"lines":     doc.Lines,
	})
	req, err := http.NewRequestWithContext(calCtx, http.MethodPost, p.sttURL+"/api/v1/stt/calibrate-lrc", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")

	client := &http.Client{Timeout: 35 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, fmt.Errorf("stt calibrate-lrc HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}

	var parsed calibrateLRCResponse
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return nil, err
	}
	return &parsed, nil
}

func shiftLyricsByOffset(doc *domain.SyncedLyrics, offsetMs int) {
	if doc == nil || offsetMs == 0 {
		return
	}
	for i := range doc.Lines {
		doc.Lines[i].StartMs = maxInt(0, doc.Lines[i].StartMs+offsetMs)
		doc.Lines[i].EndMs = maxInt(doc.Lines[i].StartMs+250, doc.Lines[i].EndMs+offsetMs)
		for j := range doc.Lines[i].Syllables {
			s := maxInt(0, doc.Lines[i].Syllables[j].StartMs+offsetMs)
			e := maxInt(s+60, doc.Lines[i].Syllables[j].EndMs+offsetMs)
			doc.Lines[i].Syllables[j].StartMs = s
			doc.Lines[i].Syllables[j].EndMs = e
		}
	}
}

func joinSyncedLinesAsPlain(doc *domain.SyncedLyrics) string {
	if doc == nil || len(doc.Lines) == 0 {
		return ""
	}
	parts := make([]string, 0, len(doc.Lines))
	for _, ln := range doc.Lines {
		t := strings.TrimSpace(ln.Text)
		if t != "" {
			parts = append(parts, t)
		}
	}
	return strings.Join(parts, "\n")
}

func (p *MultiSourceLyricsProvider) alignViaWhisperStream(
	ctx context.Context,
	absAudioPath string,
	plainLyrics string,
	onPartial func(partial *domain.SyncedLyrics),
) (*domain.SyncedLyrics, error) {
	alignCtx, cancel := context.WithTimeout(ctx, 180*time.Second)
	defer cancel()

	payload, _ := json.Marshal(map[string]any{
		"audioPath":   absAudioPath,
		"plainLyrics": plainLyrics,
	})
	req, err := http.NewRequestWithContext(alignCtx, http.MethodPost, p.sttURL+"/api/v1/stt/align-song-stream", bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")

	client := &http.Client{Timeout: 180 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, fmt.Errorf("stt align-song-stream HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)

	var lastDoc *domain.SyncedLyrics
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var ev struct {
			Partial  bool                `json:"partial"`
			Progress int                 `json:"progress"`
			Error    string              `json:"error"`
			Lyrics   domain.SyncedLyrics `json:"lyrics"`
		}
		if err := json.Unmarshal(line, &ev); err != nil {
			continue
		}
		if ev.Error != "" {
			return nil, fmt.Errorf("stt stream error: %s", ev.Error)
		}
		docCopy := ev.Lyrics
		lastDoc = &docCopy
		if ev.Partial && onPartial != nil && len(docCopy.Lines) > 0 {
			onPartial(&docCopy)
		}
	}
	if err := scanner.Err(); err != nil && lastDoc == nil {
		return nil, err
	}
	return lastDoc, nil
}

func scoreLyricCandidate(
	targetTitle, targetArtist string,
	targetDurSec int,
	candTitle, candArtist string,
	candDurSec int,
	hasSynced bool,
) float64 {
	nt := domain.NormalizeText(targetTitle)
	ct := domain.NormalizeText(candTitle)
	if nt == "" || ct == "" {
		return -100
	}

	score := 0.0
	if hasSynced {
		score += 40
	} else {
		score += 10
	}

	if nt == ct {
		score += 45
	} else if strings.Contains(ct, nt) || strings.Contains(nt, ct) {
		score += 30
	} else {
		// Simple token recall
		tWords := strings.Fields(nt)
		hits := 0
		for _, w := range tWords {
			if len(w) >= 2 && strings.Contains(" "+ct+" ", " "+w+" ") {
				hits++
			}
		}
		if len(tWords) == 0 || float64(hits)/float64(len(tWords)) < 0.5 {
			return -50
		}
		score += 22 * (float64(hits) / float64(len(tWords)))
	}

	na := domain.NormalizeText(targetArtist)
	ca := domain.NormalizeText(candArtist)
	if na != "" && ca != "" {
		if na == ca || strings.Contains(ca, na) || strings.Contains(na, ca) {
			score += 28
		}
	}

	if targetDurSec > 0 && candDurSec > 0 {
		diff := math.Abs(float64(targetDurSec - candDurSec))
		if diff <= 3 {
			score += 24
		} else if diff <= 8 {
			score += 12
		} else if diff > 18 {
			score -= math.Min(65, diff*1.8)
		}
	}
	return score
}

// ParseLRC converts synced `[mm:ss.xx] lyric` text into SyncedLyrics with proportional word syllables
// so the 3D particle karaoke illuminates smoothly word-by-word.
func ParseLRC(raw string, durationMs int) *domain.SyncedLyrics {
	type timedEntry struct {
		startMs int
		text    string
	}
	var entries []timedEntry
	for _, rawLine := range strings.Split(raw, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || lrcMetaRe.MatchString(line) {
			continue
		}
		matches := lrcTimestampRe.FindAllStringSubmatch(line, -1)
		if len(matches) == 0 {
			continue
		}
		text := strings.TrimSpace(lrcTimestampRe.ReplaceAllString(line, ""))
		if text == "" || text == "♪" || sectionRe.MatchString(text) || creditLineRe.MatchString(text) {
			continue
		}
		for _, m := range matches {
			mins, _ := strconv.Atoi(m[1])
			secs, _ := strconv.Atoi(m[2])
			frac := m[3]
			ms := 0
			switch len(frac) {
			case 1:
				v, _ := strconv.Atoi(frac)
				ms = v * 100
			case 2:
				v, _ := strconv.Atoi(frac)
				ms = v * 10
			case 3:
				ms, _ = strconv.Atoi(frac)
			}
			entries = append(entries, timedEntry{
				startMs: (mins*60+secs)*1000 + ms,
				text:    text,
			})
		}
	}
	if len(entries) < 2 {
		return nil
	}
	sort.SliceStable(entries, func(i, j int) bool {
		return entries[i].startMs < entries[j].startMs
	})

	lines := make([]domain.LyricLine, 0, len(entries))
	for i, e := range entries {
		endMs := e.startMs + 3400
		if i+1 < len(entries) {
			nextStart := entries[i+1].startMs
			if nextStart > e.startMs+250 {
				endMs = minInt(e.startMs+5200, nextStart-60)
			}
		} else if durationMs > e.startMs+400 {
			endMs = minInt(e.startMs+4500, durationMs)
		}
		if endMs <= e.startMs+200 {
			endMs = e.startMs + 800
		}

		words := strings.Fields(e.text)
		totalChars := 0
		for _, w := range words {
			totalChars += maxInt(1, len([]rune(w)))
		}
		syls := make([]domain.LyricSyllable, 0, len(words))
		cur := float64(e.startMs)
		span := float64(endMs - e.startMs)
		for _, w := range words {
			share := (float64(maxInt(1, len([]rune(w)))) / float64(maxInt(1, totalChars))) * span
			sMs := int(math.Round(cur))
			eMs := maxInt(sMs+60, int(math.Round(cur+share)))
			syls = append(syls, domain.LyricSyllable{
				Text:         w,
				StartMs:      sMs,
				EndMs:        eMs,
				IsPartOfWord: false,
			})
			cur += share
		}
		lines = append(lines, domain.LyricLine{
			Text:      e.text,
			StartMs:   e.startMs,
			EndMs:     endMs,
			Syllables: syls,
		})
	}

	return &domain.SyncedLyrics{
		SyncType:   "Word",
		OffsetMs:   0,
		DurationMs: durationMs,
		Lines:      lines,
	}
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
