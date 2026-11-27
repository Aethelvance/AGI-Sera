package httpadapter

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
)

const (
	sessionVoicesTmpDir  = "/tmp/sera_session_voices"
	imitationTargetSR    = 24000
	imitationMinActiveS  = 0.8
	imitationMinRMS      = 0.010
	imitationMinWords    = 3
	maxTmpSessionFiles   = 6
)

var voiceSlugRe = regexp.MustCompile(`[^a-z0-9]+`)

type voiceImitateRequest struct {
	Name        string `json:"name"`
	PCM16Base64 string `json:"pcm16Base64"`
	SampleRate  int    `json:"sampleRate"`
}

type voiceImitateResponse struct {
	OK          bool    `json:"ok"`
	Reason      string  `json:"reason,omitempty"`
	VoiceID     string  `json:"voiceId,omitempty"`
	Name        string  `json:"name,omitempty"`
	Transcript  string  `json:"transcript,omitempty"`
	DurationSec float64 `json:"durationSec,omitempty"`
	WarmMs      float64 `json:"warmMs,omitempty"`
}

func (h *Handler) handleVoiceImitate(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")

	if h.sttURL == "" || h.ttsURL == "" {
		http.Error(w, `{"ok":false,"reason":"workers_unavailable"}`, http.StatusServiceUnavailable)
		return
	}

	var req voiceImitateRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&req); err != nil {
		http.Error(w, `{"ok":false,"reason":"invalid_json"}`, http.StatusBadRequest)
		return
	}

	name := sanitizeVoiceLabel(req.Name)
	if name == "" {
		name = "Invitado"
	}
	sr := req.SampleRate
	if sr <= 0 {
		sr = 16000
	}
	if sr < 8000 || sr > 48000 {
		http.Error(w, `{"ok":false,"reason":"invalid_sample_rate"}`, http.StatusBadRequest)
		return
	}

	pcmBytes, err := base64.StdEncoding.DecodeString(strings.TrimSpace(req.PCM16Base64))
	if err != nil || len(pcmBytes) < 2 {
		http.Error(w, `{"ok":false,"reason":"invalid_pcm16"}`, http.StatusBadRequest)
		return
	}

	// 1. Convert little-endian PCM16 to float32 [-1, 1]
	nSamples := len(pcmBytes) / 2
	samples := make([]float32, nSamples)
	for i := 0; i < nSamples; i++ {
		v := int16(binary.LittleEndian.Uint16(pcmBytes[i*2 : i*2+2]))
		samples[i] = float32(v) / 32768.0
	}

	totalSec := float64(len(samples)) / float64(sr)
	if totalSec < 1.0 || totalSec > 15.0 {
		_ = json.NewEncoder(w).Encode(voiceImitateResponse{OK: false, Reason: "too_short", Name: name})
		return
	}

	// 2. Trim leading/trailing silence (20ms frames, keep 160ms natural breath padding)
	trimmed, activeRMS, okAudio := trimAndNormalizeVoice(samples, sr)
	if !okAudio {
		log.Printf("[voice-imitate] name=%q rejected: too_quiet (rms=%.4f)", name, activeRMS)
		_ = json.NewEncoder(w).Encode(voiceImitateResponse{OK: false, Reason: "too_quiet", Name: name})
		return
	}

	// 3. Resample cleanly to 24 kHz mono PCM16 WAV (native Qwen3-TTS rate)
	resampled := resampleLinear(trimmed, sr, imitationTargetSR)
	durSec := float64(len(resampled)) / float64(imitationTargetSR)
	wavBytes := encodeMonoPCM16WAV(resampled, imitationTargetSR)

	// 4. Write ephemeral WAV into /tmp/sera_session_voices/ (never persisted to manifest.json)
	if err := os.MkdirAll(sessionVoicesTmpDir, 0o755); err != nil {
		log.Printf("[voice-imitate] mkdir error: %v", err)
		http.Error(w, `{"ok":false,"reason":"tmp_dir_error"}`, http.StatusInternalServerError)
		return
	}
	slug := slugifyVoiceID(name)
	voiceID := fmt.Sprintf("imitate_%s_%d", slug, time.Now().Unix()%100000)
	wavPath := filepath.Join(sessionVoicesTmpDir, voiceID+".wav")
	if err := os.WriteFile(wavPath, wavBytes, 0o600); err != nil {
		log.Printf("[voice-imitate] write wav error: %v", err)
		http.Error(w, `{"ok":false,"reason":"write_error"}`, http.StatusInternalServerError)
		return
	}
	pruneOldTmpSessionVoices(sessionVoicesTmpDir, maxTmpSessionFiles)

	// 5. Transcribe via local STT worker (:8004/api/v1/stt/transcribe-wav)
	transcript, err := h.transcribeImitationWAV(r.Context(), wavPath)
	if err != nil {
		_ = os.Remove(wavPath)
		log.Printf("[voice-imitate] stt error: %v", err)
		_ = json.NewEncoder(w).Encode(voiceImitateResponse{OK: false, Reason: "stt_error", Name: name})
		return
	}
	if countRealWords(transcript) < imitationMinWords {
		_ = os.Remove(wavPath)
		log.Printf("[voice-imitate] name=%q rejected: too_short_transcript (%q)", name, transcript)
		_ = json.NewEncoder(w).Encode(voiceImitateResponse{
			OK:         false,
			Reason:     "too_quiet",
			Name:       name,
			Transcript: transcript,
		})
		return
	}

	// 6. Hot-register voice in Qwen3-TTS (:8002/voices/register) — warms prompt cache (~200ms, 0 extra VRAM)
	warmMs, err := h.registerSessionVoiceTTS(r.Context(), voiceID, wavBytes, transcript)
	if err != nil {
		_ = os.Remove(wavPath)
		log.Printf("[voice-imitate] tts register error: %v", err)
		_ = json.NewEncoder(w).Encode(voiceImitateResponse{OK: false, Reason: "tts_register_error", Name: name})
		return
	}

	log.Printf(
		"[voice-imitate] READY name=%q voiceId=%s dur=%.2fs rms=%.3f warmMs=%.0f transcript=%q",
		name, voiceID, durSec, activeRMS, warmMs, transcript,
	)

	_ = json.NewEncoder(w).Encode(voiceImitateResponse{
		OK:          true,
		VoiceID:     voiceID,
		Name:        name,
		Transcript:  transcript,
		DurationSec: math.Round(durSec*100) / 100,
		WarmMs:      warmMs,
	})
}

