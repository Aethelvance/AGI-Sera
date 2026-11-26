package httpadapter

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	turnapp "agi-sera/backend/internal/turngate/application"
	turndomain "agi-sera/backend/internal/turngate/domain"
	"github.com/coder/websocket"
)

type browserControlMsg struct {
	Type             string `json:"type"`
	Speaking         bool   `json:"speaking"`
	CurrentUtterance string `json:"currentUtterance"`
	LastMessage      string `json:"lastMessage"`
}

type sttIncomingMsg struct {
	Type         string `json:"type"`
	Text         string `json:"text"`
	SpeechMs     int    `json:"speechMs"`
	SilenceMs    int    `json:"silenceMs"`
	ForcedCommit bool   `json:"forcedCommit"`
}

type voiceSessionState struct {
	mu                        sync.RWMutex
	assistantIsSpeaking       bool
	assistantCurrentUtterance string
	recentUtterances          []string
	lastAssistantMessage      string
	lastStoppedAt             time.Time
}

func (s *voiceSessionState) update(speaking bool, currentUtterance, lastMsg string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.assistantIsSpeaking && !speaking {
		s.lastStoppedAt = time.Now()
	}
	s.assistantIsSpeaking = speaking
	trimmed := strings.TrimSpace(currentUtterance)
	s.assistantCurrentUtterance = trimmed
	if trimmed != "" {
		if len(s.recentUtterances) == 0 || s.recentUtterances[len(s.recentUtterances)-1] != trimmed {
			s.recentUtterances = append(s.recentUtterances, trimmed)
			if len(s.recentUtterances) > 3 {
				s.recentUtterances = s.recentUtterances[len(s.recentUtterances)-3:]
			}
		}
	}
	if lastMsg != "" {
		s.lastAssistantMessage = lastMsg
	}
}

func (s *voiceSessionState) snapshot() (bool, string, string, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	recentWindow := strings.Join(s.recentUtterances, " ")
	if recentWindow == "" {
		recentWindow = s.assistantCurrentUtterance
	}
	recentlyStopped := !s.assistantIsSpeaking && !s.lastStoppedAt.IsZero() && time.Since(s.lastStoppedAt) <= 1500*time.Millisecond
	return s.assistantIsSpeaking, recentWindow, s.lastAssistantMessage, recentlyStopped
}

