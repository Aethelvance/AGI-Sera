package application

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"agi-sera/backend/internal/auth/domain"
)

// AuthService orchestrates authorized-email 6-digit OTP challenges and signed session cookies.
type AuthService struct {
	allowedEmails map[string]struct{}
	mailer        domain.EmailSenderPort
	tokens        domain.SessionTokenPort
	nowFn         func() time.Time

	mu         sync.Mutex
	challenges map[string]*domain.OTPChallenge
}

func NewAuthService(
	allowedEmails []string,
	mailer domain.EmailSenderPort,
	tokens domain.SessionTokenPort,
) *AuthService {
	allowed := make(map[string]struct{}, len(allowedEmails))
	for _, raw := range allowedEmails {
		if norm, err := domain.NormalizeEmail(raw); err == nil {
			allowed[norm] = struct{}{}
		}
	}
	return &AuthService{
		allowedEmails: allowed,
		mailer:        mailer,
		tokens:        tokens,
		nowFn:         time.Now,
		challenges:    make(map[string]*domain.OTPChallenge),
	}
}

// Enabled reports whether email OTP authentication is active (requires at least one authorized email).
func (s *AuthService) Enabled() bool {
	return s != nil && len(s.allowedEmails) > 0 && s.tokens != nil
}

// AllowedCount returns the number of configured authorized email addresses.
func (s *AuthService) AllowedCount() int {
	if s == nil {
		return 0
	}
	return len(s.allowedEmails)
}

func (s *AuthService) isAllowed(normalizedEmail string) bool {
	_, ok := s.allowedEmails[normalizedEmail]
	return ok
}

func (s *AuthService) pruneExpiredLocked(now time.Time) {
	for k, ch := range s.challenges {
		if now.After(ch.ExpiresAt) {
			delete(s.challenges, k)
		}
	}
}

// RequestCode validates that the email is authorized, generates a fresh 6-digit OTP,
// and dispatches it over the configured SMTP outbound port.
func (s *AuthService) RequestCode(ctx context.Context, rawEmail string) (int, error) {
	if !s.Enabled() {
		return 0, errors.New("la autenticación por correo no está activada")
	}
	if s.mailer == nil {
		return 0, errors.New("el servidor de correo SMTP no está configurado")
	}

	email, err := domain.NormalizeEmail(rawEmail)
	if err != nil {
		return 0, err
	}
	if !s.isAllowed(email) {
		return 0, domain.ErrUnauthorizedEmail
	}

	now := s.nowFn()
	s.mu.Lock()
	s.pruneExpiredLocked(now)
	if existing, ok := s.challenges[email]; ok {
		elapsed := now.Sub(existing.LastSentAt)
		if elapsed < domain.OTPResendCooldown {
			remaining := int((domain.OTPResendCooldown - elapsed).Seconds()) + 1
			s.mu.Unlock()
			return remaining, domain.ErrResendTooSoon
		}
	}

	code, err := domain.GenerateSixDigitOTP()
	if err != nil {
		s.mu.Unlock()
		return 0, fmt.Errorf("failed generating otp: %w", err)
	}

	challenge := &domain.OTPChallenge{
		Email:      email,
		CodeHash:   domain.HashOTP(email, code),
		CreatedAt:  now,
		ExpiresAt:  now.Add(domain.OTPTTL),
		Attempts:   0,
		LastSentAt: now,
	}
	s.challenges[email] = challenge
	s.mu.Unlock()

	ttlMin := int(domain.OTPTTL / time.Minute)
	if sendErr := s.mailer.SendOTPCode(ctx, email, code, ttlMin); sendErr != nil {
		// Roll back challenge on SMTP failure so the user can retry immediately
		s.mu.Lock()
		if cur, ok := s.challenges[email]; ok && cur == challenge {
			delete(s.challenges, email)
		}
		s.mu.Unlock()
		return 0, fmt.Errorf("no se pudo enviar el correo de verificación: %w", sendErr)
	}

	return int(domain.OTPResendCooldown / time.Second), nil
}

// VerifyCode validates a 6-digit OTP and returns a signed session token + session metadata.
func (s *AuthService) VerifyCode(rawEmail, rawCode string) (string, domain.Session, error) {
	if !s.Enabled() {
		return "", domain.Session{}, errors.New("la autenticación no está activada")
	}
	email, err := domain.NormalizeEmail(rawEmail)
	if err != nil {
		return "", domain.Session{}, err
	}
	if !s.isAllowed(email) {
		return "", domain.Session{}, domain.ErrUnauthorizedEmail
	}

	// Strip whitespace and dashes so pasted codes like "123 456" or "123-456" verify seamlessly.
	var cleanBuf strings.Builder
	cleanBuf.Grow(domain.OTPLength)
	for _, r := range rawCode {
		if r == ' ' || r == '\t' || r == '\n' || r == '\r' || r == '-' || r == '\u00a0' {
			continue
		}
		cleanBuf.WriteRune(r)
	}
	cleanCode := cleanBuf.String()
	if len(cleanCode) != domain.OTPLength {
		return "", domain.Session{}, domain.ErrInvalidOrExpired
	}
	for _, r := range cleanCode {
		if r < '0' || r > '9' {
			return "", domain.Session{}, domain.ErrInvalidOrExpired
		}
	}

	now := s.nowFn()
	s.mu.Lock()
	s.pruneExpiredLocked(now)
	ch, ok := s.challenges[email]
	if !ok || now.After(ch.ExpiresAt) {
		delete(s.challenges, email)
		s.mu.Unlock()
		return "", domain.Session{}, domain.ErrInvalidOrExpired
	}
	if ch.Attempts >= domain.OTPMaxAttempts {
		delete(s.challenges, email)
		s.mu.Unlock()
		return "", domain.Session{}, domain.ErrTooManyAttempts
	}

	candidateHash := domain.HashOTP(email, cleanCode)
	if !domain.ConstantTimeHashEqual(ch.CodeHash, candidateHash) {
		ch.Attempts++
		remainingErr := domain.ErrInvalidOrExpired
		if ch.Attempts >= domain.OTPMaxAttempts {
			delete(s.challenges, email)
			remainingErr = domain.ErrTooManyAttempts
		}
		s.mu.Unlock()
		return "", domain.Session{}, remainingErr
	}

	// Single-use: consume challenge immediately on valid match
	delete(s.challenges, email)
	s.mu.Unlock()

	session := domain.Session{
		Email:     email,
		IssuedAt:  now.UTC(),
		ExpiresAt: now.UTC().Add(domain.SessionTTL),
	}
	token, signErr := s.tokens.Sign(session)
	if signErr != nil {
		return "", domain.Session{}, fmt.Errorf("failed signing session: %w", signErr)
	}
	return token, session, nil
}

// ValidateSession verifies a signed session token and ensures the email is still authorized.
func (s *AuthService) ValidateSession(token string) (domain.Session, bool) {
	if !s.Enabled() || strings.TrimSpace(token) == "" {
		return domain.Session{}, false
	}
	session, err := s.tokens.Verify(token)
	if err != nil {
		return domain.Session{}, false
	}
	if s.nowFn().After(session.ExpiresAt) {
		return domain.Session{}, false
	}
	email, err := domain.NormalizeEmail(session.Email)
	if err != nil || !s.isAllowed(email) {
		return domain.Session{}, false
	}
	session.Email = email
	return session, true
}
