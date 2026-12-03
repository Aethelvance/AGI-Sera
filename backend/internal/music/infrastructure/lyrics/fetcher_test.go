package lyrics

import (
	"strings"
	"testing"

	"agi-sera/backend/internal/music/domain"
)

func TestExtractGeniusLyricsHTMLCleansBoilerplate(t *testing.T) {
	sample := `
	<html><body>
	<div class="Lyrics__Container" data-lyrics-container="true">
		<div>12 ContributorsSong Title Lyrics</div>
		[Intro]<br/>
		Primera línea real de prueba<br/>
		Segunda línea con &amp; entidad<br/>
		[Coro]<br/>
		Tercera línea cantada aquí<br/>
		Cuarta línea limpia14Embed
	</div>
	</body></html>`

	got := ExtractGeniusLyricsHTML(sample, "Song Title", "Artist")
	lines := strings.Split(got, "\n")
	if len(lines) != 4 {
		t.Fatalf("expected 4 cleaned lines, got %d: %q", len(lines), got)
	}
	if lines[0] != "Primera línea real de prueba" {
		t.Fatalf("unexpected first line: %q", lines[0])
	}
	if lines[1] != "Segunda línea con & entidad" {
		t.Fatalf("expected unescaped html entity, got: %q", lines[1])
	}
	if lines[3] != "Cuarta línea limpia" {
		t.Fatalf("expected stripped Embed suffix, got: %q", lines[3])
	}
}

func TestIsPlausibleTranscribedLyricsRejectsMinecraftHallucinations(t *testing.T) {
	fake := &domain.SyncedLyrics{
		Lines: []domain.LyricLine{
			{Text: "Este es el rap de Minecraft", StartMs: 2860, EndMs: 4800},
			{Text: "Minecraft", StartMs: 7600, EndMs: 8300},
			{Text: "Ajá", StartMs: 9980, EndMs: 10680},
			{Text: "¡Suscríbete al canal!", StartMs: 30940, EndMs: 31420},
			{Text: "Se fue cuando", StartMs: 60000, EndMs: 60900},
			{Text: "me vio la luz", StartMs: 63680, EndMs: 64560},
			{Text: "¡Suscríbete al canal!", StartMs: 90000, EndMs: 90740},
		},
	}
	if isPlausibleTranscribedLyrics(fake, 108000) {
		t.Fatalf("expected fake Minecraft remix hallucinations to be rejected")
	}

	realSong := &domain.SyncedLyrics{
		Lines: []domain.LyricLine{
			{Text: "A esta hora siempre te empiezo a pensar", StartMs: 14970, EndMs: 18100},
			{Text: "Y es porque te extraño más de lo normal", StartMs: 18400, EndMs: 21500},
			{Text: "Camino despacio mirando la ciudad", StartMs: 22100, EndMs: 25400},
			{Text: "Buscando señales que ya no volverán", StartMs: 26000, EndMs: 29200},
			{Text: "La noche se apaga y vuelve tu canción", StartMs: 35200, EndMs: 38600},
			{Text: "Dejando recuerdos en mi habitación", StartMs: 39100, EndMs: 42500},
		},
	}
	if !isPlausibleTranscribedLyrics(realSong, 149000) {
		t.Fatalf("expected real multi-line vocal song to pass plausibility gate")
	}
}

