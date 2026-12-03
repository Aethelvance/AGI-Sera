package domain

import (
	"strings"
	"unicode"
)

const (
	minStrongStopRunes         = 16
	firstClauseSoftCutMinRunes = 45
	laterSoftCutMinRunes       = 75
	hardSpaceFallbackRunes     = 125
)

// SentenceBuffer accumulates streaming LLM tokens and yields speakable clauses/sentences
// without ever splitting mid-word or breaking short prosodic phrases.
type SentenceBuffer struct {
	buf          strings.Builder
	emittedCount int
}

func NewSentenceBuffer() *SentenceBuffer {
	return &SentenceBuffer{}
}

// Push appends a streamed token delta and returns any completed speakable sentences.
func (sb *SentenceBuffer) Push(delta string) []string {
	if delta == "" {
		return nil
	}
	sb.buf.WriteString(delta)
	return sb.extract()
}

// Flush returns any remaining buffered text at the end of the LLM stream.
func (sb *SentenceBuffer) Flush() string {
	remaining := sanitizeForSpeech(sb.buf.String())
	sb.buf.Reset()
	if remaining != "" {
		sb.emittedCount++
	}
	return remaining
}

func (sb *SentenceBuffer) extract() []string {
	var sentences []string
	current := sb.buf.String()

	for {
		cutIdx := findSentenceBoundary(current, sb.emittedCount == 0)
		if cutIdx < 0 {
			break
		}
		raw := current[:cutIdx]
		rest := current[cutIdx:]
		cleaned := sanitizeForSpeech(raw)
		if cleaned != "" {
			sentences = append(sentences, cleaned)
			sb.emittedCount++
		}
		current = strings.TrimLeftFunc(rest, unicode.IsSpace)
	}

	sb.buf.Reset()
	sb.buf.WriteString(current)
	return sentences
}

func findSentenceBoundary(s string, isFirstClause bool) int {
	runes := []rune(s)
	n := len(runes)
	if n < 8 {
		return -1
	}

	bytePos := 0
	for i := 0; i < n; i++ {
		r := runes[i]
		rLen := len(string(r))
		nextPos := bytePos + rLen

		if r == '\n' && i >= 6 {
			return nextPos
		}

		isStrongStop := i >= minStrongStopRunes && (r == '.' || r == '!' || r == '?' || r == '…')

		// For the opening clause only, allow a clean cut at comma/semicolon/colon once
		// at least 45 runes have accumulated (a complete phrase), minimizing TTFA without
		// chopping short greetings like "Hola, soy Sera".
		isEarlyClauseStop := isFirstClause &&
			i >= firstClauseSoftCutMinRunes &&
			(r == ',' || r == ';' || r == ':')

		isLaterSoftStop := !isFirstClause &&
			i >= laterSoftCutMinRunes &&
			(r == ';' || r == ':')

		if isStrongStop || isEarlyClauseStop || isLaterSoftStop {
			// Avoid cutting inside decimal numbers like "3.14"
			if r == '.' && i > 0 && i+1 < n && unicode.IsDigit(runes[i-1]) && unicode.IsDigit(runes[i+1]) {
				bytePos = nextPos
				continue
			}

			// Keep mid-sentence spoken hesitation fillers ("eh... eh...", "he… he…") intact in one TTS chunk
			if (r == '.' || r == '…') && isHesitationEllipsis(runes, i) {
				bytePos = nextPos
				continue
			}

			// Keep consecutive punctuation and closing quotes attached to the sentence
			j := i + 1
			endPos := nextPos
			for j < n {
				nr := runes[j]
				if nr == '.' || nr == '!' || nr == '?' || nr == '…' ||
					nr == '"' || nr == '\'' || nr == ')' || nr == '»' || nr == '”' {
					endPos += len(string(nr))
					j++
					continue
				}
				break
			}

			if j < n && unicode.IsSpace(runes[j]) {
				return endPos
			}
		}

		// Safety valve for very long unpunctuated spans: cut strictly at a full-word space
		if i >= hardSpaceFallbackRunes && unicode.IsSpace(r) {
			return bytePos
		}

		bytePos = nextPos
	}

	return -1
}

// isHesitationEllipsis reports whether runes[dotIdx] begins an ellipsis directly after
// a spoken hesitation token ("eh" or "he"), so mid-sentence disfluencies like
// "La verdad es que, eh... eh... no me acuerdo." are never split across TTS chunks.
func isHesitationEllipsis(runes []rune, dotIdx int) bool {
	if dotIdx <= 0 {
		return false
	}
	if runes[dotIdx] == '.' {
		hasAdjacentDot := (dotIdx+1 < len(runes) && runes[dotIdx+1] == '.') ||
			(dotIdx > 0 && runes[dotIdx-1] == '.')
		if !hasAdjacentDot {
			return false
		}
	} else if runes[dotIdx] != '…' {
		return false
	}

	// Find the start of the word directly preceding the ellipsis.
	end := dotIdx
	for end > 0 && runes[end-1] == '.' {
		end--
	}
	start := end
	for start > 0 && unicode.IsLetter(runes[start-1]) {
		start--
	}
	word := strings.ToLower(string(runes[start:end]))
	return word == "eh" || word == "he" || word == "este" || word == "ver" || word == "espera"
}

// sanitizeForSpeech strips markdown formatting markers and converts essay-style
// punctuation (semicolons and non-numeric colons) into natural spoken pauses.
func sanitizeForSpeech(raw string) string {
	replacer := strings.NewReplacer(
		"**", "",
		"__", "",
		"`", "",
		"###", "",
		"##", "",
		"#", "",
		"*", "",
	)
	cleaned := replacer.Replace(raw)
	fields := strings.Fields(cleaned)
	joined := strings.Join(fields, " ")
	joined = normalizeSpokenPunctuation(joined)
	for _, r := range joined {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			return joined
		}
	}
	return ""
}

// normalizeSpokenPunctuation replaces essay punctuation (';' and non-numeric ':')
// with natural spoken ',' or '.' while preserving clock times and ratios like "14:30".
func normalizeSpokenPunctuation(s string) string {
	if !strings.ContainsAny(s, ";:") {
		return s
	}
	runes := []rune(s)
	out := make([]rune, 0, len(runes))
	for i, r := range runes {
		switch r {
		case ';':
			out = append(out, ',')
		case ':':
			prevDigit := i > 0 && unicode.IsDigit(runes[i-1])
			nextDigit := i+1 < len(runes) && unicode.IsDigit(runes[i+1])
			if prevDigit && nextDigit {
				out = append(out, r)
				continue
			}
			// Look ahead past spaces: use '.' before uppercase or end-of-clause, ',' before lowercase.
			j := i + 1
			for j < len(runes) && unicode.IsSpace(runes[j]) {
				j++
			}
			if j >= len(runes) || unicode.IsUpper(runes[j]) {
				out = append(out, '.')
			} else {
				out = append(out, ',')
			}
		default:
			out = append(out, r)
		}
	}
	return string(out)
}
