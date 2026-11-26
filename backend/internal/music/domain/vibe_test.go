package domain

import "testing"

func TestCurateMoodSetMatchesOpenEndedHeartbreakRequest(t *testing.T) {
	tracks := []Track{
		{ID: "t1", Title: "QLONA", Artist: "KAROL G", HasLyrics: true},
		{ID: "t2", Title: "Mil Horas", Artist: "Los Abuelos de la Nada", HasLyrics: true},
		{ID: "t3", Title: "Someone You Loved", Artist: "Lewis Capaldi", HasLyrics: true},
		{ID: "t4", Title: "Runaway", Artist: "AURORA", HasLyrics: true},
		{ID: "t5", Title: "Levels", Artist: "Avicii", HasLyrics: true},
	}
	profiles := map[string]TrackVibeProfile{
		"t1": {TrackID: "t1", Vibe: "urbano_perreo", Energy: 4, Lang: "es", Moods: []string{"perreo", "fiesta", "sensual"}},
		"t2": {TrackID: "t2", Vibe: "rock_espanol", Energy: 3, Lang: "es", Moods: []string{"despecho", "corazon roto", "nostalgia", "lluvia"}},
		"t3": {TrackID: "t3", Vibe: "chill_melancolico", Energy: 1, Lang: "en", Moods: []string{"corazon roto", "triste", "desamor", "balada"}},
		"t4": {TrackID: "t4", Vibe: "indie_etereo", Energy: 2, Lang: "en", Moods: []string{"nostalgia", "melancolico", "noche"}},
		"t5": {TrackID: "t5", Vibe: "electronica_edm", Energy: 5, Lang: "en", Moods: []string{"fiesta", "gym", "euforico"}},
	}

	set, _, score := CurateMoodSet(tracks, profiles, MoodCurateCriteria{
		MoodLabel: "corazón roto",
		Keywords:  []string{"corazon roto", "despecho", "triste", "desamor"},
		EnergyMin: 1,
		EnergyMax: 3,
		Limit:     3,
	})
	if len(set) < 2 || score < 2.0 {
		t.Fatalf("expected >=2 heartbreak matches with strong score, got len=%d score=%.2f", len(set), score)
	}
	for _, tr := range set {
		if tr.ID == "t1" || tr.ID == "t5" {
			t.Fatalf("expected upbeat party tracks (t1/t5) excluded from heartbreak set, got %s", tr.ID)
		}
	}
}
