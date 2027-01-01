package server

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/xmsthc/colab-gui/backend/internal/config"
	"github.com/xmsthc/colab-gui/backend/internal/sshbus"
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

func TestMCPTemplateToolsCRUDAndSchema(t *testing.T) {
	s, _ := newTestServer(t)

	// initialize instructions mention template tools.
	code, resp := doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}`)
	if code != http.StatusOK || resp["error"] != nil {
		t.Fatalf("initialize failed: code=%d resp=%v", code, resp)
	}
	instructions, _ := resp["result"].(map[string]any)["instructions"].(string)
	for _, toolName := range []string{
		"colab_get_template_schema",
		"colab_list_templates",
		"colab_get_template",
		"colab_upsert_template",
		"colab_deploy_template",
	} {
		if !strings.Contains(instructions, toolName) {
			t.Fatalf("initialize instructions missing %q: %q", toolName, instructions)
		}
	}

	// tools/list includes all 10 new tool names with expected annotations.
	code, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":2,"method":"tools/list"}`)
	if code != http.StatusOK {
		t.Fatalf("tools/list code=%d", code)
	}
	tools := resp["result"].(map[string]any)["tools"].([]any)
	byName := map[string]map[string]any{}
	for _, item := range tools {
		m := item.(map[string]any)
		byName[m["name"].(string)] = m
	}
	wantReadOnly := []string{
		"colab_get_template_schema",
		"colab_list_templates",
		"colab_get_template",
		"colab_list_deployments",
		"colab_get_deployment",
	}
	wantWrite := []string{
		"colab_upsert_template",
		"colab_deploy_template",
		"colab_stop_deployment",
		"colab_save_deployment_snapshot",
	}
	for _, name := range wantReadOnly {
		tool, ok := byName[name]
		if !ok {
			t.Fatalf("missing tool %s", name)
		}
		ann, _ := tool["annotations"].(map[string]any)
		if ann["readOnlyHint"] != true {
			t.Fatalf("expected readOnlyHint=true for %s, got %v", name, ann)
		}
	}
	for _, name := range wantWrite {
		tool, ok := byName[name]
		if !ok {
			t.Fatalf("missing tool %s", name)
		}
		ann, _ := tool["annotations"].(map[string]any)
		if ann["readOnlyHint"] != false || ann["destructiveHint"] != false {
			t.Fatalf("expected write annotations for %s, got %v", name, ann)
		}
	}
	delTool, ok := byName["colab_delete_template"]
	if !ok {
		t.Fatalf("missing tool colab_delete_template")
	}
	if delAnn, _ := delTool["annotations"].(map[string]any); delAnn["destructiveHint"] != true {
		t.Fatalf("expected destructiveHint=true for colab_delete_template, got %v", delAnn)
	}

	// colab_get_template_schema returns schemaVersion=1.
	_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"colab_get_template_schema","arguments":{}}}`)
	res := resp["result"].(map[string]any)
	if res["isError"] != false {
		t.Fatalf("colab_get_template_schema failed: %v", res)
	}
	if res["structuredContent"].(map[string]any)["schemaVersion"] != float64(1) {
		t.Fatalf("unexpected schema: %v", res["structuredContent"])
	}

	// colab_list_templates includes comfyui.
	_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"colab_list_templates","arguments":{}}}`)
	res = resp["result"].(map[string]any)
	if res["isError"] != false {
		t.Fatalf("colab_list_templates failed: %v", res)
	}
	tplList := res["structuredContent"].(map[string]any)["templates"].([]any)
	foundComfy := false
	for _, item := range tplList {
		if item.(map[string]any)["id"] == "comfyui" {
			foundComfy = true
			break
		}
	}
	if !foundComfy {
		t.Fatalf("expected comfyui in templates list: %v", tplList)
	}

	// colab_get_template("comfyui") succeeds.
	_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"colab_get_template","arguments":{"templateId":"comfyui"}}}`)
	res = resp["result"].(map[string]any)
	if res["isError"] != false {
		t.Fatalf("colab_get_template(comfyui) failed: %v", res)
	}
	if res["structuredContent"].(map[string]any)["id"] != "comfyui" {
		t.Fatalf("unexpected template: %v", res["structuredContent"])
	}

	// colab_upsert_template creates "ai-toolkit".
	upsertReq := `{
		"jsonrpc":"2.0","id":6,"method":"tools/call",
		"params":{
			"name":"colab_upsert_template",
			"arguments":{
				"template":{
					"schemaVersion":1,
					"id":"ai-toolkit",
					"name":"AI Toolkit",
					"category":"training",
					"lifecycle":{"runMode":"task","startScript":"echo train"}
				}
			}
		}
	}`
	_, resp = doMCP(t, s, "tok", upsertReq)
	res = resp["result"].(map[string]any)
	if res["isError"] != false {
		t.Fatalf("colab_upsert_template failed: %v", res)
	}
	if res["structuredContent"].(map[string]any)["id"] != "ai-toolkit" {
		t.Fatalf("unexpected upserted template: %v", res["structuredContent"])
	}

	// colab_delete_template without confirm=true fails.
	_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"colab_delete_template","arguments":{"templateId":"ai-toolkit"}}}`)
	res = resp["result"].(map[string]any)
	if res["isError"] != true || !strings.Contains(res["content"].([]any)[0].(map[string]any)["text"].(string), "confirm=true") {
		t.Fatalf("expected confirm=true error, got %v", res)
	}

	// colab_delete_template with confirm=true succeeds.
	_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"colab_delete_template","arguments":{"templateId":"ai-toolkit","confirm":true}}}`)
	res = resp["result"].(map[string]any)
	if res["isError"] != false {
		t.Fatalf("colab_delete_template(ai-toolkit) failed: %v", res)
	}

	// colab_delete_template("comfyui", confirm=true) returns isError=true.
	_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"colab_delete_template","arguments":{"templateId":"comfyui","confirm":true}}}`)
	res = resp["result"].(map[string]any)
	if res["isError"] != true {
		t.Fatalf("expected builtin delete error, got %v", res)
	}

	// Nil templates store guard returns isError=true.
	sNil, _ := newTestServer(t)
	sNil.templates = nil
	sNil.templatesErr = os.ErrPermission
	_, resp = doMCP(t, sNil, "tok", `{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"colab_list_templates","arguments":{}}}`)
	res = resp["result"].(map[string]any)
	if res["isError"] != true || !strings.Contains(res["content"].([]any)[0].(map[string]any)["text"].(string), "template store unavailable") {
		t.Fatalf("expected template store unavailable error, got %v", res)
	}
}

