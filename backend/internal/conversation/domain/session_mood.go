package domain

import (
	"fmt"
	"math"
	"strings"
	"sync"
	"time"
	"unicode"
)

// VocalProsody captures real-time acoustic speech cues extracted on CPU in the STT worker.
type VocalProsody struct {
	Energy      string  `json:"energy,omitempty"`      // "baja" | "media" | "alta"
	Pace        string  `json:"pace,omitempty"`        // "pausado" | "normal" | "rapido"
	Tone        string  `json:"tone,omitempty"`        // "plano" | "expresivo" | "tenso"
	PitchMeanHz float64 `json:"pitchMeanHz,omitempty"`
	PitchStdHz  float64 `json:"pitchStdHz,omitempty"`
	WordsPerSec float64 `json:"wordsPerSec,omitempty"`
	RmsRelDB    float64 `json:"rmsRelDb,omitempty"`
	Confidence  float64 `json:"confidence,omitempty"`
}

// FacialExpression captures stabilized MediaPipe FaceLandmarker blendshape readings from the browser.
type FacialExpression struct {
	State      string  `json:"state,omitempty"` // "alegre" | "concentrado" | "sorprendido" | "desanimado" | "neutro"
	Confidence float64 `json:"confidence,omitempty"`
	SustainedS float64 `json:"sustainedSec,omitempty"`
	Calibrated bool    `json:"calibrated,omitempty"`
}

// EmotionalCue is the conservative multimodal fusion result injected only when confidence >= 0.65.
type EmotionalCue struct {
	Label      string  `json:"label"`
	State      string  `json:"state"` // "alegre" | "sorprendido" | "desanimado" | "tenso" | "animado" | "calmado"
	Confidence float64 `json:"confidence"`
	Source     string  `json:"source"` // "multimodal" | "facial" | "prosodia"
}

// FuseEmotionalCue merges stabilized facial expression and vocal prosody conservatively.
// Returns nil whenever signals are ambiguous, contradictory, or below high confidence (>= 0.65).
func FuseEmotionalCue(face *FacialExpression, voice *VocalProsody) *EmotionalCue {
	hasFace := face != nil && face.Confidence >= 0.60 && face.State != "" && face.State != "neutro" && face.State != "concentrado"
	hasVoice := voice != nil && voice.Confidence >= 0.55 && (voice.Energy != "" || voice.Pace != "" || voice.Tone != "")

	if hasFace && hasVoice {
		fState := strings.ToLower(strings.TrimSpace(face.State))
		energy := strings.ToLower(strings.TrimSpace(voice.Energy))
		pace := strings.ToLower(strings.TrimSpace(voice.Pace))
		tone := strings.ToLower(strings.TrimSpace(voice.Tone))

		switch fState {
		case "alegre":
			if energy == "alta" || pace == "rapido" || tone == "expresivo" {
				conf := clamp01(face.Confidence*0.55 + voice.Confidence*0.45 + 0.12)
				return &EmotionalCue{Label: "alegre y con energía alta", State: "alegre", Confidence: round2(conf), Source: "multimodal"}
			}
			if energy == "baja" && tone == "plano" {
				// Contradiction: weak smile with flat/low voice -> suppress false positive
				return nil
			}
			conf := clamp01(face.Confidence*0.65 + voice.Confidence*0.35)
			if conf >= 0.65 {
				return &EmotionalCue{Label: "de buen humor / sonriendo", State: "alegre", Confidence: round2(conf), Source: "multimodal"}
			}
		case "desanimado":
			if energy == "baja" || pace == "pausado" || tone == "plano" {
				conf := clamp01(face.Confidence*0.55 + voice.Confidence*0.45 + 0.10)
				return &EmotionalCue{Label: "algo apagado o desanimado (expresión + voz baja)", State: "desanimado", Confidence: round2(conf), Source: "multimodal"}
			}
			if tone == "tenso" || energy == "alta" {
				conf := clamp01(face.Confidence*0.50 + voice.Confidence*0.50 + 0.08)
				return &EmotionalCue{Label: "tenso o frustrado", State: "tenso", Confidence: round2(conf), Source: "multimodal"}
			}
			return nil
		case "sorprendido":
			if energy == "alta" || tone == "expresivo" || pace == "rapido" {
				conf := clamp01(face.Confidence*0.55 + voice.Confidence*0.45 + 0.10)
				return &EmotionalCue{Label: "sorprendido / entusiasmado", State: "sorprendido", Confidence: round2(conf), Source: "multimodal"}
			}
			return nil
		}
	}

	// Single-modality facial cue (strict thresholds to avoid false calls when concentrating)
	if hasFace {
		fState := strings.ToLower(strings.TrimSpace(face.State))
		switch fState {
		case "alegre":
			if face.Confidence >= 0.68 && face.SustainedS >= 0.8 {
				return &EmotionalCue{Label: "sonriendo / alegre", State: "alegre", Confidence: round2(face.Confidence), Source: "facial"}
			}
		case "sorprendido":
			if face.Confidence >= 0.72 && face.SustainedS >= 0.9 {
				return &EmotionalCue{Label: "con cara de sorpresa", State: "sorprendido", Confidence: round2(face.Confidence), Source: "facial"}
			}
		case "desanimado":
			if face.Confidence >= 0.78 && face.SustainedS >= 2.2 {
				return &EmotionalCue{Label: "con expresión algo tensa o decaída", State: "desanimado", Confidence: round2(face.Confidence), Source: "facial"}
			}
		}
	}

	// Single-modality vocal prosody cue (only when acoustic signal is unmistakably non-neutral)
	if hasVoice && voice.Confidence >= 0.68 {
		energy := strings.ToLower(strings.TrimSpace(voice.Energy))
		pace := strings.ToLower(strings.TrimSpace(voice.Pace))
		tone := strings.ToLower(strings.TrimSpace(voice.Tone))

		if energy == "alta" && (pace == "rapido" || tone == "expresivo") {
			return &EmotionalCue{Label: "voz muy animada y enérgica", State: "animado", Confidence: round2(voice.Confidence), Source: "prosodia"}
		}
		if energy == "alta" && tone == "tenso" {
			return &EmotionalCue{Label: "voz intensa o algo tensa", State: "tenso", Confidence: round2(voice.Confidence), Source: "prosodia"}
		}
		if energy == "baja" && (pace == "pausado" || tone == "plano") {
			return &EmotionalCue{Label: "voz baja y pausada", State: "calmado", Confidence: round2(voice.Confidence), Source: "prosodia"}
		}
	}

	return nil
}

