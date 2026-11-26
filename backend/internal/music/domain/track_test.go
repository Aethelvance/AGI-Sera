package domain

import "testing"

func TestScoreCandidatePrefersOfficialNormalDurationOverShortAndLongMix(t *testing.T) {
	query := "Interstellar Cornfield Chase Hans Zimmer"
	official := SearchCandidate{
		URL:         "https://youtube.com/watch?v=1",
		Title:       "Hans Zimmer - Cornfield Chase (Official Audio)",
		Channel:     "Hans Zimmer - Topic",
		DurationSec: 126,
		Verified:    true,
	}
	shortVid := SearchCandidate{
		URL:         "https://youtube.com/watch?v=2",
		Title:       "Cornfield Chase #shorts",
		Channel:     "Random",
		DurationSec: 22,
	}
	hourMix := SearchCandidate{
		URL:         "https://youtube.com/watch?v=3",
		Title:       "Interstellar Cornfield Chase 1 Hour Version",
		Channel:     "Loops",
		DurationSec: 3600,
	}
	karaoke := SearchCandidate{
		URL:         "https://youtube.com/watch?v=4",
		Title:       "Cornfield Chase Hans Zimmer Karaoke Cover",
		Channel:     "Covers",
		DurationSec: 130,
	}

	sOfficial := ScoreCandidate(query, official)
	sShort := ScoreCandidate(query, shortVid)
	sHour := ScoreCandidate(query, hourMix)
	sKaraoke := ScoreCandidate(query, karaoke)

	if sOfficial <= sShort || sOfficial <= sHour || sOfficial <= sKaraoke {
		t.Fatalf("expected official (%.3f) to beat short (%.3f), hour (%.3f), karaoke (%.3f)",
			sOfficial, sShort, sHour, sKaraoke)
	}
	if IsAllowedCandidate(hourMix) {
		t.Fatalf("expected 1-hour mix to be hard-rejected by 10-minute ceiling")
	}
	if IsAllowedCandidate(SearchCandidate{DurationSec: 0}) {
		t.Fatalf("expected livestream (0s) to be hard-rejected")
	}
	if !IsAllowedCandidate(official) {
		t.Fatalf("expected 126s official track to be allowed")
	}
}

func TestSmartFuzzyFindLocalMatchAndAntiFalsePositive(t *testing.T) {
	tracks := []Track{
		{ID: "yt_qlona", Title: "KAROL G, Peso Pluma - QLONA (Visualizer)", Artist: "KAROL G", Source: "local", HasLyrics: false},
		{ID: "sp_qlona", Title: "QLONA", Artist: "KAROL G, Peso Pluma", Source: "spotify_local", HasLyrics: true},
		{ID: "sp_provenza", Title: "PROVENZA", Artist: "KAROL G", Source: "spotify_local", HasLyrics: true},
		{ID: "sp_falls", Title: "All Falls Down (feat. Juliander)", Artist: "Alan Walker, Noah Cyrus", Source: "spotify_local", HasLyrics: true},
	}

	// 1. "Qlona de Karol G" (with Spanish stopword "de") must match sp_qlona (prefers HasLyrics!)
	tr, score := FindLocalMatch("ponme qlona de karol g", tracks)
	if tr.ID != "sp_qlona" || score < 0.72 {
		t.Fatalf("expected sp_qlona with high score, got id=%s score=%.3f", tr.ID, score)
	}

	// 2. Phonetic/STT typo "clona" or "provensa" must still match cleanly!
	trTypo, scoreTypo := FindLocalMatch("clona de karol g", tracks)
	if trTypo.ID != "sp_qlona" || scoreTypo < 0.72 {
		t.Fatalf("expected phonetic match sp_qlona for 'clona', got id=%s score=%.3f", trTypo.ID, scoreTypo)
	}
	trProv, scoreProv := FindLocalMatch("provensa", tracks)
	if trProv.ID != "sp_provenza" || scoreProv < 0.72 {
		t.Fatalf("expected phonetic match sp_provenza for 'provensa', got id=%s score=%.3f", trProv.ID, scoreProv)
	}

	// 3. Title with "(feat. ...)" matches clean query "all falls down alan walker"
	trFeat, scoreFeat := FindLocalMatch("all falls down alan walker", tracks)
	if trFeat.ID != "sp_falls" || scoreFeat < 0.72 {
		t.Fatalf("expected sp_falls match ignoring feat tag, got id=%s score=%.3f", trFeat.ID, scoreFeat)
	}

	// 4. ANTI FALSE POSITIVE: "TQG de Karol G" (a song we DON'T have by an artist we DO have) MUST NOT match QLONA!
	trMissing, scoreMissing := FindLocalMatch("TQG de Karol G", tracks)
	if scoreMissing >= 0.72 {
		t.Fatalf("expected TQG NOT to falsely match local Karol G song, got id=%s score=%.3f", trMissing.ID, scoreMissing)
	}

	// 5. Artist radio finds all deduplicated Karol G songs
	karolList := FindTracksByArtist("Karol G", tracks)
	if len(karolList) != 2 {
		t.Fatalf("expected 2 deduplicated Karol G tracks, got %d", len(karolList))
	}
}

func TestScoreCandidatePrefersTopicAndOfficialAudioOverOfficialVideo(t *testing.T) {
	query := "Yarge Micro TDH he pasado por mucho remix"
	topicAudio := SearchCandidate{
		URL:         "https://youtube.com/watch?v=topic",
		Title:       "he pasado por mucho (REMIX)",
		Channel:     "Yarge - Topic",
		DurationSec: 250,
	}
	officialVideo := SearchCandidate{
		URL:         "https://youtube.com/watch?v=video",
		Title:       "Yarge, Micro TDH, Yami Safdie - he pasado por mucho (REMIX) (Official Video)",
		Channel:     "Yarge",
		DurationSec: 270,
		Verified:    true,
	}
	if ScoreCandidate(query, topicAudio) <= ScoreCandidate(query, officialVideo) {
		t.Fatalf("expected - Topic studio audio (%.3f) to outrank Official Video (%.3f)",
			ScoreCandidate(query, topicAudio), ScoreCandidate(query, officialVideo))
	}
}
