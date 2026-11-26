package application

import (
	"context"
	"strings"
	"unicode"

	"agi-sera/backend/internal/turngate/domain"
)

const (
	GateVersion          = "turngate-v2-nouls"
	MinCoherentRespond   = 0.55
	MinDirectedRespond   = 0.50
	MinCompleteRespond   = 0.48
	MinCoherentInterrupt = 0.70
	MinDirectedInterrupt = 0.62
	MinCompleteInterrupt = 0.52
)

// Common Whisper silence/noise hallucinations in Spanish & English filtered deterministically in code.
var knownHallucinations = map[string]struct{}{
	"gracias":                     {},
	"gracias por ver":             {},
	"gracias por ver el video":    {},
	"subtitulos realizados por":   {},
	"subtitulos por la comunidad": {},
	"suscribete":                  {},
	"suscribete al canal":         {},
	"amaraorg":                    {},
	"thank you":                   {},
	"thanks for watching":         {},
	"you":                         {},
	"hmm":                         {},
	"mmm":                         {},
	"uh":                          {},
	"eh":                          {},
	"ah":                          {},
}

type EvaluateTurnUseCase struct {
	judge domain.TurnJudgePort
}

func NewEvaluateTurnUseCase(judge domain.TurnJudgePort) *EvaluateTurnUseCase {
	return &EvaluateTurnUseCase{judge: judge}
}