func (h *Handler) transcribeImitationWAV(ctx context.Context, wavPath string) (string, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()

	body, _ := json.Marshal(map[string]any{
		"audioPath": wavPath,
		"language":  "es",
	})
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, h.sttURL+"/api/v1/stt/transcribe-wav", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		errText, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return "", fmt.Errorf("stt status %d: %s", resp.StatusCode, strings.TrimSpace(string(errText)))
	}

	var parsed struct {
		Text string `json:"text"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return "", err
	}
	return strings.TrimSpace(parsed.Text), nil
}

func (h *Handler) registerSessionVoiceTTS(ctx context.Context, voiceID string, wavBytes []byte, transcript string) (float64, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	body, _ := json.Marshal(map[string]any{
		"id":         voiceID,
		"wavBase64":  base64.StdEncoding.EncodeToString(wavBytes),
		"transcript": transcript,
	})
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, h.ttsURL+"/voices/register", bytes.NewReader(body))
	if err != nil {
		return 0, err
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		errText, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return 0, fmt.Errorf("tts register status %d: %s", resp.StatusCode, strings.TrimSpace(string(errText)))
	}

	var parsed struct {
		OK     bool    `json:"ok"`
		WarmMs float64 `json:"warmMs"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return 0, err
	}
	return parsed.WarmMs, nil
}

func trimAndNormalizeVoice(samples []float32, sr int) ([]float32, float64, bool) {
	frameLen := sr / 50 // 20 ms
	if frameLen < 1 || len(samples) < frameLen*10 {
		return nil, 0, false
	}

	// Remove DC offset first
	var sum float64
	for _, s := range samples {
		sum += float64(s)
	}
	mean := float32(sum / float64(len(samples)))
	centered := make([]float32, len(samples))
	for i, s := range samples {
		centered[i] = s - mean
	}

	nFrames := len(centered) / frameLen
	frameRMS := make([]float64, nFrames)
	maxRMS := 0.0
	for f := 0; f < nFrames; f++ {
		var e float64
		base := f * frameLen
		for j := 0; j < frameLen; j++ {
			v := float64(centered[base+j])
			e += v * v
		}
		r := math.Sqrt(e / float64(frameLen))
		frameRMS[f] = r
		if r > maxRMS {
			maxRMS = r
		}
	}

	if maxRMS < imitationMinRMS {
		return nil, maxRMS, false
	}

	// Adaptive threshold: max(0.011, 12% of peak frame RMS)
	thresh := math.Max(0.011, maxRMS*0.12)
	firstActive, lastActive := -1, -1
	var activeSum float64
	activeCount := 0
	for f, r := range frameRMS {
		if r >= thresh {
			if firstActive < 0 {
				firstActive = f
			}
			lastActive = f
			activeSum += r
			activeCount++
		}
	}

	if firstActive < 0 || lastActive < firstActive {
		return nil, maxRMS, false
	}
	avgActiveRMS := activeSum / float64(max(1, activeCount))
	activeDur := float64((lastActive-firstActive+1)*frameLen) / float64(sr)
	if activeDur < imitationMinActiveS || avgActiveRMS < imitationMinRMS {
		return nil, avgActiveRMS, false
	}

	// Keep 160ms padding on both ends so breaths & final consonants never clip
	padFrames := 8 // 160ms
	startFrame := max(0, firstActive-padFrames)
	endFrame := min(nFrames-1, lastActive+padFrames)
	startSample := startFrame * frameLen
	endSample := min(len(centered), (endFrame+1)*frameLen)
	seg := centered[startSample:endSample]

	// Gentle peak normalization to -1.5 dBFS (0.84), capped at 8x gain to protect noise floor
	var peak float64
	for _, s := range seg {
		a := math.Abs(float64(s))
		if a > peak {
			peak = a
		}
	}
	gain := 1.0
	if peak > 1e-4 {
		gain = math.Min(8.0, 0.84/peak)
	}

	out := make([]float32, len(seg))
	for i, s := range seg {
		v := float64(s) * gain
		// Soft safety clip near ±0.98
		if v > 0.92 || v < -0.92 {
			v = 0.95 * math.Tanh(v/0.95)
		}
		out[i] = float32(v)
	}
	return out, avgActiveRMS, true
}