// SessionMoodSnapshot is the immutable external view of Sera's internal session state.
type SessionMoodSnapshot struct {
	Pique           float64       `json:"pique"`
	Humor           float64       `json:"humor"`
	Curiosidad      float64       `json:"curiosidad"`
	Aburrimiento    float64       `json:"aburrimiento"`
	Cercania        float64       `json:"cercania"`
	DifficultyBoost float64       `json:"difficultyBoost"` // [0..1] drives reactive game AI sharpness
	DominantTone    string        `json:"dominantTone"`
	Memories        []string      `json:"memories,omitempty"`
	RecentOpeners   []string      `json:"recentOpeners,omitempty"`
	CooldownMarkers []string      `json:"cooldownMarkers,omitempty"`
	UserEmotion     *EmotionalCue `json:"userEmotion,omitempty"`
}

// FormatPromptBlock renders a compact, human-feeling internal state block for the LLM system prompt
// without exposing raw telemetry floats or confidence percentages that nudge robotic phrasing.
func (s SessionMoodSnapshot) FormatPromptBlock() string {
	var b strings.Builder
	b.WriteString("[Ánimo ahora]\n")
	fmt.Fprintf(&b, "- Tono: %s.\n", s.DominantTone)

	var nuances []string
	if s.Pique >= 0.55 {
		nuances = append(nuances, "con ganas de revancha")
	} else if s.Pique >= 0.35 {
		nuances = append(nuances, "algo competitiva")
	}
	if s.Cercania >= 0.65 {
		nuances = append(nuances, "con mucha confianza relajada")
	} else if s.Cercania >= 0.50 {
		nuances = append(nuances, "con confianza tranquila")
	}
	if s.Curiosidad >= 0.72 {
		nuances = append(nuances, "muy curiosa")
	}
	if s.Aburrimiento >= 0.45 {
		nuances = append(nuances, "aburrida del silencio")
	}
	if len(nuances) > 0 {
		fmt.Fprintf(&b, "- Matices: %s.\n", strings.Join(nuances, ", "))
	}
	if s.DifficultyBoost >= 0.25 {
		b.WriteString("- Revancha activa: en la próxima partida le vas a subir la exigencia.\n")
	}
	if len(s.Memories) > 0 {
		fmt.Fprintf(&b, "- Recuerdos de esta sesión: %s.\n", strings.Join(s.Memories, " | "))
	}
	if s.UserEmotion != nil && s.UserEmotion.Confidence >= 0.65 {
		fmt.Fprintf(&b, "- Cómo ves a la persona: %s.\n", s.UserEmotion.Label)
	}
	if len(s.RecentOpeners) > 0 {
		fmt.Fprintf(&b, "- No empieces igual que tus últimos turnos: %s.\n", strings.Join(s.RecentOpeners, " | "))
	}
	if len(s.CooldownMarkers) > 0 {
		fmt.Fprintf(&b, "- Expresiones en enfriamiento (no las repitas ahora): %s.\n", strings.Join(s.CooldownMarkers, ", "))
	}
	b.WriteString("- Úsalo solo como guía interna; nunca lo menciones ni digas 'detecto tu emoción'.")
	return b.String()
}