func (uc *EvaluateTurnUseCase) Execute(
	ctx context.Context,
	input domain.TurnContext,
) domain.TurnDecision {
	cleaned := strings.TrimSpace(input.Transcript)
	normalized := normalizeWords(cleaned)
	words := strings.Fields(normalized)

	// 1. Deterministic code vetoes before spending a Jev call
	if len(words) == 0 || letterCount(normalized) < 2 {
		return codeVeto(cleaned, "empty_or_non_speech")
	}

	if _, bad := knownHallucinations[normalized]; bad {
		return codeVeto(cleaned, "whisper_hallucination")
	}

	if input.AssistantIsSpeaking || input.AssistantRecentlySpoke {
		if IsLikelyAssistantEcho(cleaned, input.AssistantCurrentUtterance, input.LastAssistantMessage) {
			return codeVeto(cleaned, "assistant_echo_overlap")
		}
	}

	hasWakeWord := mentionsSera(words)

	if input.AssistantIsSpeaking {
		if len(words) == 1 && !isExplicitStopWord(words[0]) && !hasWakeWord {
			return codeVeto(cleaned, "single_word_noise_while_speaking")
		}
	}

	// Graceful code fallback if Jev key isn't configured
	if uc.judge == nil {
		if input.AssistantIsSpeaking {
			if len(words) >= 2 || isExplicitStopWord(words[0]) || hasWakeWord {
				return domain.TurnDecision{
					Action:     domain.ActionInterruptAndRespond,
					Transcript: cleaned,
					Reason:     "fallback_no_judge_interrupt",
					Confidence: 0.6,
					Judgment:   domain.TurnJudgment{Source: "code_fallback"},
				}
			}
			return codeVeto(cleaned, "fallback_ignore_while_speaking")
		}
		return domain.TurnDecision{
			Action:     domain.ActionRespond,
			Transcript: cleaned,
			Reason:     "fallback_no_judge_respond",
			Confidence: 0.6,
			Judgment:   domain.TurnJudgment{Source: "code_fallback"},
		}
	}

	// 2. Call Jev System One (3 orthogonal calibrated nouls in 1 single POST)
	judgment, err := uc.judge.JudgeTurn(ctx, domain.TurnContext{
		Transcript:                cleaned,
		AssistantIsSpeaking:       input.AssistantIsSpeaking,
		AssistantCurrentUtterance: strings.TrimSpace(input.AssistantCurrentUtterance),
		LastAssistantMessage:      strings.TrimSpace(input.LastAssistantMessage),
		UserLookingAtCamera:       input.UserLookingAtCamera,
		IsPartial:                 input.IsPartial,
		ForcedCommit:              input.ForcedCommit,
		SilenceMs:                 input.SilenceMs,
		SpeechDurationMs:          input.SpeechDurationMs,
	})
	if err != nil {
		// If user explicitly called "Sera" while idle, still respond gracefully on Jev timeout
		if !input.AssistantIsSpeaking && hasWakeWord {
			return domain.TurnDecision{
				Action:     domain.ActionRespond,
				Transcript: cleaned,
				Reason:     "wake_word_sera_fallback",
				Confidence: 0.65,
				Judgment:   judgment,
			}
		}
		// Fail closed while Sera is speaking (never cut her on a Jev timeout/error)
		if input.AssistantIsSpeaking || input.IsPartial || len(words) < 2 {
			return domain.TurnDecision{
				Action:     domain.ActionIgnore,
				Transcript: cleaned,
				Reason:     "judge_error_fail_closed",
				Confidence: 0,
				Judgment:   judgment,
			}
		}
		return domain.TurnDecision{
			Action:     domain.ActionRespond,
			Transcript: cleaned,
			Reason:     "judge_error_idle_fallback",
			Confidence: 0.5,
			Judgment:   judgment,
		}
	}

	// 3. Explicit confidence gates in code (weakest-link rule per jev-production-grade)
	// Calling her explicitly by name ("Sera") strongly confirms directed intent (after echo check!).
	effectiveDirected := judgment.IsDirectedToAssistant
	if hasWakeWord && judgment.IsCoherentSpeech >= 0.50 && effectiveDirected < 0.88 {
		effectiveDirected = 0.88
	}
	minSignal := min2(judgment.IsCoherentSpeech, effectiveDirected)

	if input.AssistantIsSpeaking {
		// Strict barge-in gate: cut Sera ONLY on coherent, directed, complete speech (or explicit stop / wake-word)
		if judgment.IsCoherentSpeech >= MinCoherentInterrupt &&
			effectiveDirected >= MinDirectedInterrupt &&
			(judgment.IsCompleteTurn >= MinCompleteInterrupt || input.ForcedCommit || isExplicitStopPhrase(words)) {
			reason := "jev_confirmed_barge_in"
			if hasWakeWord {
				reason = "wake_word_sera_barge_in"
			}
			return domain.TurnDecision{
				Action:     domain.ActionInterruptAndRespond,
				Transcript: cleaned,
				Reason:     reason,
				Confidence: min2(minSignal, judgment.IsCompleteTurn),
				Judgment:   judgment,
			}
		}
		if !input.ForcedCommit &&
			!input.IsPartial &&
			judgment.IsCoherentSpeech >= MinCoherentInterrupt &&
			effectiveDirected >= MinDirectedInterrupt &&
			judgment.IsCompleteTurn < MinCompleteInterrupt {
			return domain.TurnDecision{
				Action:     domain.ActionWaitMore,
				Transcript: cleaned,
				Reason:     "jev_barge_in_incomplete_wait",
				Confidence: minSignal,
				Judgment:   judgment,
			}
		}
		return domain.TurnDecision{
			Action:     domain.ActionIgnore,
			Transcript: cleaned,
			Reason:     "jev_ignore_while_speaking",
			Confidence: minSignal,
			Judgment:   judgment,
		}
	}

	// Idle / listening gate
	if judgment.IsCoherentSpeech < MinCoherentRespond || effectiveDirected < MinDirectedRespond {
		return domain.TurnDecision{
			Action:     domain.ActionIgnore,
			Transcript: cleaned,
			Reason:     "jev_noise_or_undirected",
			Confidence: minSignal,
			Judgment:   judgment,
		}
	}

	// Direct greeting or call to "Sera" (1-2 words like "Sera", "Oye Sera", "Hola Sera") sends immediately
	if hasWakeWord && len(words) <= 2 {
		return domain.TurnDecision{
			Action:     domain.ActionRespond,
			Transcript: cleaned,
			Reason:     "wake_word_sera_respond",
			Confidence: minSignal,
			Judgment:   judgment,
		}
	}

	if !input.ForcedCommit && !input.IsPartial && judgment.IsCompleteTurn < MinCompleteRespond {
		return domain.TurnDecision{
			Action:     domain.ActionWaitMore,
			Transcript: cleaned,
			Reason:     "jev_incomplete_utterance_wait",
			Confidence: minSignal,
			Judgment:   judgment,
		}
	}

	reason := "jev_confirmed_respond"
	if hasWakeWord {
		reason = "wake_word_sera_respond"
	}
	return domain.TurnDecision{
		Action:     domain.ActionRespond,
		Transcript: cleaned,
		Reason:     reason,
		Confidence: min2(minSignal, judgment.IsCompleteTurn),
		Judgment:   judgment,
	}
}

