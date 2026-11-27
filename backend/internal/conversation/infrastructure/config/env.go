package config

import (
	"bufio"
	"errors"
	"os"
	"strconv"
	"strings"
)

type Config struct {
	Port             string
	CORSOrigin       string
	OpenRouterAPIKey string
	OpenRouterModel  string
	TTSURL           string
	TTSVoice         string
	TTSLang          string
	TTSSpeed         float64
	VisionURL        string
	STTURL           string
	TypeSafeAPIKey   string
}

func Load(envPath string) (Config, error) {
	if err := loadDotEnv(envPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return Config{}, err
	}

	apiKey := strings.TrimSpace(os.Getenv("OPENROUTER_API_KEY"))
	if apiKey == "" || apiKey == "your_openrouter_api_key_here" {
		return Config{}, errors.New("OPENROUTER_API_KEY is required in backend/.env or environment")
	}

	speed := 1.0
	if rawSpeed := firstNonEmpty(os.Getenv("TTS_SPEED"), os.Getenv("KOKORO_SPEED")); rawSpeed != "" {
		if parsed, err := strconv.ParseFloat(rawSpeed, 64); err == nil && parsed >= 0.5 && parsed <= 2.0 {
			speed = parsed
		}
	}

	ttsURL := firstNonEmpty(os.Getenv("TTS_URL"), os.Getenv("KOKORO_URL"), "http://127.0.0.1:8002")
	ttsVoice := firstNonEmpty(os.Getenv("TTS_VOICE"), os.Getenv("KOKORO_VOICE"), "hutao_jp_warm")
	ttsLang := firstNonEmpty(os.Getenv("TTS_LANG"), os.Getenv("KOKORO_LANG"), "es")
	visionURL := firstNonEmpty(os.Getenv("VISION_URL"), "http://127.0.0.1:8003")
	sttURL := firstNonEmpty(os.Getenv("STT_URL"), "http://127.0.0.1:8004")
	typeSafeKey := strings.TrimSpace(os.Getenv("TYPESAFE_API_KEY"))

	return Config{
		Port:             envOrDefault("PORT", "8787"),
		CORSOrigin:       envOrDefault("CORS_ORIGIN", "http://localhost:5173"),
		OpenRouterAPIKey: apiKey,
		OpenRouterModel:  envOrDefault("OPENROUTER_MODEL", "openai/gpt-6-luna"),
		TTSURL:           strings.TrimRight(ttsURL, "/"),
		TTSVoice:         ttsVoice,
		TTSLang:          ttsLang,
		TTSSpeed:         speed,
		VisionURL:        strings.TrimRight(visionURL, "/"),
		STTURL:           strings.TrimRight(sttURL, "/"),
		TypeSafeAPIKey:   typeSafeKey,
	}, nil
}

func firstNonEmpty(values ...string) string {
	for _, val := range values {
		if trimmed := strings.TrimSpace(val); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func envOrDefault(key, fallback string) string {
	if val := strings.TrimSpace(os.Getenv(key)); val != "" {
		return val
	}
	return fallback
}

func loadDotEnv(path string) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()

	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		key := strings.TrimSpace(k)
		val := strings.Trim(strings.TrimSpace(v), `"'`)
		if key != "" && os.Getenv(key) == "" {
			_ = os.Setenv(key, val)
		}
	}
	return scanner.Err()
}
