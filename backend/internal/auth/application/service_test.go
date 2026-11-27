package application

import (
	"context"
	"errors"
	"testing"
	"time"

	"agi-sera/backend/internal/auth/domain"
	"agi-sera/backend/internal/auth/infrastructure/token"
)

type fakeMailer struct {
	sentTo   string
	sentCode string
	sendErr  error
}

func (f *fakeMailer) SendOTPCode(_ context.Context, toEmail, code string, _ int) error {
	if f.sendErr != nil {
		return f.sendErr
	}
	f.sentTo = toEmail
	f.sentCode = code
	return nil
}

func TestAuthServiceOTPFlowAndSecurityInvariants(t *testing.T) {
	signer, err := token.NewHMACSigner("test-secret-key-at-least-32-bytes-long", "")
	if err != nil {
		t.Fatalf("signer error: %v", err)
	}
	mailer := &fakeMailer{}
	svc := NewAuthService([]string{"Luis@Example.com"}, mailer, signer)

	now := time.Date(2026, 11, 26, 22, 0, 0, 0, time.UTC)
	svc.nowFn = func() time.Time { return now }

	// 1. Unauthorized email must be rejected without sending email
	if _, err := svc.RequestCode(context.Background(), "intruder@evil.com"); !errors.Is(err, domain.ErrUnauthorizedEmail) {
		t.Fatalf("expected ErrUnauthorizedEmail, got %v", err)
	}
	if mailer.sentCode != "" {
		t.Fatalf("mailer should not send code for unauthorized email")
	}

	// 2. Authorized email (case-insensitive) sends a 6-digit code
	if _, err := svc.RequestCode(context.Background(), "  luis@example.com "); err != nil {
		t.Fatalf("unexpected RequestCode error: %v", err)
	}
	if mailer.sentTo != "luis@example.com" || len(mailer.sentCode) != 6 {
		t.Fatalf("unexpected sent payload: to=%q code=%q", mailer.sentTo, mailer.sentCode)
	}

	// 3. Resend within cooldown must fail with ErrResendTooSoon
	if rem, err := svc.RequestCode(context.Background(), "luis@example.com"); !errors.Is(err, domain.ErrResendTooSoon) || rem <= 0 {
		t.Fatalf("expected cooldown rejection, got rem=%d err=%v", rem, err)
	}

	// 4. Wrong code increments attempts and rejects
	if _, _, err := svc.VerifyCode("luis@example.com", "000000"); !errors.Is(err, domain.ErrInvalidOrExpired) {
		t.Fatalf("expected ErrInvalidOrExpired on wrong code, got %v", err)
	}

	// 5. Correct code succeeds even when pasted with spaces/dashes, issues valid signed token, and consumes challenge (single-use)
	spaced := mailer.sentCode[:3] + " " + mailer.sentCode[3:]
	tok, sess, err := svc.VerifyCode("luis@example.com", " "+spaced+" ")
	if err != nil {
		t.Fatalf("expected valid OTP verification with spaces, got %v", err)
	}
	if sess.Email != "luis@example.com" || tok == "" {
		t.Fatalf("unexpected session: %+v tok=%q", sess, tok)
	}
	if validated, ok := svc.ValidateSession(tok); !ok || validated.Email != "luis@example.com" {
		t.Fatalf("expected valid session token, got ok=%v sess=%+v", ok, validated)
	}

	// 6. Replaying the same OTP must fail
	if _, _, err := svc.VerifyCode("luis@example.com", mailer.sentCode); !errors.Is(err, domain.ErrInvalidOrExpired) {
		t.Fatalf("expected replay to fail, got %v", err)
	}

	// 7. Tampered token must fail validation
	if _, ok := svc.ValidateSession(tok + "x"); ok {
		t.Fatalf("expected tampered token to be rejected")
	}

	// 8. Expired session must fail validation
	now = now.Add(domain.SessionTTL + time.Minute)
	if _, ok := svc.ValidateSession(tok); ok {
		t.Fatalf("expected expired token to be rejected")
	}
}