func TestStripYouTubeTitleNoise(t *testing.T) {
	cases := map[string]string{
		"Nightcore - Oye Niña (Lyrics)":            "Oye Niña",
		"Oye Niña [AMV Sub Español]":               "Oye Niña",
		"Firework (Rock Version) (Lyrics) - AMV":   "Firework",
		"Tu nana [Subtitulado]":                    "Tu nana",
		"Tu nana (Subtítulos en Español)":          "Tu nana",
		"Tu nana [Con Letra HD]":                   "Tu nana",
	}
	for in, want := range cases {
		if got := StripYouTubeTitleNoise(in); got != want {
			t.Fatalf("StripYouTubeTitleNoise(%q) = %q, want %q", in, got, want)
		}
	}

	cleanTitle, cleanArtist := splitCleanMetadata("Babi - Tu nana [Subtitulado]", "Shine Potato")
	if cleanTitle != "Tu nana" || cleanArtist != "Babi" {
		t.Fatalf("splitCleanMetadata = (%q, %q), want (\"Tu nana\", \"Babi\")", cleanTitle, cleanArtist)
	}

	if isPlausibleLyricsLengthForDuration(strings.Repeat("a", 12776), 182) {
		t.Fatalf("expected 12,776-char cypher lyrics to be rejected for a 182s track")
	}
	if !isPlausibleLyricsLengthForDuration(strings.Repeat("a", 1800), 182) {
		t.Fatalf("expected 1,800-char lyrics to pass duration length gate for a 182s track")
	}
}

func TestAudioVerifiedMatchDistinguishesHomonymSongs(t *testing.T) {
	whisperSample := "Oye niña te digo una cosita y es que se te ve linda y quiero conocerte perdona mi atrevimiento"
	wrongSong := "Oye niña baílame porque tú me provocas moviéndote así el corazón se me acelera"
	rightSong := "Oye niña, te digo una cosita\nY es que se te ve linda\nY quiero conocerte\nPerdona mi atrevimiento pero no puedo dejar que te vayas"

	wMatch, wRec := ScoreLyricsAudioMatch(wrongSong, whisperSample)
	rMatch, rRec := ScoreLyricsAudioMatch(rightSong, whisperSample)

	if wMatch >= 4 && wRec >= 0.25 {
		t.Fatalf("expected wrong homonym to fail audio match (matched=%d recall=%.2f)", wMatch, wRec)
	}
	if rMatch < 6 || rRec < 0.70 {
		t.Fatalf("expected Xriz Oye Niña to match audio strongly (matched=%d recall=%.2f)", rMatch, rRec)
	}
}

func TestAudioVerifiedMatchToleratesWhisperPhoneticMishearings(t *testing.T) {
	// Simulated noisy/Nightcore Whisper output with realistic phonetic slips:
	// "vaya"->"vayas", "bueno"->"vuelo", "corason"->"corazón", "arrebatao"->"arrebatado", "ase"->"hace"
	noisyWhisper := "bueno infinito corason arrebatao ase que te vaya"
	officialLyrics := "Vuelo al infinito mi corazón arrebatado hace que no te vayas nunca"
	unrelatedSong := "Salimos de noche bailando bajo luces rojas en la ciudad entera"

	okMatch, okScore := ScoreLyricsAudioMatch(officialLyrics, noisyWhisper)
	badMatch, badScore := ScoreLyricsAudioMatch(unrelatedSong, noisyWhisper)

	if okMatch < 5 || okScore < 0.75 {
		t.Fatalf("expected phonetic/fuzzy matcher to recognize noisy Whisper sample (matched=%d score=%.2f)", okMatch, okScore)
	}
	if badMatch >= 3 || badScore >= 0.24 {
		t.Fatalf("expected unrelated song to remain rejected (matched=%d score=%.2f)", badMatch, badScore)
	}
}

func TestSelectConsensusLyricsOutvotesOutlierHomonym(t *testing.T) {
	res := []providerResult{
		{source: "kugou", plainLyrics: "Oye niña bailame porque me provocas asi en la pista", score: 92},
		{source: "lrclib", plainLyrics: "Oye niña te digo una cosita se te ve linda quiero conocerte perdona mi atrevimiento", score: 85},
		{source: "genius", plainLyrics: "Oye niña te digo una cosita y es que se te ve linda quiero conocerte perdona mi atrevimiento", score: 80},
	}
	_, plain, size := SelectConsensusLyrics(res)
	if size != 2 {
		t.Fatalf("expected agreeing cluster size 2, got %d", size)
	}
	if !strings.Contains(plain, "atrevimiento") {
		t.Fatalf("expected consensus lyrics to win over single high-scoring outlier, got %q", plain)
	}
}
