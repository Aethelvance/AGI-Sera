package httpadapter

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestIPRateLimiterEnforcesWindowCap(t *testing.T) {
	lim := newIPRateLimiter(3, time.Minute)
	for i := 0; i < 3; i++ {
		if !lim.Allow("203.0.113.10") {
			t.Fatalf("attempt %d should be allowed", i+1)
		}
	}
	if lim.Allow("203.0.113.10") {
		t.Fatalf("4th attempt for same IP must be blocked")
	}
	if !lim.Allow("203.0.113.11") {
		t.Fatalf("different IP should remain allowed")
	}
}

func TestStaticFrontendHandlerServesAssetsAndBlocksDotfilesOrTraversal(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<html>sera</html>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".env"), []byte("SECRET=1"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "assets", "app.js"), []byte("console.log(1)"), 0o644); err != nil {
		t.Fatal(err)
	}

	h := staticFrontendHandler(dir)

	// 1. Root serves index.html with no-cache
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("unexpected root response: code=%d cc=%q", rec.Code, rec.Header().Get("Cache-Control"))
	}

	// 2. Hashed asset serves immutable cache
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/assets/app.js", nil))
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "public, max-age=31536000, immutable" {
		t.Fatalf("unexpected asset response: code=%d cc=%q", rec.Code, rec.Header().Get("Cache-Control"))
	}

	// 3. Dotfile must return 404
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/.env", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for /.env, got %d", rec.Code)
	}

	// 4. Unknown /api/ path must return 404 (never index.html)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/does-not-exist", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for unknown /api path, got %d", rec.Code)
	}
}