func resampleLinear(in []float32, srcSR, dstSR int) []float32 {
	if srcSR == dstSR || len(in) < 2 {
		return in
	}
	outLen := int(math.Round(float64(len(in)) * float64(dstSR) / float64(srcSR)))
	if outLen < 1 {
		return in
	}
	out := make([]float32, outLen)
	ratio := float64(srcSR) / float64(dstSR)
	lastIdx := len(in) - 1
	for i := 0; i < outLen; i++ {
		srcPos := float64(i) * ratio
		idx := int(srcPos)
		if idx >= lastIdx {
			out[i] = in[lastIdx]
			continue
		}
		frac := float32(srcPos - float64(idx))
		out[i] = in[idx]*(1-frac) + in[idx+1]*frac
	}
	return out
}

func encodeMonoPCM16WAV(samples []float32, sampleRate int) []byte {
	dataSize := len(samples) * 2
	buf := bytes.NewBuffer(make([]byte, 0, 44+dataSize))

	// RIFF header
	buf.WriteString("RIFF")
	_ = binary.Write(buf, binary.LittleEndian, uint32(36+dataSize))
	buf.WriteString("WAVE")

	// fmt chunk
	buf.WriteString("fmt ")
	_ = binary.Write(buf, binary.LittleEndian, uint32(16))           // PCM chunk size
	_ = binary.Write(buf, binary.LittleEndian, uint16(1))            // PCM format
	_ = binary.Write(buf, binary.LittleEndian, uint16(1))            // mono
	_ = binary.Write(buf, binary.LittleEndian, uint32(sampleRate))   // sample rate
	_ = binary.Write(buf, binary.LittleEndian, uint32(sampleRate*2)) // byte rate
	_ = binary.Write(buf, binary.LittleEndian, uint16(2))            // block align
	_ = binary.Write(buf, binary.LittleEndian, uint16(16))           // bits per sample

	// data chunk
	buf.WriteString("data")
	_ = binary.Write(buf, binary.LittleEndian, uint32(dataSize))
	for _, s := range samples {
		clamped := math.Max(-1.0, math.Min(1.0, float64(s)))
		_ = binary.Write(buf, binary.LittleEndian, int16(math.Round(clamped*32767.0)))
	}
	return buf.Bytes()
}

func sanitizeVoiceLabel(raw string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(raw) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == ' ' || r == '-' {
			b.WriteRune(r)
		}
		if b.Len() >= 28 {
			break
		}
	}
	return strings.TrimSpace(b.String())
}

func slugifyVoiceID(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	replacer := strings.NewReplacer("á", "a", "é", "e", "í", "i", "ó", "o", "ú", "u", "ü", "u", "ñ", "n")
	s = voiceSlugRe.ReplaceAllString(replacer.Replace(s), "_")
	s = strings.Trim(s, "_")
	if s == "" {
		return "guest"
	}
	if len(s) > 18 {
		s = s[:18]
	}
	return s
}

func countRealWords(transcript string) int {
	count := 0
	for _, tok := range strings.Fields(transcript) {
		letters := 0
		for _, r := range tok {
			if unicode.IsLetter(r) || unicode.IsDigit(r) {
				letters++
			}
		}
		if letters >= 2 {
			count++
		}
	}
	return count
}

func pruneOldTmpSessionVoices(dir string, keep int) {
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) <= keep {
		return
	}
	type fileAge struct {
		path string
		mod  time.Time
	}
	var wavs []fileAge
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".wav") {
			continue
		}
		if info, err := e.Info(); err == nil {
			wavs = append(wavs, fileAge{
				path: filepath.Join(dir, e.Name()),
				mod:  info.ModTime(),
			})
		}
	}
	if len(wavs) <= keep {
		return
	}
	sort.Slice(wavs, func(i, j int) bool { return wavs[i].mod.Before(wavs[j].mod) })
	for i := 0; i < len(wavs)-keep; i++ {
		_ = os.Remove(wavs[i].path)
	}
}