type autoCloseDeploySession struct {
	*fakeDeploySession
}

func (s *autoCloseDeploySession) CombinedOutput(cmd string) ([]byte, error) {
	if strings.Contains(cmd, "py") || strings.Contains(cmd, "fingerprint") {
		return []byte("py311-cu121\n"), nil
	}
	return []byte("ok\n"), nil
}

type autoCloseDeployClient struct {
	*fakeDeployClient
}

func (c *autoCloseDeployClient) NewSession() (sshbus.Session, error) {
	base := newFakeDeploySession(nil)
	base.onStart = func(cmd string, out *io.PipeWriter, done chan struct{}) {
		c.onStart(cmd, out, done)
		_ = base.Close()
	}
	c.mu.Lock()
	c.sessions = append(c.sessions, base)
	c.mu.Unlock()
	return &autoCloseDeploySession{fakeDeploySession: base}, nil
}

func (c *autoCloseDeployClient) Dial(string, string) (net.Conn, error) {
	return nil, net.ErrClosed
}

func TestMCPDeployToolsLifecycleAndIncrementalLogs(t *testing.T) {
	s, _ := newTestServer(t)
	t.Cleanup(s.Shutdown)

	fc := &autoCloseDeployClient{
		fakeDeployClient: newFakeDeployClient(func(cmd string, out *io.PipeWriter, done chan struct{}) {
			switch {
			case strings.Contains(cmd, "tail "):
				_, _ = out.Write([]byte("line-1-你好\nline-2-world\n"))
				<-done
			case strings.Contains(cmd, "__COLAB_SNAPSHOT_PATH__="):
				_, _ = out.Write([]byte("__COLAB_SNAPSHOT_PATH__=/content/drive/MyDrive/snaps/env-py311-cu121.tar.zst\n"))
			default:
				_, _ = out.Write([]byte("ok\n"))
			}
		}),
	}
	s.sshBus.SetDialFunc(func(ctx context.Context, acc, sess string) (sshbus.Client, error) {
		return fc, nil
	})

	// Upsert a service template with snapshot enabled and no Drive requirement.
	_, resp := doMCP(t, s, "tok", `{
		"jsonrpc":"2.0","id":1,"method":"tools/call",
		"params":{
			"name":"colab_upsert_template",
			"arguments":{
				"template":{
					"schemaVersion":1,
					"id":"svc-mcp",
					"name":"MCP Service",
					"category":"inference",
					"runtime":{"requireDrive":false},
					"snapshot":{
						"enabled":true,
						"autoSaveOnFirstInstall":false,
						"archiveDir":"/content/drive/MyDrive/snaps",
						"archivePrefix":"env",
						"paths":["/content/app"]
					},
					"lifecycle":{
						"runMode":"service",
						"startScript":"sleep 60"
					},
					"healthcheck":{"type":"none"}
				}
			}
		}
	}`)
	if resp["result"].(map[string]any)["isError"] != false {
		t.Fatalf("upsert svc-mcp failed: %v", resp)
	}

	// colab_deploy_template returns deployId.
	_, resp = doMCP(t, s, "tok", `{
		"jsonrpc":"2.0","id":2,"method":"tools/call",
		"params":{
			"name":"colab_deploy_template",
			"arguments":{
				"accountId":"acc-1",
				"sessionName":"s1",
				"templateId":"svc-mcp",
				"skipSnapshot":true
			}
		}
	}`)
	res := resp["result"].(map[string]any)
	if res["isError"] != false {
		t.Fatalf("colab_deploy_template failed: %v", res)
	}
	deployID, _ := res["structuredContent"].(map[string]any)["deployId"].(string)
	if deployID == "" {
		t.Fatalf("expected deployId, got %v", res["structuredContent"])
	}

	// colab_list_deployments includes deployId.
	_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"colab_list_deployments","arguments":{"accountId":"acc-1","sessionName":"s1"}}}`)
	res = resp["result"].(map[string]any)
	if res["isError"] != false {
		t.Fatalf("colab_list_deployments failed: %v", res)
	}
	deps := res["structuredContent"].(map[string]any)["deployments"].([]any)
	if len(deps) != 1 || deps[0].(map[string]any)["deployId"] != deployID {
		t.Fatalf("unexpected deployments list: %v", deps)
	}

	// Wait until service reaches running and logs contain line-2-world.
	deadline := time.Now().Add(3 * time.Second)
	var getSC map[string]any
	for time.Now().Before(deadline) {
		_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"colab_get_deployment","arguments":{"deployId":"`+deployID+`","logOffset":0}}}`)
		res = resp["result"].(map[string]any)
		if res["isError"] != false {
			t.Fatalf("colab_get_deployment failed: %v", res)
		}
		getSC = res["structuredContent"].(map[string]any)
		depMap := getSC["deployment"].(map[string]any)
		if depMap["status"] == "running" && strings.Contains(getSC["output"].(string), "line-2-world") {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if getSC["deployment"].(map[string]any)["status"] != "running" {
		t.Fatalf("expected deployment running, got %v", getSC)
	}
	fullOut := getSC["output"].(string)
	if !strings.Contains(fullOut, "line-1-你好") || !strings.Contains(fullOut, "line-2-world") {
		t.Fatalf("unexpected output: %q", fullOut)
	}

	// Incremental read with maxLogBytes inside a UTF-8 rune boundary.
	firstIdx := strings.Index(fullOut, "line-1-你好")
	maxBytes := firstIdx + len("line-1-") + 1 // splits '你' (3 bytes)
	_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"colab_get_deployment","arguments":{"deployId":"`+deployID+`","logOffset":0,"maxLogBytes":`+jsonNumber(maxBytes)+`}}}`)
	res = resp["result"].(map[string]any)
	if res["isError"] != false {
		t.Fatalf("colab_get_deployment truncated failed: %v", res)
	}
	truncSC := res["structuredContent"].(map[string]any)
	if truncSC["truncated"] != true {
		t.Fatalf("expected truncated=true, got %v", truncSC)
	}
	part1 := truncSC["output"].(string)
	nextOff := int(truncSC["nextOffset"].(float64))
	if !strings.HasSuffix(part1, "line-1-") {
		t.Fatalf("expected UTF-8 safe cut before 你, got %q", part1)
	}
	_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"colab_get_deployment","arguments":{"deployId":"`+deployID+`","logOffset":`+jsonNumber(nextOff)+`}}}`)
	part2 := resp["result"].(map[string]any)["structuredContent"].(map[string]any)["output"].(string)
	if part1+part2 != fullOut {
		t.Fatalf("incremental read mismatch: got %q + %q, want %q", part1, part2, fullOut)
	}

	// colab_save_deployment_snapshot succeeds when not busy.
	_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"colab_save_deployment_snapshot","arguments":{"deployId":"`+deployID+`"}}}`)
	res = resp["result"].(map[string]any)
	if res["isError"] != false {
		t.Fatalf("colab_save_deployment_snapshot failed: %v", res)
	}
	snapPath, _ := res["structuredContent"].(map[string]any)["snapshotPath"].(string)
	if !strings.Contains(snapPath, "env-py311-cu121.tar.zst") {
		t.Fatalf("unexpected snapshotPath: %q", snapPath)
	}

	// colab_stop_deployment stops it.
	_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"colab_stop_deployment","arguments":{"deployId":"`+deployID+`"}}}`)
	res = resp["result"].(map[string]any)
	if res["isError"] != false {
		t.Fatalf("colab_stop_deployment failed: %v", res)
	}
	stopDeadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(stopDeadline) {
		st, _ := s.deploys.Get(deployID)
		if st.Status == "stopped" || st.Status == "canceled" {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	st, _ := s.deploys.Get(deployID)
	if st.Status != "stopped" && st.Status != "canceled" {
		t.Fatalf("expected stopped/canceled after colab_stop_deployment, got %s", st.Status)
	}
}

func TestMCPStopSessionCleansUpDeployment(t *testing.T) {
	s, _ := newTestServer(t)
	t.Cleanup(s.Shutdown)

	fc := newFakeDeployClient(func(cmd string, out *io.PipeWriter, done chan struct{}) {
		<-done
		_ = out.Close()
	})
	s.sshBus.SetDialFunc(func(ctx context.Context, acc, sess string) (sshbus.Client, error) {
		return fc, nil
	})

	_, resp := doMCP(t, s, "tok", `{
		"jsonrpc":"2.0","id":1,"method":"tools/call",
		"params":{
			"name":"colab_upsert_template",
			"arguments":{
				"template":{
					"schemaVersion":1,
					"id":"cleanup-task",
					"name":"Cleanup Task",
					"lifecycle":{"runMode":"task","startScript":"sleep 60"}
				}
			}
		}
	}`)
	if resp["result"].(map[string]any)["isError"] != false {
		t.Fatalf("upsert cleanup-task failed: %v", resp)
	}

	_, resp = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"colab_deploy_template","arguments":{"accountId":"acc-1","sessionName":"s1","templateId":"cleanup-task"}}}`)
	res := resp["result"].(map[string]any)
	if res["isError"] != false {
		t.Fatalf("deploy failed: %v", res)
	}
	deployID := res["structuredContent"].(map[string]any)["deployId"].(string)

	// Call colab_stop_session with confirm=true.
	_, _ = doMCP(t, s, "tok", `{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"colab_stop_session","arguments":{"accountId":"acc-1","sessionName":"s1","confirm":true}}}`)

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		st, _ := s.deploys.Get(deployID)
		if st.Status == "canceled" || st.Status == "stopped" || st.Status == "failed" {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	st, _ := s.deploys.Get(deployID)
	t.Fatalf("expected colab_stop_session to clean up deployment, got status=%s", st.Status)
}

func jsonNumber(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}
