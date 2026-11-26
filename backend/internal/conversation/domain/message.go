package domain

import (
	"errors"
	"strings"
)

const MaxPromptRunes = 4000

type Role string

const (
	RoleUser      Role = "user"
	RoleAssistant Role = "assistant"
)

type HistoryMessage struct {
	Role Role   `json:"role"`
	Text string `json:"text"`
}

type Prompt struct {
	value string
}

func NewPrompt(raw string) (Prompt, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return Prompt{}, errors.New("prompt cannot be empty")
	}
	if len([]rune(trimmed)) > MaxPromptRunes {
		return Prompt{}, errors.New("prompt exceeds maximum length")
	}
	return Prompt{value: trimmed}, nil
}

func (p Prompt) String() string {
	return p.value
}

type SpeechOptions struct {
	Voice string
	Lang  string
	Speed float64
}

type SynthesizeResult struct {
	Wav     []byte
	SynthMs float64
	VoiceID string
}

type AudioChunk struct {
	Wav     []byte
	SynthMs float64
	VoiceID string
	IsFinal bool
}

type StreamEventType string

const (
	EventThinking StreamEventType = "thinking"
	EventAction   StreamEventType = "action"
	EventSentence StreamEventType = "sentence"
	EventAudio    StreamEventType = "audio"
	EventDone     StreamEventType = "done"
	EventError    StreamEventType = "error"
)

type StreamEvent struct {
	Type            StreamEventType      `json:"type"`
	Index           int                  `json:"index,omitempty"`
	ChunkIndex      int                  `json:"chunkIndex,omitempty"`
	IsSentenceStart bool                 `json:"isSentenceStart,omitempty"`
	IsSentenceEnd   bool                 `json:"isSentenceEnd,omitempty"`
	Text            string               `json:"text,omitempty"`
	AudioBase64     string               `json:"audioBase64,omitempty"`
	MimeType        string               `json:"mimeType,omitempty"`
	SynthMs         float64              `json:"synthMs,omitempty"`
	VoiceID         string               `json:"voiceId,omitempty"`
	FullText        string               `json:"fullText,omitempty"`
	Action          *ClientAction        `json:"action,omitempty"`
	Mood            *SessionMoodSnapshot `json:"mood,omitempty"`
	Error           string               `json:"error,omitempty"`
}