func (h *Handler) handleVoiceWS(w http.ResponseWriter, r *http.Request) {
	if h.sttURL == "" {
		http.Error(w, "stt worker unconfigured", http.StatusServiceUnavailable)
		return
	}

	browserConn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		InsecureSkipVerify: true,
	})
	if err != nil {
		return
	}
	defer browserConn.CloseNow()
	browserConn.SetReadLimit(1 << 20)

	sttWSURL := strings.Replace(strings.TrimRight(h.sttURL, "/"), "http://", "ws://", 1)
	sttWSURL = strings.Replace(sttWSURL, "https://", "wss://", 1) + "/ws/transcribe"

	dialCtx, cancelDial := context.WithTimeout(r.Context(), 5*time.Second)
	sttConn, _, err := websocket.Dial(dialCtx, sttWSURL, nil)
	cancelDial()
	if err != nil {
		log.Printf("[voice-ws] failed to connect to STT worker (%s): %v", sttWSURL, err)
		_ = writeWSJSON(r.Context(), browserConn, map[string]any{
			"type":  "error",
			"error": "No se pudo conectar con el servicio de voz local (STT).",
		})
		_ = browserConn.Close(websocket.StatusTryAgainLater, "stt unreachable")
		return
	}
	defer sttConn.CloseNow()
	sttConn.SetReadLimit(1 << 20)

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	var browserWriteMu sync.Mutex
	sendToBrowser := func(payload map[string]any) error {
		browserWriteMu.Lock()
		defer browserWriteMu.Unlock()
		return writeWSJSON(ctx, browserConn, payload)
	}

	var sttWriteMu sync.Mutex
	sendControlToSTT := func(payload map[string]any) error {
		sttWriteMu.Lock()
		defer sttWriteMu.Unlock()
		return writeWSJSON(ctx, sttConn, payload)
	}

	session := &voiceSessionState{}

	// Goroutine 1: Browser -> Python STT (binary PCM16 + JSON assistant_state control)
	go func() {
		defer cancel()
		for {
			msgType, data, readErr := browserConn.Read(ctx)
			if readErr != nil {
				return
			}
			if msgType == websocket.MessageBinary {
				sttWriteMu.Lock()
				writeErr := sttConn.Write(ctx, websocket.MessageBinary, data)
				sttWriteMu.Unlock()
				if writeErr != nil {
					return
				}
				continue
			}

			var ctrl browserControlMsg
			if err := json.Unmarshal(data, &ctrl); err != nil {
				continue
			}
			switch ctrl.Type {
			case "assistant_state":
				session.update(ctrl.Speaking, ctrl.CurrentUtterance, ctrl.LastMessage)
			case "clear":
				_ = sendControlToSTT(map[string]any{"type": "clear"})
			}
		}
	}()

	// Goroutine 2: Python STT -> JEV TurnGate -> Browser
	for {
		msgType, data, readErr := sttConn.Read(ctx)
		if readErr != nil {
			return
		}
		if msgType != websocket.MessageText {
			continue
		}

		var ev sttIncomingMsg
		if err := json.Unmarshal(data, &ev); err != nil {
			continue
		}

		switch ev.Type {
		case "speech_start":
			// While Sera is speaking (or in reverb tail), keep listening in backend for true barge-in
			// but don't flash "Tú: Escuchando…" on screen from speaker bleed until non-echo words arrive.
			speaking, _, _, recentlyStopped := session.snapshot()
			if !speaking && !recentlyStopped {
				_ = sendToBrowser(map[string]any{"type": "speech_start"})
			}

		case "partial":
			trimmed := strings.TrimSpace(ev.Text)
			if trimmed == "" {
				continue
			}
			speaking, recentUtterances, lastMsg, recentlyStopped := session.snapshot()
			if speaking || recentlyStopped {
				if turnapp.IsLikelyAssistantEcho(trimmed, recentUtterances, lastMsg) {
					continue
				}
				// Ignore stray 1-word bleed fragments unless it's a real stop/wake word ("Sera", "Para")
				if len(strings.Fields(trimmed)) < 2 && !turnapp.IsExplicitBargeInWord(trimmed) {
					continue
				}
			}
			_ = sendToBrowser(map[string]any{
				"type":     "partial",
				"text":     trimmed,
				"speechMs": ev.SpeechMs,
			})

		case "final":
			text := strings.TrimSpace(ev.Text)
			if text == "" {
				_ = sendToBrowser(map[string]any{
					"type":       "verdict",
					"action":     turndomain.ActionIgnore,
					"transcript": "",
					"reason":     "empty_stt_output",
				})
				continue
			}

			speaking, recentUtterances, lastMsg, recentlyStopped := session.snapshot()
			var lookingAtCamera *bool
			if h.visionUseCase != nil {
				vCtx, vCancel := context.WithTimeout(ctx, 70*time.Millisecond)
				if vState, vErr := h.visionUseCase.Snapshot(vCtx); vErr == nil && vState.PersonPresent {
					looking := vState.Gaze.LookingAtCamera
					lookingAtCamera = &looking
				}
				vCancel()
			}

			var decision turndomain.TurnDecision
			if h.turnGate != nil {
				evalCtx, evalCancel := context.WithTimeout(ctx, 3800*time.Millisecond)
				decision = h.turnGate.Execute(evalCtx, turndomain.TurnContext{
					Transcript:                text,
					AssistantIsSpeaking:       speaking,
					AssistantRecentlySpoke:    recentlyStopped,
					AssistantCurrentUtterance: recentUtterances,
					LastAssistantMessage:      lastMsg,
					UserLookingAtCamera:       lookingAtCamera,
					IsPartial:                 false,
					ForcedCommit:              ev.ForcedCommit,
					SilenceMs:                 ev.SilenceMs,
					SpeechDurationMs:          ev.SpeechMs,
				})
				evalCancel()
			} else {
				decision = turnapp.NewEvaluateTurnUseCase(nil).Execute(ctx, turndomain.TurnContext{
					Transcript:                text,
					AssistantIsSpeaking:       speaking,
					AssistantRecentlySpoke:    recentlyStopped,
					AssistantCurrentUtterance: recentUtterances,
				})
			}

			log.Printf(
				"[voice-gate] action=%s reason=%s speaking=%v source=%s latency=%dms coh=%.2f dir=%.2f comp=%.2f text=%q",
				decision.Action,
				decision.Reason,
				speaking,
				decision.Judgment.Source,
				decision.Judgment.LatencyMs,
				decision.Judgment.IsCoherentSpeech,
				decision.Judgment.IsDirectedToAssistant,
				decision.Judgment.IsCompleteTurn,
				decision.Transcript,
			)

			if decision.Action == turndomain.ActionWaitMore {
				_ = sendControlToSTT(map[string]any{
					"type":   "keep_listening",
					"prefix": decision.Transcript,
				})
			}

			_ = sendToBrowser(map[string]any{
				"type":       "verdict",
				"action":     decision.Action,
				"transcript": decision.Transcript,
				"reason":     decision.Reason,
				"confidence": decision.Confidence,
				"judgment":   decision.Judgment,
			})
		}
	}
}

func writeWSJSON(ctx context.Context, conn *websocket.Conn, payload map[string]any) error {
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	return conn.Write(ctx, websocket.MessageText, raw)
}