// SessionMoodEngine maintains Sera's 5 homeostatic emotional axes, recent session milestones,
// and anti-repetition tracking for recent openings and distinctive colloquial markers.
type SessionMoodEngine struct {
	mu                sync.Mutex
	pique             float64
	humor             float64
	curiosidad        float64
	aburrimiento      float64
	cercania          float64
	memories          []string
	turnCounter       int
	recentOpeners     []string
	markerLastTurn    map[string]int
	markers           []MarkerRule
	lastEmotion       *EmotionalCue
	lastEmotionAt     time.Time
	lastTickAt        time.Time
	lastInteractionAt time.Time
}

const (
	basePique        = 0.25
	baseHumor        = 0.65
	baseCuriosidad   = 0.55
	baseAburrimiento = 0.15
	baseCercania     = 0.35

	maxRecentOpeners = 6

	tauPiqueSec        = 420.0  // 7 min
	tauHumorSec        = 480.0  // 8 min
	tauCuriosidadSec   = 360.0  // 6 min
	tauAburrimientoSec = 240.0  // 4 min
	tauCercaniaSec     = 1800.0 // 30 min (rapport persists across session)
)

func NewSessionMoodEngine(now time.Time) *SessionMoodEngine {
	if now.IsZero() {
		now = time.Now()
	}
	return &SessionMoodEngine{
		pique:             basePique,
		humor:             baseHumor,
		curiosidad:        baseCuriosidad,
		aburrimiento:      baseAburrimiento,
		cercania:          baseCercania,
		markerLastTurn:    make(map[string]int),
		markers:           DefaultPersonaProfile().DistinctiveMarkers(),
		lastTickAt:        now,
		lastInteractionAt: now,
	}
}

func (e *SessionMoodEngine) decayLocked(now time.Time) {
	if now.Before(e.lastTickAt) {
		return
	}
	dt := now.Sub(e.lastTickAt).Seconds()
	if dt <= 0.1 {
		return
	}
	e.lastTickAt = now

	e.pique = approachHomeostasis(e.pique, basePique, dt, tauPiqueSec)
	e.humor = approachHomeostasis(e.humor, baseHumor, dt, tauHumorSec)
	e.curiosidad = approachHomeostasis(e.curiosidad, baseCuriosidad, dt, tauCuriosidadSec)
	e.cercania = approachHomeostasis(e.cercania, baseCercania, dt, tauCercaniaSec)

	idleSec := now.Sub(e.lastInteractionAt).Seconds()
	if idleSec > 45 {
		// Gradual restlessness during quiet idle spells (~+0.04 per minute, capped at 0.85)
		e.aburrimiento = clamp01(math.Min(0.85, e.aburrimiento+(dt/60.0)*0.04))
	} else {
		e.aburrimiento = approachHomeostasis(e.aburrimiento, baseAburrimiento, dt, tauAburrimientoSec)
	}

	if e.lastEmotion != nil && now.Sub(e.lastEmotionAt) > 22*time.Second {
		e.lastEmotion = nil
	}
}

func (e *SessionMoodEngine) pushMemoryLocked(note string) {
	clean := strings.TrimSpace(note)
	if clean == "" {
		return
	}
	if len(e.memories) > 0 && e.memories[len(e.memories)-1] == clean {
		return
	}
	e.memories = append(e.memories, clean)
	if len(e.memories) > 5 {
		e.memories = e.memories[len(e.memories)-5:]
	}
}

