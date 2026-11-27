package domain

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"math/big"
	"net/mail"
	"strings"
	"time"
)

var (
	ErrInvalidEmail      = errors.New("correo electrónico inválido")
	ErrUnauthorizedEmail = errors.New("este correo no está autorizado para acceder a Sera")
	ErrResendTooSoon     = errors.New("espera unos segundos antes de pedir otro código")
	ErrInvalidOrExpired  = errors.New("el código es incorrecto o ya expiró")
	ErrTooManyAttempts   = errors.New("demasiados intentos fallidos; solicita un código nuevo")
)

const (
	OTPLength         = 6
	OTPTTL            = 10 * time.Minute
	OTPResendCooldown = 30 * time.Second
	OTPMaxAttempts    = 5
	SessionTTL        = 14 * 24 * time.Hour
)

// NormalizeEmail validates and normalizes an email address into lowercase canonical form.
func NormalizeEmail(raw string) (string, error) {
	trimmed := strings.TrimSpace(strings.ToLower(raw))
	if trimmed == "" || len(trimmed) > 254 {
		return "", ErrInvalidEmail
	}
	parsed, err := mail.ParseAddress(trimmed)
	if err != nil || strings.ToLower(parsed.Address) != trimmed {
		return "", ErrInvalidEmail
	}
	parts := strings.Split(trimmed, "@")
	if len(parts) != 2 || parts[0] == "" || !strings.Contains(parts[1], ".") {
		return "", ErrInvalidEmail
	}
	return trimmed, nil
}

// GenerateSixDigitOTP returns a cryptographically random 6-digit numeric OTP (preserving leading zeros).
func GenerateSixDigitOTP() (string, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%06d", n.Int64()), nil
}

// HashOTP hashes an OTP bound to its email address so raw codes are never stored in memory.
func HashOTP(email, code string) string {
	sum := sha256.Sum256([]byte(email + ":" + strings.TrimSpace(code)))
	return hex.EncodeToString(sum[:])
}

// ConstantTimeHashEqual compares two hex SHA-256 hashes without timing leaks.
func ConstantTimeHashEqual(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

// OTPChallenge represents an active single-use 6-digit email verification challenge.
type OTPChallenge struct {
	Email      string
	CodeHash   string
	CreatedAt  time.Time
	ExpiresAt  time.Time
	Attempts   int
	LastSentAt time.Time
}

// Session represents an authenticated user session issued after successful OTP verification.
type Session struct {
	Email     string    `json:"email"`
	IssuedAt  time.Time `json:"issuedAt"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// EmailSenderPort is the outbound port for delivering 6-digit OTP verification emails.
type EmailSenderPort interface {
	SendOTPCode(ctx context.Context, toEmail string, code string, ttlMinutes int) error
}

// SessionTokenPort signs and verifies tamper-proof session tokens stored in HttpOnly cookies.
type SessionTokenPort interface {
	Sign(session Session) (string, error)
	Verify(token string) (Session, error)
}
