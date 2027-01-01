package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestForwardMCPMessageAddsBearerAndReturnsBody(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/mcp" || r.Header.Get("Authorization") != "Bearer tok-1" {
			http.Error(w, "bad auth", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"ok":true}}`))
	}))
	defer srv.Close()

	body, err := forwardMCPMessage(srv.Client(), discoveryInfo{URL: srv.URL + "/mcp", Token: "tok-1"}, []byte(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
	if err != nil {
		t.Fatalf("forward failed: %v", err)
	}
	if !strings.Contains(string(body), `"ok":true`) {
		t.Fatalf("unexpected body: %s", body)
	}
}

func TestJSONRPCErrorForNotificationsAndRequests(t *testing.T) {
	if out := jsonRPCErrorFor([]byte(`{"jsonrpc":"2.0","method":"notifications/initialized"}`), os.ErrClosed); out != nil {
		t.Fatalf("notifications must not get a response, got %s", out)
	}
	out := jsonRPCErrorFor([]byte(`{"jsonrpc":"2.0","id":7,"method":"ping"}`), os.ErrClosed)
	var parsed map[string]any
	if err := json.Unmarshal(out, &parsed); err != nil || parsed["id"].(float64) != 7 {
		t.Fatalf("unexpected error response: %s", out)
	}
}

func TestRemoveDiscoveryIfOwned(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "desktop.json")
	_ = os.WriteFile(path, []byte(`{"pid":42}`), 0o600)
	removeDiscoveryIfOwned(path, 99)
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("discovery file removed by wrong pid")
	}
	removeDiscoveryIfOwned(path, 42)
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("discovery file not removed by owner pid")
	}
}
