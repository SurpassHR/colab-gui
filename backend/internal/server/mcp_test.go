package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/xmsthc/colab-gui/backend/internal/config"
)

func newTestServer(t *testing.T) (*Server, *config.Store) {
	t.Helper()
	store, err := config.NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	fakeBin := filepath.Join(t.TempDir(), "colab")
	script := `#!/bin/sh
case "$*" in
  *" sessions"*) echo "[s1] m-s-1 | Hardware: T4 | Shape: Standard | Variant: GPU" ;;
  *" usage"*) printf "Current balance: 12.50 compute units\nUsage rate: 1.00/hr\nActive assignments: 1\n" ;;
esac
`
	if err := os.WriteFile(fakeBin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := store.SaveSettings(config.Settings{ColabBinaryPath: fakeBin}); err != nil {
		t.Fatal(err)
	}
	_ = store.SaveAccount(config.Account{ID: "acc-1", Email: "a@example.com"})
	s := New(Options{Store: store, Token: "tok"})
	return s, store
}

func doMCP(t *testing.T, s *Server, token, body string) (int, map[string]any) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	var parsed map[string]any
	if rec.Body.Len() > 0 {
		_ = json.Unmarshal(rec.Body.Bytes(), &parsed)
	}
	return rec.Code, parsed
}

func TestMCPRequiresBearerToken(t *testing.T) {
	s, _ := newTestServer(t)
	code, _ := doMCP(t, s, "", `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`)
	if code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", code)
	}
	code, _ = doMCP(t, s, "wrong", `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`)
	if code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for wrong token, got %d", code)
	}
}

func TestMCPInitializeAndToolsList(t *testing.T) {
	s, _ := newTestServer(t)
	code, resp := doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}`)
	if code != http.StatusOK || resp["error"] != nil {
		t.Fatalf("initialize failed: code=%d resp=%v", code, resp)
	}
	result := resp["result"].(map[string]any)
	if result["protocolVersion"] != "2025-06-18" {
		t.Fatalf("unexpected protocolVersion: %v", result["protocolVersion"])
	}
	serverInfo := result["serverInfo"].(map[string]any)
	if serverInfo["name"] != "colab-gui" {
		t.Fatalf("unexpected serverInfo: %v", serverInfo)
	}

	// notifications get 202 with no body
	req := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(`{"jsonrpc":"2.0","method":"notifications/initialized"}`))
	req.Header.Set("Authorization", "Bearer tok")
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusAccepted || rec.Body.Len() != 0 {
		t.Fatalf("expected 202 empty body, got %d %q", rec.Code, rec.Body.String())
	}

	code, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":2,"method":"tools/list"}`)
	if code != http.StatusOK {
		t.Fatalf("tools/list code=%d", code)
	}
	tools := resp["result"].(map[string]any)["tools"].([]any)
	if len(tools) < 25 {
		t.Fatalf("expected at least 25 tools, got %d", len(tools))
	}
	names := map[string]map[string]any{}
	for _, item := range tools {
		m := item.(map[string]any)
		names[m["name"].(string)] = m
	}
	for _, want := range []string{
		"colab_list_accounts", "colab_list_accelerators", "colab_list_sessions", "colab_create_session",
		"colab_exec_command", "colab_forward_port", "colab_read_file", "colab_write_file",
		"colab_get_telemetry", "colab_adopt_session", "colab_update_settings",
		"colab_get_drive_mount_status",
	} {
		if _, ok := names[want]; !ok {
			t.Fatalf("missing tool %s", want)
		}
	}
	del := names["colab_delete_file"]
	ann := del["annotations"].(map[string]any)
	if ann["destructiveHint"] != true {
		t.Fatalf("expected destructive annotation on delete tool: %v", ann)
	}
}

func TestMCPToolsCallAccountsUsageAndConfirmGuard(t *testing.T) {
	s, _ := newTestServer(t)
	code, resp := doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"colab_list_accounts","arguments":{}}}`)
	if code != http.StatusOK || resp["error"] != nil {
		t.Fatalf("list accounts failed: %v", resp)
	}
	result := resp["result"].(map[string]any)
	if result["isError"] != false {
		t.Fatalf("unexpected tool error: %v", result)
	}
	structured := result["structuredContent"].(map[string]any)
	if len(structured["accounts"].([]any)) != 1 {
		t.Fatalf("expected 1 account, got %v", structured)
	}

	// destructive delete without confirm must fail as tool error
	_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"colab_delete_account","arguments":{"accountId":"acc-1"}}}`)
	result = resp["result"].(map[string]any)
	if result["isError"] != true || !strings.Contains(result["content"].([]any)[0].(map[string]any)["text"].(string), "confirm=true") {
		t.Fatalf("expected confirm error, got %v", result)
	}

	// usage tool hits fake colab binary
	_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"colab_get_usage","arguments":{"accountId":"acc-1"}}}`)
	result = resp["result"].(map[string]any)
	if result["isError"] != false {
		t.Fatalf("usage tool failed: %v", result)
	}
	usage := result["structuredContent"].(map[string]any)
	if usage["paidComputeUnitsBalance"].(float64) != 12.5 {
		t.Fatalf("unexpected usage: %v", usage)
	}

	// update settings allowlist
	_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"colab_update_settings","arguments":{"autoForwardPorts":true,"sessionStartupTimeoutSec":42}}}`)
	result = resp["result"].(map[string]any)
	if result["isError"] != false {
		t.Fatalf("update settings failed: %v", result)
	}
	cfg, _ := s.store.LoadSettings()
	if !cfg.AutoForwardPorts || cfg.SessionStartupTimeoutSec != 42 {
		t.Fatalf("settings not persisted: %+v", cfg)
	}
}

