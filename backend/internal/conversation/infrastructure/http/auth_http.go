package httpadapter

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"
	"time"

	authapp "agi-sera/backend/internal/auth/application"
	authdomain "agi-sera/backend/internal/auth/domain"
)

const sessionCookieName = "sera_session"

func (h *Handler) SetAuth(auth *authapp.AuthService) {
	h.auth = auth
}

func (h *Handler) hasValidSession(token string) bool {
	if h.auth == nil || !h.auth.Enabled() || strings.TrimSpace(token) == "" {
		return false
	}
	_, ok := h.auth.ValidateSession(token)
	return ok
}

func isHTTPSRequest(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	proto := strings.ToLower(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")))
	return proto == "https"
}

func (h *Handler) withAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if h.auth == nil || !h.auth.Enabled() {
			next.ServeHTTP(w, r)
			return
		}
		if r.Method == http.MethodOptions {
			next.ServeHTTP(w, r)
			return
		}

		path := r.URL.Path
		if path == "/health" || strings.HasPrefix(path, "/api/v1/auth/") || !strings.HasPrefix(path, "/api/") {
			next.ServeHTTP(w, r)
			return
		}

		cookie, err := r.Cookie(sessionCookieName)
		if err != nil || strings.TrimSpace(cookie.Value) == "" {
			writeAuthJSONError(w, http.StatusUnauthorized, "sesión requerida")
			return
		}
		if _, ok := h.auth.ValidateSession(cookie.Value); !ok {
			writeAuthJSONError(w, http.StatusUnauthorized, "sesión inválida o expirada")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func writeAuthJSONError(w http.ResponseWriter, status int, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"ok":    false,
		"error": message,
	})
}

func (h *Handler) handleAuthSession(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")

	if h.auth == nil || !h.auth.Enabled() {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"authEnabled":   false,
			"authenticated": true,
			"email":         "",
		})
		return
	}

	cookie, err := r.Cookie(sessionCookieName)
	if err == nil && strings.TrimSpace(cookie.Value) != "" {
		if sess, ok := h.auth.ValidateSession(cookie.Value); ok {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"authEnabled":   true,
				"authenticated": true,
				"email":         sess.Email,
				"expiresAt":     sess.ExpiresAt.Format(time.RFC3339),
			})
			return
		}
	}

	_ = json.NewEncoder(w).Encode(map[string]any{
		"authEnabled":   true,
		"authenticated": false,
		"email":         "",
	})
}

func (h *Handler) handleAuthRequestCode(w http.ResponseWriter, r *http.Request) {
	if h.auth == nil || !h.auth.Enabled() {
		writeAuthJSONError(w, http.StatusServiceUnavailable, "el inicio de sesión por correo no está activado")
		return
	}
	if !h.requestCodeLimiter.Allow(extractClientIP(r)) {
		writeAuthJSONError(w, http.StatusTooManyRequests, "demasiados intentos desde tu conexión, espera unos minutos")
		return
	}

	var body struct {
		Email string `json:"email"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&body); err != nil {
		writeAuthJSONError(w, http.StatusBadRequest, "solicitud inválida")
		return
	}

	cooldownSec, err := h.auth.RequestCode(r.Context(), body.Email)
	if err != nil {
		switch {
		case errors.Is(err, authdomain.ErrInvalidEmail):
			writeAuthJSONError(w, http.StatusBadRequest, err.Error())
		case errors.Is(err, authdomain.ErrUnauthorizedEmail):
			writeAuthJSONError(w, http.StatusForbidden, err.Error())
		case errors.Is(err, authdomain.ErrResendTooSoon):
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusTooManyRequests)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok":          false,
				"error":       err.Error(),
				"cooldownSec": cooldownSec,
			})
		default:
			log.Printf("[auth] request-code smtp error for %q: %v", strings.TrimSpace(body.Email), err)
			writeAuthJSONError(w, http.StatusBadGateway, "No se pudo enviar el código al correo. Intenta de nuevo.")
		}
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"ok":          true,
		"cooldownSec": cooldownSec,
		"ttlMinutes":  int(authdomain.OTPTTL / time.Minute),
	})
}

func (h *Handler) handleAuthVerifyCode(w http.ResponseWriter, r *http.Request) {
	if h.auth == nil || !h.auth.Enabled() {
		writeAuthJSONError(w, http.StatusServiceUnavailable, "el inicio de sesión por correo no está activado")
		return
	}
	if !h.verifyCodeLimiter.Allow(extractClientIP(r)) {
		writeAuthJSONError(w, http.StatusTooManyRequests, "demasiados intentos desde tu conexión, espera unos minutos")
		return
	}

	var body struct {
		Email string `json:"email"`
		Code  string `json:"code"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&body); err != nil {
		writeAuthJSONError(w, http.StatusBadRequest, "solicitud inválida")
		return
	}

	tok, sess, err := h.auth.VerifyCode(body.Email, body.Code)
	if err != nil {
		switch {
		case errors.Is(err, authdomain.ErrInvalidEmail):
			writeAuthJSONError(w, http.StatusBadRequest, err.Error())
		case errors.Is(err, authdomain.ErrUnauthorizedEmail):
			writeAuthJSONError(w, http.StatusForbidden, err.Error())
		case errors.Is(err, authdomain.ErrTooManyAttempts):
			writeAuthJSONError(w, http.StatusTooManyRequests, err.Error())
		default:
			writeAuthJSONError(w, http.StatusUnauthorized, err.Error())
		}
		return
	}

	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    tok,
		Path:     "/",
		HttpOnly: true,
		Secure:   isHTTPSRequest(r),
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(authdomain.SessionTTL / time.Second),
	})

	log.Printf("[auth] session started for %s", sess.Email)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"ok":            true,
		"authenticated": true,
		"email":         sess.Email,
		"expiresAt":     sess.ExpiresAt.Format(time.RFC3339),
	})
}

func (h *Handler) handleAuthLogout(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		Secure:   isHTTPSRequest(r),
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
	})
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
}
