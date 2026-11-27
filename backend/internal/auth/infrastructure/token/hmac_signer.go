package token

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"agi-sera/backend/internal/auth/domain"
)

// HMACSigner signs and verifies compact stateless session tokens using HMAC-SHA256.
type HMACSigner struct {
	secret []byte
}

// NewHMACSigner uses explicitSecret when provided, otherwise loads or generates a persistent
// 32-byte key in fallbackKeyPath (0600) so user sessions survive backend restarts cleanly.
func NewHMACSigner(explicitSecret, fallbackKeyPath string) (*HMACSigner, error) {
	trimmed := strings.TrimSpace(explicitSecret)
	if trimmed != "" {
		return &HMACSigner{secret: []byte(trimmed)}, nil
	}

	if fallbackKeyPath != "" {
		if raw, err := os.ReadFile(fallbackKeyPath); err == nil {
			key := strings.TrimSpace(string(raw))
			if len(key) >= 32 {
				return &HMACSigner{secret: []byte(key)}, nil
			}
		}
	}

	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return nil, err
	}
	hexKey := hex.EncodeToString(buf)
	if fallbackKeyPath != "" {
		_ = os.MkdirAll(filepath.Dir(fallbackKeyPath), 0o700)
		_ = os.WriteFile(fallbackKeyPath, []byte(hexKey+"\n"), 0o600)
	}
	return &HMACSigner{secret: []byte(hexKey)}, nil
}

func (s *HMACSigner) Sign(session domain.Session) (string, error) {
	payload, err := json.Marshal(session)
	if err != nil {
		return "", err
	}
	encodedPayload := base64.RawURLEncoding.EncodeToString(payload)
	sig := s.computeMAC(encodedPayload)
	return encodedPayload + "." + sig, nil
}

func (s *HMACSigner) Verify(token string) (domain.Session, error) {
	parts := strings.Split(strings.TrimSpace(token), ".")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return domain.Session{}, errors.New("malformed token")
	}
	expectedSig := s.computeMAC(parts[0])
	if !hmac.Equal([]byte(parts[1]), []byte(expectedSig)) {
		return domain.Session{}, errors.New("invalid token signature")
	}
	rawPayload, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return domain.Session{}, err
	}
	var session domain.Session
	if err := json.Unmarshal(rawPayload, &session); err != nil {
		return domain.Session{}, err
	}
	return session, nil
}

func (s *HMACSigner) computeMAC(data string) string {
	mac := hmac.New(sha256.New, s.secret)
	mac.Write([]byte(data))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}