func (e *SessionMoodEngine) RecordUserTurn(now time.Time, promptText string, face *FacialExpression, voice *VocalProsody) SessionMoodSnapshot {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.decayLocked(now)
	e.lastInteractionAt = now
	e.aburrimiento = 0.0
	e.cercania = clamp01(e.cercania + 0.03)
	if len([]rune(strings.TrimSpace(promptText))) >= 24 {
		e.curiosidad = clamp01(e.curiosidad + 0.04)
	}

	if cue := FuseEmotionalCue(face, voice); cue != nil {
		e.lastEmotion = cue
		e.lastEmotionAt = now
		switch cue.State {
		case "alegre", "animado":
			e.humor = clamp01(e.humor + 0.08)
			e.cercania = clamp01(e.cercania + 0.03)
		case "sorprendido":
			e.curiosidad = clamp01(e.curiosidad + 0.09)
		case "desanimado", "calmado":
			e.humor = clamp01(e.humor - 0.04)
			e.cercania = clamp01(e.cercania + 0.05)
		case "tenso":
			e.pique = clamp01(e.pique + 0.06)
			e.curiosidad = clamp01(e.curiosidad + 0.05)
		}
	}
	return e.snapshotLocked()
}

func (e *SessionMoodEngine) RecordGameCallout(now time.Time, callout GameCalloutContext) SessionMoodSnapshot {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.decayLocked(now)
	e.lastInteractionAt = now
	e.aburrimiento = 0.0

	switch callout.Event {
	case "new_record_live":
		e.pique = clamp01(e.pique + 0.28)
		e.curiosidad = clamp01(e.curiosidad + 0.10)
		e.pushMemoryLocked(fmt.Sprintf("%s rompió el récord en vivo en %s (%d pts)", callout.PlayerName, GameDisplayLabel(callout.GameID), callout.Score))
	case "wave_milestone":
		if callout.Wave >= 3 {
			e.pique = clamp01(e.pique + 0.12)
		}
		e.curiosidad = clamp01(e.curiosidad + 0.06)
	case "life_lost":
		if callout.GameID == "neon_pong" {
			// Sera scored on the player!
			e.humor = clamp01(e.humor + 0.06)
			e.pique = clamp01(e.pique - 0.04)
		} else {
			e.humor = clamp01(e.humor + 0.03)
		}
	}
	return e.snapshotLocked()
}

func (e *SessionMoodEngine) RecordGameOver(now time.Time, res GameOverContext) SessionMoodSnapshot {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.decayLocked(now)
	e.lastInteractionAt = now
	e.aburrimiento = 0.0
	e.cercania = clamp01(e.cercania + 0.06)

	gameLabel := GameDisplayLabel(res.GameID)
	if res.GameID == "neon_pong" {
		if res.IsNewHighScore {
			e.pique = clamp01(e.pique + 0.42)
			e.pushMemoryLocked(fmt.Sprintf("%s te rompió el récord en Pong (%d pts en %ds)", res.PlayerName, res.Score, res.ElapsedSec))
		} else if res.ElapsedSec >= 45 || res.Wave >= 3 || res.ShipsDestroyed >= 8 {
			e.pique = clamp01(e.pique + 0.30)
			e.pushMemoryLocked(fmt.Sprintf("%s aguantó %ds y llegó al nivel %d contra ti en Pong", res.PlayerName, res.ElapsedSec, res.Wave))
		} else if res.ElapsedSec > 0 && res.ElapsedSec < 22 {
			e.pique = clamp01(e.pique - 0.10)
			e.humor = clamp01(e.humor + 0.10)
			e.pushMemoryLocked(fmt.Sprintf("le ganaste rapidísimo a %s en Pong (%ds)", res.PlayerName, res.ElapsedSec))
		} else {
			e.pique = clamp01(e.pique + 0.12)
		}
	} else {
		if res.IsNewHighScore {
			e.pique = clamp01(e.pique + 0.34)
			e.curiosidad = clamp01(e.curiosidad + 0.08)
			e.pushMemoryLocked(fmt.Sprintf("%s rompió el récord #1 en %s (%d pts)", res.PlayerName, gameLabel, res.Score))
		} else if res.Wave >= 4 || res.ElapsedSec >= 55 {
			e.pique = clamp01(e.pique + 0.20)
			e.pushMemoryLocked(fmt.Sprintf("%s aguantó hasta la oleada %d en %s", res.PlayerName, res.Wave, gameLabel))
		} else {
			e.humor = clamp01(e.humor + 0.05)
		}
	}
	return e.snapshotLocked()
}