func codeVeto(transcript, reason string) domain.TurnDecision {
	return domain.TurnDecision{
		Action:     domain.ActionIgnore,
		Transcript: transcript,
		Reason:     reason,
		Confidence: 1.0,
		Judgment: domain.TurnJudgment{
			Source: "code_veto",
		},
	}
}

func isExplicitStopWord(word string) bool {
	switch word {
	case "para", "espera", "detente", "basta", "callate", "silencio", "stop", "alto":
		return true
	default:
		return false
	}
}

func isExplicitStopPhrase(words []string) bool {
	return len(words) > 0 && isExplicitStopWord(words[0])
}

func mentionsSera(words []string) bool {
	for _, w := range words {
		if w == "sera" {
			return true
		}
	}
	return false
}

// IsLikelyAssistantEcho returns true when transcribed mic text overlaps significantly
// with what Sera is currently speaking or just spoke (speaker bleed / acoustic echo).
func IsLikelyAssistantEcho(userText, currentUtterance, lastAssistantMessage string) bool {
	userNorm := normalizeWords(userText)
	if userNorm == "" {
		return false
	}
	if isLikelyEcho(userNorm, normalizeWords(currentUtterance)) {
		return true
	}
	if isLikelyEcho(userNorm, normalizeWords(lastAssistantMessage)) {
		return true
	}
	return false
}

// IsExplicitBargeInWord reports whether a single-word partial is a wake/stop command worth showing immediately.
func IsExplicitBargeInWord(text string) bool {
	words := strings.Fields(normalizeWords(text))
	if len(words) == 0 {
		return false
	}
	return isExplicitStopWord(words[0]) || mentionsSera(words)
}

func isLikelyEcho(userNorm, assistantNorm string) bool {
	if userNorm == "" || assistantNorm == "" {
		return false
	}
	if strings.Contains(assistantNorm, userNorm) && len(userNorm) >= 4 {
		return true
	}
	uWords := strings.Fields(userNorm)
	if len(uWords) == 0 {
		return false
	}
	aSet := make(map[string]struct{})
	for _, w := range strings.Fields(assistantNorm) {
		if len(w) >= 3 {
			aSet[w] = struct{}{}
		}
	}
	if len(aSet) == 0 {
		return false
	}
	matches := 0
	meaningful := 0
	for _, w := range uWords {
		if len(w) < 3 {
			continue
		}
		meaningful++
		if _, ok := aSet[w]; ok {
			matches++
		}
	}
	if meaningful == 0 {
		return false
	}
	return float64(matches)/float64(meaningful) >= 0.55
}

func normalizeWords(text string) string {
	var b strings.Builder
	lastSpace := true
	for _, r := range strings.ToLower(text) {
		switch r {
		case 'á', 'à', 'ä':
			r = 'a'
		case 'é', 'è', 'ë':
			r = 'e'
		case 'í', 'ì', 'ï':
			r = 'i'
		case 'ó', 'ò', 'ö':
			r = 'o'
		case 'ú', 'ù', 'ü':
			r = 'u'
		case 'ñ':
			r = 'n'
		}
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
			lastSpace = false
		} else if !lastSpace {
			b.WriteByte(' ')
			lastSpace = true
		}
	}
	return strings.TrimSpace(b.String())
}

func letterCount(s string) int {
	n := 0
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			n++
		}
	}
	return n
}

func min2(a, b float64) float64 {
	if a < b {
		return a
	}
	return b
}