func TestMCPStatusTracksClientsAndDiscovery(t *testing.T) {
	s, store := newTestServer(t)
	_, resp := doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","clientInfo":{"name":"test-agent","version":"2.0"}}}`)
	if resp["error"] != nil {
		t.Fatalf("initialize failed: %v", resp)
	}
	_ = os.WriteFile(store.DiscoveryPath(), []byte(`{"url":"http://127.0.0.1/mcp"}`), 0o600)
	req := httptest.NewRequest(http.MethodGet, "/api/mcp/status", nil)
	req.Header.Set("Authorization", "Bearer tok")
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status code=%d body=%s", rec.Code, rec.Body.String())
	}
	var status map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &status); err != nil {
		t.Fatal(err)
	}
	if status["enabled"] != true || status["discoveryReady"] != true || status["initialized"] != true {
		t.Fatalf("unexpected status: %v", status)
	}
	if status["binaryPath"] == "" {
		t.Fatalf("expected binaryPath in status: %v", status)
	}
	if status["requestCount"].(float64) < 1 || status["toolCount"].(float64) < 25 {
		t.Fatalf("unexpected counters: %v", status)
	}
	clients := status["clients"].([]any)
	if len(clients) != 1 || clients[0].(map[string]any)["name"] != "test-agent" {
		t.Fatalf("unexpected clients: %v", clients)
	}
}

func TestMCPUnknownMethodAndTool(t *testing.T) {
	s, _ := newTestServer(t)
	_, resp := doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":1,"method":"nope"}`)
	if resp["error"] == nil || resp["error"].(map[string]any)["code"].(float64) != -32601 {
		t.Fatalf("expected -32601, got %v", resp)
	}
	_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"nope","arguments":{}}}`)
	if resp["error"] == nil || resp["error"].(map[string]any)["code"].(float64) != -32602 {
		t.Fatalf("expected -32602, got %v", resp)
	}
}

func TestMCPReadAndWriteFile(t *testing.T) {
	s, store := newTestServer(t)
	// Seed a running session state so files.DownloadStream fallback can be tested via fake HTTP is complex;
	// instead verify path validation through tool call.
	_ = store.EnsureAccountDirs("acc-1")
	_, resp := doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"colab_read_file","arguments":{"accountId":"acc-1","sessionName":"s1","path":"/etc/passwd"}}}`)
	result := resp["result"].(map[string]any)
	if result["isError"] != true {
		t.Fatalf("expected path validation error, got %v", result)
	}

	// invalid file mode must fail before writing
	_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"colab_write_file","arguments":{"accountId":"acc-1","sessionName":"s1","path":"/content/secret","content":"x","mode":"abc"}}}`)
	result = resp["result"].(map[string]any)
	if result["isError"] != true || !strings.Contains(result["content"].([]any)[0].(map[string]any)["text"].(string), "invalid file mode") {
		t.Fatalf("expected invalid mode error, got %v", result)
	}
}

func TestMCPAcceleratorsAndDriveMountStatus(t *testing.T) {
	s, _ := newTestServer(t)
	code, resp := doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"colab_list_accelerators","arguments":{}}}`)
	if code != http.StatusOK || resp["error"] != nil {
		t.Fatalf("list accelerators failed: %v", resp)
	}
	res := resp["result"].(map[string]any)
	if res["isError"] != false {
		t.Fatalf("unexpected error: %v", res)
	}
	accels := res["structuredContent"].(map[string]any)["accelerators"].([]any)
	if len(accels) != 8 {
		t.Fatalf("expected 8 accelerators, got %d", len(accels))
	}

	_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"colab_get_drive_mount_status","arguments":{"accountId":"acc-1","sessionName":"s1"}}}`)
	res = resp["result"].(map[string]any)
	if res["isError"] != false || res["structuredContent"].(map[string]any)["status"] != "none" {
		t.Fatalf("expected status=none, got %v", res)
	}

	_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"colab_get_drive_mount_status","arguments":{"mountJobId":"mount-missing"}}}`)
	res = resp["result"].(map[string]any)
	if res["isError"] != true {
		t.Fatalf("expected missing job error, got %v", res)
	}
}