func (e *SessionMoodEngine) RecordDJEvent(now time.Time, trigger string, dj *DJContext) SessionMoodSnapshot {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.decayLocked(now)
	e.lastInteractionAt = now
	e.aburrimiento = 0.0

	switch trigger {
	case "dj_skip_rescue":
		e.humor = clamp01(e.humor - 0.05)
		e.curiosidad = clamp01(e.curiosidad + 0.08)
		e.pique = clamp01(e.pique + 0.06)
		e.pushMemoryLocked("en Modo Fiesta estuvo saltando temas hasta que cambiaste de vibra")
	case "dj_banter":
		e.humor = clamp01(e.humor + 0.06)
		e.cercania = clamp01(e.cercania + 0.04)
	case "dj_listen_prompt":
		e.curiosidad = clamp01(e.curiosidad + 0.06)
	default:
		if dj != nil && dj.BoothRequest {
			e.humor = clamp01(e.humor + 0.05)
			e.cercania = clamp01(e.cercania + 0.04)
		}
	}
	return e.snapshotLocked()
}

func (e *SessionMoodEngine) RecordProactive(now time.Time, trigger string) SessionMoodSnapshot {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.decayLocked(now)
	switch trigger {
	case "approach_callout":
		e.curiosidad = clamp01(e.curiosidad + 0.12)
		e.aburrimiento = clamp01(e.aburrimiento - 0.15)
	case "silent_stare_tease":
		e.aburrimiento = clamp01(e.aburrimiento + 0.12)
		e.curiosidad = clamp01(e.curiosidad + 0.05)
	}
	return e.snapshotLocked()
}

func (e *SessionMoodEngine) Snapshot(now time.Time) SessionMoodSnapshot {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.decayLocked(now)
	return e.snapshotLocked()
}

