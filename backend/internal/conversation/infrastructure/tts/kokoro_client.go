package tts

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"agi-sera/backend/internal/conversation/domain"
)

type KokoroClient struct {
	baseURL    string
	httpClient *http.Client
}

func NewKokoroClient(baseURL string) *KokoroClient {
	return &KokoroClient{
		baseURL: strings.TrimRight(baseURL, "/"),
		httpClient: &http.Client{
			Timeout: 60 * time.Second,
		},
	}
}

type synthesizePayload struct {
	Text  string  `json:"text"`
	Voice string  `json:"voice"`
	Lang  string  `json:"lang"`
	Speed float64 `json:"speed"`
}

func (c *KokoroClient) Synthesize(
	ctx context.Context,
	text string,
	opts domain.SpeechOptions,
) (domain.SynthesizeResult, error) {
	body, err := json.Marshal(synthesizePayload{
		Text:  text,
		Voice: opts.Voice,
		Lang:  opts.Lang,
		Speed: opts.Speed,
	})
	if err != nil {
		return domain.SynthesizeResult{}, err
	}

	t0 := time.Now()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/synthesize", bytes.NewReader(body))
	if err != nil {
		return domain.SynthesizeResult{}, err
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return domain.SynthesizeResult{}, fmt.Errorf("tts worker request failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		errBody, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 8192))
		return domain.SynthesizeResult{}, fmt.Errorf("tts worker status %d: %s", resp.StatusCode, strings.TrimSpace(string(errBody)))
	}

	wav, err := io.ReadAll(resp.Body)
	if err != nil {
		return domain.SynthesizeResult{}, err
	}

	synthMs := float64(time.Since(t0).Milliseconds())
	if raw := resp.Header.Get("X-Synth-Ms"); raw != "" {
		if parsed, parseErr := strconv.ParseFloat(raw, 64); parseErr == nil {
			synthMs = parsed
		}
	}

	voiceID := resp.Header.Get("X-Voice-Id")
	if voiceID == "" {
		voiceID = opts.Voice
	}

	return domain.SynthesizeResult{
		Wav:     wav,
		SynthMs: synthMs,
		VoiceID: voiceID,
	}, nil
}

func (c *KokoroClient) SynthesizeStream(
	ctx context.Context,
	text string,
	opts domain.SpeechOptions,
	onChunk func(chunk domain.AudioChunk) error,
) error {
	body, err := json.Marshal(synthesizePayload{
		Text:  text,
		Voice: opts.Voice,
		Lang:  opts.Lang,
		Speed: opts.Speed,
	})
	if err != nil {
		return err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/synthesize/stream", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("tts stream request failed: %w", err)
	}
	defer resp.Body.Close()

	// Fallback to non-streaming endpoint if worker does not implement /synthesize/stream (e.g. Kokoro)
	if resp.StatusCode == http.StatusNotFound {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 8192))
		res, synthErr := c.Synthesize(ctx, text, opts)
		if synthErr != nil {
			return synthErr
		}
		return onChunk(domain.AudioChunk{
			Wav:     res.Wav,
			SynthMs: res.SynthMs,
			VoiceID: res.VoiceID,
			IsFinal: true,
		})
	}

	if resp.StatusCode != http.StatusOK {
		errBody, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 8192))
		return fmt.Errorf("tts stream status %d: %s", resp.StatusCode, strings.TrimSpace(string(errBody)))
	}

	voiceID := resp.Header.Get("X-Voice-Id")
	if voiceID == "" {
		voiceID = opts.Voice
	}

	// Read binary frames: [uint32 len][uint8 flags][float32 synthMs][WAV bytes]
	var header [9]byte
	for {
		_, err := io.ReadFull(resp.Body, header[:])
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return fmt.Errorf("tts stream read header: %w", err)
		}

		payloadLen := binary.BigEndian.Uint32(header[0:4])
		flags := header[4]
		synthMs := float64(math.Float32frombits(binary.BigEndian.Uint32(header[5:9])))

		if payloadLen == 0 || payloadLen > 16*1024*1024 {
			return fmt.Errorf("tts stream invalid chunk length: %d", payloadLen)
		}

		wav := make([]byte, payloadLen)
		if _, err := io.ReadFull(resp.Body, wav); err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return fmt.Errorf("tts stream read payload: %w", err)
		}

		if err := onChunk(domain.AudioChunk{
			Wav:     wav,
			SynthMs: synthMs,
			VoiceID: voiceID,
			IsFinal: (flags & 1) != 0,
		}); err != nil {
			return err
		}
	}
}

func (c *KokoroClient) HealthCheck(ctx context.Context) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/health", nil)
	if err != nil {
		return err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
	}()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("tts worker unhealthy: status %d", resp.StatusCode)
	}
	return nil
}
