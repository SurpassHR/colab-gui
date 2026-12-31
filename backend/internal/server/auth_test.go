package server

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestTokenMiddlewareRejectsMissingAndAcceptsHeaderOrQuery(t *testing.T) {
	h := WithTokenAuth("secret123", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	// /api/health bypasses auth
	req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for health, got %d", rec.Code)
	}

	// Missing token -> 401
	req = httptest.NewRequest(http.MethodGet, "/api/settings", nil)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", rec.Code)
	}

	// Header token -> 200
	req = httptest.NewRequest(http.MethodGet, "/api/settings", nil)
	req.Header.Set("X-Colab-GUI-Token", "secret123")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 with header token, got %d", rec.Code)
	}

	// Query token -> 200
	req = httptest.NewRequest(http.MethodGet, "/api/ws/telemetry?token=secret123", nil)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 with query token, got %d", rec.Code)
	}
}
