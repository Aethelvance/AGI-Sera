package httpadapter

import (
	"net"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const maxTrackedRateLimitIPs = 4096

type ipRateLimiter struct {
	mu      sync.Mutex
	limit   int
	window  time.Duration
	entries map[string][]time.Time
}

func newIPRateLimiter(limit int, window time.Duration) *ipRateLimiter {
	return &ipRateLimiter{
		limit:   limit,
		window:  window,
		entries: make(map[string][]time.Time),
	}
}

func (l *ipRateLimiter) Allow(ip string) bool {
	if l == nil || l.limit <= 0 {
		return true
	}
	now := time.Now()
	cutoff := now.Add(-l.window)

	l.mu.Lock()
	defer l.mu.Unlock()

	if len(l.entries) > maxTrackedRateLimitIPs {
		for k, times := range l.entries {
			if len(times) == 0 || times[len(times)-1].Before(cutoff) {
				delete(l.entries, k)
			}
		}
		// Hard cap even under distributed bot flood to guarantee bounded RAM
		if len(l.entries) > maxTrackedRateLimitIPs {
			l.entries = make(map[string][]time.Time)
		}
	}

	prev := l.entries[ip]
	kept := prev[:0]
	for _, ts := range prev {
		if ts.After(cutoff) {
			kept = append(kept, ts)
		}
	}
	if len(kept) >= l.limit {
		l.entries[ip] = kept
		return false
	}
	kept = append(kept, now)
	l.entries[ip] = kept
	return true
}

func extractClientIP(r *http.Request) string {
	if cfIP := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); cfIP != "" {
		return cfIP
	}
	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		first, _, _ := strings.Cut(xff, ",")
		if clean := strings.TrimSpace(first); clean != "" {
			return clean
		}
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil && host != "" {
		return host
	}
	return strings.TrimSpace(r.RemoteAddr)
}

func isDirectLoopbackRequest(r *http.Request) bool {
	if strings.TrimSpace(r.Header.Get("CF-Connecting-IP")) != "" ||
		strings.TrimSpace(r.Header.Get("X-Forwarded-For")) != "" {
		return false
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err != nil {
		host = strings.TrimSpace(r.RemoteAddr)
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func (h *Handler) withSecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hdr := w.Header()
		hdr.Set("X-Content-Type-Options", "nosniff")
		hdr.Set("X-Frame-Options", "DENY")
		hdr.Set("Referrer-Policy", "no-referrer")
		hdr.Set("Permissions-Policy", "camera=(self), microphone=(self), geolocation=(), payment=(), usb=()")
		if isHTTPSRequest(r) {
			hdr.Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		}
		next.ServeHTTP(w, r)
	})
}

func staticFrontendHandler(distDir string) http.Handler {
	absRoot, err := filepath.Abs(distDir)
	if err != nil {
		return http.NotFoundHandler()
	}
	absRoot = filepath.Clean(absRoot)
	indexPath := filepath.Join(absRoot, "index.html")
	rootPrefix := absRoot + string(filepath.Separator)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/") {
			http.NotFound(w, r)
			return
		}

		cleanURL := path.Clean("/" + r.URL.Path)
		// Block hidden dotfiles/directories (/.env, /.git, etc.)
		for _, seg := range strings.Split(cleanURL, "/") {
			if strings.HasPrefix(seg, ".") {
				http.NotFound(w, r)
				return
			}
		}

		rel := strings.TrimPrefix(cleanURL, "/")
		if rel == "" {
			w.Header().Set("Cache-Control", "no-cache")
			http.ServeFile(w, r, indexPath)
			return
		}

		candidate := filepath.Join(absRoot, filepath.FromSlash(rel))
		if candidate != absRoot && !strings.HasPrefix(candidate, rootPrefix) {
			http.NotFound(w, r)
			return
		}

		info, statErr := os.Stat(candidate)
		if statErr == nil && !info.IsDir() {
			if strings.HasPrefix(cleanURL, "/assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			} else if strings.HasPrefix(cleanURL, "/images/") {
				w.Header().Set("Cache-Control", "public, max-age=604800")
			} else {
				w.Header().Set("Cache-Control", "no-cache")
			}
			http.ServeFile(w, r, candidate)
			return
		}

		// Missing asset/file extensions return 404; clean SPA paths serve index.html
		if strings.Contains(path.Base(cleanURL), ".") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFile(w, r, indexPath)
	})
}