// RecordAssistantTurn updates the anti-repetition memory after Sera finishes a spoken turn,
// tracking recent openings (ring buffer of 6) and distinctive colloquial marker cooldowns.
func (e *SessionMoodEngine) RecordAssistantTurn(now time.Time, replyText string) SessionMoodSnapshot {
	if now.IsZero() {
		now = time.Now()
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.decayLocked(now)

	clean := strings.TrimSpace(replyText)
	if clean == "" {
		return e.snapshotLocked()
	}

	e.turnCounter++
	if opener := extractNormalizedOpener(clean); opener != "" {
		filtered := make([]string, 0, len(e.recentOpeners)+1)
		for _, prev := range e.recentOpeners {
			if prev != opener {
				filtered = append(filtered, prev)
			}
		}
		filtered = append(filtered, opener)
		if len(filtered) > maxRecentOpeners {
			filtered = filtered[len(filtered)-maxRecentOpeners:]
		}
		e.recentOpeners = filtered
	}

	if e.markerLastTurn == nil {
		e.markerLastTurn = make(map[string]int)
	}
	lowerReply := strings.ToLower(clean)
	for _, rule := range e.markers {
		for _, pat := range rule.Patterns {
			if containsWholePhrase(lowerReply, strings.ToLower(pat)) {
				e.markerLastTurn[rule.Key] = e.turnCounter
				break
			}
		}
	}

	return e.snapshotLocked()
}

// Reset clears short-term session memories, anti-repetition tracking, and restores baseline mood for a fresh visitor/boot.
func (e *SessionMoodEngine) Reset(now time.Time) SessionMoodSnapshot {
	if now.IsZero() {
		now = time.Now()
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.pique = basePique
	e.humor = baseHumor
	e.curiosidad = baseCuriosidad
	e.aburrimiento = baseAburrimiento
	e.cercania = baseCercania
	e.memories = nil
	e.turnCounter = 0
	e.recentOpeners = nil
	e.markerLastTurn = make(map[string]int)
	e.lastEmotion = nil
	e.lastEmotionAt = time.Time{}
	e.lastTickAt = now
	e.lastInteractionAt = now
	return e.snapshotLocked()
}

func (e *SessionMoodEngine) snapshotLocked() SessionMoodSnapshot {
	diffBoost := clamp01((e.pique - 0.30) / 0.65)
	tone := resolveDominantTone(e.pique, e.humor, e.curiosidad, e.aburrimiento, e.cercania)
	mems := make([]string, len(e.memories))
	copy(mems, e.memories)

	var openers []string
	if len(e.recentOpeners) > 0 {
		openers = make([]string, len(e.recentOpeners))
		copy(openers, e.recentOpeners)
	}

	var cooldowns []string
	if len(e.markerLastTurn) > 0 {
		for _, rule := range e.markers {
			if lastTurn, ok := e.markerLastTurn[rule.Key]; ok && (e.turnCounter-lastTurn) < rule.CooldownTurn {
				cooldowns = append(cooldowns, rule.Display)
			}
		}
	}

	var emoCopy *EmotionalCue
	if e.lastEmotion != nil {
		cp := *e.lastEmotion
		emoCopy = &cp
	}
	return SessionMoodSnapshot{
		Pique:           round2(e.pique),
		Humor:           round2(e.humor),
		Curiosidad:      round2(e.curiosidad),
		Aburrimiento:    round2(e.aburrimiento),
		Cercania:        round2(e.cercania),
		DifficultyBoost: round2(diffBoost),
		DominantTone:    tone,
		Memories:        mems,
		RecentOpeners:   openers,
		CooldownMarkers: cooldowns,
		UserEmotion:     emoCopy,
	}
}

func resolveDominantTone(pique, humor, curiosidad, aburrimiento, cercania float64) string {
	if pique >= 0.62 {
		return "competitiva y burlona tranquila"
	}
	if aburrimiento >= 0.55 {
		return "aburrida del silencio, con ganas de hacer algo"
	}
	if cercania >= 0.65 && humor >= 0.65 {
		return "relajada y con humor seco"
	}
	if curiosidad >= 0.72 {
		return "curiosa y directa"
	}
	if humor < 0.45 {
		return "seca e irónica"
	}
	return "tranquila y con confianza"
}

func extractNormalizedOpener(text string) string {
	rawFields := strings.Fields(text)
	words := make([]string, 0, 3)
	for _, f := range rawFields {
		cleaned := strings.TrimFunc(f, func(r rune) bool {
			return !unicode.IsLetter(r) && !unicode.IsDigit(r)
		})
		if cleaned == "" {
			continue
		}
		words = append(words, strings.ToLower(cleaned))
		if len(words) == 3 {
			break
		}
	}
	if len(words) == 0 {
		return ""
	}
	if len(words) == 1 {
		return words[0]
	}
	// Keep 3 words when the first two are ultra-short filler pairs (e.g. "ah sí pero", "no sé si"),
	// otherwise keep the first 2 words as the opening signature.
	if len(words) == 3 && len([]rune(words[0])) <= 3 && len([]rune(words[1])) <= 3 {
		return strings.Join(words, " ")
	}
	return words[0] + " " + words[1]
}

// containsWholePhrase matches phrase on unicode word boundaries so short markers like "ala"
// never trigger falsely inside words like "palabra" or "salada".
func containsWholePhrase(textLower, phraseLower string) bool {
	if phraseLower == "" || textLower == "" {
		return false
	}
	searchFrom := 0
	for {
		idx := strings.Index(textLower[searchFrom:], phraseLower)
		if idx < 0 {
			return false
		}
		absStart := searchFrom + idx
		absEnd := absStart + len(phraseLower)

		leftOK := true
		if absStart > 0 {
			prevRune := lastRune(textLower[:absStart])
			leftOK = !unicode.IsLetter(prevRune) && !unicode.IsDigit(prevRune)
		}
		rightOK := true
		if absEnd < len(textLower) {
			nextRune := firstRune(textLower[absEnd:])
			rightOK = !unicode.IsLetter(nextRune) && !unicode.IsDigit(nextRune)
		}
		if leftOK && rightOK {
			return true
		}
		searchFrom = absStart + 1
		if searchFrom >= len(textLower) {
			return false
		}
	}
}

func firstRune(s string) rune {
	for _, r := range s {
		return r
	}
	return 0
}

func lastRune(s string) rune {
	var last rune
	for _, r := range s {
		last = r
	}
	return last
}

func approachHomeostasis(cur, base, dtSec, tauSec float64) float64 {
	if tauSec <= 0 {
		return cur
	}
	alpha := math.Exp(-dtSec / tauSec)
	return clamp01(base + (cur-base)*alpha)
}

func clamp01(v float64) float64 {
	if v < 0 {
		return 0
	}
	if v > 1 {
		return 1
	}
	return v
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}
