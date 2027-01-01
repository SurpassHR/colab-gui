package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/xmsthc/colab-gui/backend/internal/config"
	"github.com/xmsthc/colab-gui/backend/internal/deploy"
	"github.com/xmsthc/colab-gui/backend/internal/sshbus"
	"github.com/xmsthc/colab-gui/backend/internal/templates"
	"golang.org/x/crypto/ssh"
)

type fakeDeploySession struct {
	stdoutR  *io.PipeReader
	stdoutW  *io.PipeWriter
	onStart  func(cmd string, out *io.PipeWriter, done chan struct{})
	done     chan struct{}
	once     sync.Once
	combined []byte
}

func newFakeDeploySession(onStart func(cmd string, out *io.PipeWriter, done chan struct{})) *fakeDeploySession {
	or, ow := io.Pipe()
	return &fakeDeploySession{
		stdoutR: or,
		stdoutW: ow,
		onStart: onStart,
		done:    make(chan struct{}),
	}
}

func (s *fakeDeploySession) StdinPipe() (io.WriteCloser, error) { return nil, nil }
func (s *fakeDeploySession) StdoutPipe() (io.Reader, error)     { return s.stdoutR, nil }
func (s *fakeDeploySession) StderrPipe() (io.Reader, error)     { return nil, nil }
func (s *fakeDeploySession) RequestPty(string, int, int, ssh.TerminalModes) error {
	return nil
}
func (s *fakeDeploySession) WindowChange(int, int) error { return nil }
func (s *fakeDeploySession) Start(cmd string) error {
	if s.onStart != nil {
		go s.onStart(cmd, s.stdoutW, s.done)
	}
	return nil
}
func (s *fakeDeploySession) CombinedOutput(string) ([]byte, error) {
	return s.combined, nil
}
func (s *fakeDeploySession) Wait() error {
	<-s.done
	return nil
}
func (s *fakeDeploySession) Close() error {
	s.once.Do(func() {
		close(s.done)
		_ = s.stdoutW.Close()
	})
	return nil
}

type fakeDeployClient struct {
	mu       sync.Mutex
	onStart  func(cmd string, out *io.PipeWriter, done chan struct{})
	sessions []*fakeDeploySession
	done     chan struct{}
	once     sync.Once
}

func newFakeDeployClient(onStart func(cmd string, out *io.PipeWriter, done chan struct{})) *fakeDeployClient {
	return &fakeDeployClient{
		onStart: onStart,
		done:    make(chan struct{}),
	}
}

func (c *fakeDeployClient) NewSession() (sshbus.Session, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	sess := newFakeDeploySession(c.onStart)
	c.sessions = append(c.sessions, sess)
	return sess, nil
}

func (c *fakeDeployClient) Dial(string, string) (net.Conn, error) {
	return nil, net.ErrClosed
}

func (c *fakeDeployClient) Done() <-chan struct{} { return c.done }

func (c *fakeDeployClient) Close() error {
	c.once.Do(func() {
		close(c.done)
	})
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, s := range c.sessions {
		_ = s.Close()
	}
	return nil
}

func newTestTemplateServer(t *testing.T, token string) (*Server, *httptest.Server) {
	t.Helper()
	store, err := config.NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	srv := New(Options{Store: store, Token: token})
	t.Cleanup(srv.Shutdown)
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return srv, ts
}

func doAuthReq(t *testing.T, method, url, token string, body any) *http.Response {
	t.Helper()
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		r = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, url, r)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

func TestTemplateHTTPRoutesAndBuiltinDeleteGuard(t *testing.T) {
	_, ts := newTestTemplateServer(t, "tpl-secret")

	// GET /api/templates/schema -> 200 with schemaVersion=1.
	resp := doAuthReq(t, http.MethodGet, ts.URL+"/api/templates/schema", "tpl-secret", nil)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/templates/schema status = %d, want 200", resp.StatusCode)
	}
	var schema map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&schema); err != nil {
		t.Fatal(err)
	}
	if schema["schemaVersion"] != float64(1) {
		t.Fatalf("schemaVersion = %v, want 1", schema["schemaVersion"])
	}

	// GET /api/templates -> contains comfyui.
	resp2 := doAuthReq(t, http.MethodGet, ts.URL+"/api/templates", "tpl-secret", nil)
	defer resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/templates status = %d, want 200", resp2.StatusCode)
	}
	var list []templates.Template
	if err := json.NewDecoder(resp2.Body).Decode(&list); err != nil {
		t.Fatal(err)
	}
	foundComfy := false
	for _, tpl := range list {
		if tpl.ID == "comfyui" {
			foundComfy = true
		}
	}
	if !foundComfy {
		t.Fatalf("expected builtin comfyui template in list, got %+v", list)
	}

	// PUT with mismatched id -> 400.
	mismatch := templates.Template{
		SchemaVersion: 1,
		ID:            "other-id",
		Name:          "Mismatch",
		Lifecycle:     templates.LifecycleConfig{RunMode: "task", StartScript: "echo hi"},
	}
	respMis := doAuthReq(t, http.MethodPut, ts.URL+"/api/templates/custom-app", "tpl-secret", mismatch)
	respMis.Body.Close()
	if respMis.StatusCode != http.StatusBadRequest {
		t.Fatalf("PUT mismatched id status = %d, want 400", respMis.StatusCode)
	}

	// PUT /api/templates/custom-app (without id in body, derived from path) -> 200.
	custom := templates.Template{
		SchemaVersion: 1,
		Name:          "Custom App",
		Category:      "training",
		Lifecycle:     templates.LifecycleConfig{RunMode: "task", StartScript: "echo custom"},
	}
	respPut := doAuthReq(t, http.MethodPut, ts.URL+"/api/templates/custom-app", "tpl-secret", custom)
	defer respPut.Body.Close()
	if respPut.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(respPut.Body)
		t.Fatalf("PUT /api/templates/custom-app status = %d, body=%s", respPut.StatusCode, string(b))
	}
	var saved templates.Template
	if err := json.NewDecoder(respPut.Body).Decode(&saved); err != nil {
		t.Fatal(err)
	}
	if saved.ID != "custom-app" {
		t.Fatalf("saved.ID = %q, want custom-app", saved.ID)
	}

	// GET /api/templates/custom-app -> 200.
	respGet := doAuthReq(t, http.MethodGet, ts.URL+"/api/templates/custom-app", "tpl-secret", nil)
	respGet.Body.Close()
	if respGet.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/templates/custom-app status = %d, want 200", respGet.StatusCode)
	}

	// DELETE /api/templates/custom-app -> 200.
	respDel := doAuthReq(t, http.MethodDelete, ts.URL+"/api/templates/custom-app", "tpl-secret", nil)
	respDel.Body.Close()
	if respDel.StatusCode != http.StatusOK {
		t.Fatalf("DELETE /api/templates/custom-app status = %d, want 200", respDel.StatusCode)
	}

	// GET after delete -> 404.
	respMissing := doAuthReq(t, http.MethodGet, ts.URL+"/api/templates/custom-app", "tpl-secret", nil)
	respMissing.Body.Close()
	if respMissing.StatusCode != http.StatusNotFound {
		t.Fatalf("GET deleted template status = %d, want 404", respMissing.StatusCode)
	}

	// DELETE /api/templates/comfyui -> 400 Bad Request.
	respBuiltin := doAuthReq(t, http.MethodDelete, ts.URL+"/api/templates/comfyui", "tpl-secret", nil)
	respBuiltin.Body.Close()
	if respBuiltin.StatusCode != http.StatusBadRequest {
		t.Fatalf("DELETE builtin comfyui status = %d, want 400", respBuiltin.StatusCode)
	}

	// DELETE nonexistent -> 404.
	respNotFound := doAuthReq(t, http.MethodDelete, ts.URL+"/api/templates/nonexistent", "tpl-secret", nil)
	respNotFound.Body.Close()
	if respNotFound.StatusCode != http.StatusNotFound {
		t.Fatalf("DELETE nonexistent status = %d, want 404", respNotFound.StatusCode)
	}
}

func TestDeployHTTPRoutesAndConflictMapping(t *testing.T) {
	srv, ts := newTestTemplateServer(t, "dep-secret")

	started := make(chan struct{})
	release := make(chan struct{})
	var startOnce sync.Once
	fc := newFakeDeployClient(func(cmd string, out *io.PipeWriter, done chan struct{}) {
		_, _ = out.Write([]byte("deploy-line-1\ndeploy-line-2\n"))
		startOnce.Do(func() { close(started) })
		select {
		case <-release:
		case <-done:
		}
		_ = out.Close()
	})
	srv.sshBus.SetDialFunc(func(ctx context.Context, acc, sess string) (sshbus.Client, error) {
		return fc, nil
	})
	defer close(release)

	tpl := templates.Template{
		SchemaVersion: 1,
		ID:            "long-task",
		Name:          "Long Task",
		Category:      "training",
		Params: []templates.TemplateParam{
			{Key: "REQUIRED_PARAM", Label: "Required", Type: "string", Required: true},
		},
		Lifecycle: templates.LifecycleConfig{
			RunMode:     "task",
			StartScript: "sleep 60",
		},
		Snapshot: templates.SnapshotConfig{
			Enabled:    true,
			ArchiveDir: "/content/drive/MyDrive/snaps",
			Paths:      []string{"/content/app"},
		},
	}
	respTpl := doAuthReq(t, http.MethodPut, ts.URL+"/api/templates/long-task", "dep-secret", tpl)
	respTpl.Body.Close()
	if respTpl.StatusCode != http.StatusOK {
		t.Fatalf("PUT template status = %d, want 200", respTpl.StatusCode)
	}

	// Missing template -> 404.
	respNF := doAuthReq(t, http.MethodPost, ts.URL+"/api/accounts/a1/sessions/s1/deploy", "dep-secret", deploy.DeployReq{
		TemplateID: "no-such-tpl",
	})
	respNF.Body.Close()
	if respNF.StatusCode != http.StatusNotFound {
		t.Fatalf("POST missing template status = %d, want 404", respNF.StatusCode)
	}

	// Missing required param -> 400.
	respBad := doAuthReq(t, http.MethodPost, ts.URL+"/api/accounts/a1/sessions/s1/deploy", "dep-secret", deploy.DeployReq{
		TemplateID: "long-task",
	})
	respBad.Body.Close()
	if respBad.StatusCode != http.StatusBadRequest {
		t.Fatalf("POST missing required param status = %d, want 400", respBad.StatusCode)
	}

	// POST /api/accounts/a1/sessions/s1/deploy -> 202 Accepted with deployId.
	respStart := doAuthReq(t, http.MethodPost, ts.URL+"/api/accounts/a1/sessions/s1/deploy", "dep-secret", deploy.DeployReq{
		TemplateID: "long-task",
		Params:     map[string]any{"REQUIRED_PARAM": "ok"},
	})
	defer respStart.Body.Close()
	if respStart.StatusCode != http.StatusAccepted {
		b, _ := io.ReadAll(respStart.Body)
		t.Fatalf("POST deploy status = %d, body=%s", respStart.StatusCode, string(b))
	}
	var startedDep deploy.Deployment
	if err := json.NewDecoder(respStart.Body).Decode(&startedDep); err != nil {
		t.Fatal(err)
	}
	if startedDep.DeployID == "" {
		t.Fatal("expected non-empty deployId")
	}

	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for fake SSH task start")
	}

	// Duplicate POST without replaceExisting -> 409 Conflict.
	respDup := doAuthReq(t, http.MethodPost, ts.URL+"/api/accounts/a1/sessions/s1/deploy", "dep-secret", deploy.DeployReq{
		TemplateID: "long-task",
		Params:     map[string]any{"REQUIRED_PARAM": "ok"},
	})
	respDup.Body.Close()
	if respDup.StatusCode != http.StatusConflict {
		t.Fatalf("duplicate POST deploy status = %d, want 409", respDup.StatusCode)
	}

	// GET /api/deployments?accountId=a1&sessionName=s1 -> contains deployId.
	respList := doAuthReq(t, http.MethodGet, ts.URL+"/api/deployments?accountId=a1&sessionName=s1", "dep-secret", nil)
	defer respList.Body.Close()
	if respList.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/deployments status = %d, want 200", respList.StatusCode)
	}
	var deps []deploy.Deployment
	if err := json.NewDecoder(respList.Body).Decode(&deps); err != nil {
		t.Fatal(err)
	}
	if len(deps) != 1 || deps[0].DeployID != startedDep.DeployID {
		t.Fatalf("unexpected deployments list: %+v", deps)
	}

	// Snapshot while task is in starting phase -> 409 Conflict.
	respSnap := doAuthReq(t, http.MethodPost, ts.URL+"/api/deployments/"+startedDep.DeployID+"/snapshot", "dep-secret", nil)
	respSnap.Body.Close()
	if respSnap.StatusCode != http.StatusConflict {
		t.Fatalf("POST snapshot while busy status = %d, want 409", respSnap.StatusCode)
	}

	// Wait briefly for buffered logs to flush into ring buffer.
	deadline := time.Now().Add(2 * time.Second)
	var getBody struct {
		deploy.Deployment
		Logs          string `json:"logs"`
		NextLogOffset uint64 `json:"nextLogOffset"`
		LogTruncated  bool   `json:"logTruncated"`
	}
	for time.Now().Before(deadline) {
		respGet := doAuthReq(t, http.MethodGet, ts.URL+"/api/deployments/"+startedDep.DeployID+"?logOffset=0", "dep-secret", nil)
		if respGet.StatusCode != http.StatusOK {
			respGet.Body.Close()
			t.Fatalf("GET deployment status = %d, want 200", respGet.StatusCode)
		}
		_ = json.NewDecoder(respGet.Body).Decode(&getBody)
		respGet.Body.Close()
		if strings.Contains(getBody.Logs, "deploy-line-2") {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if !strings.Contains(getBody.Logs, "deploy-line-1") || !strings.Contains(getBody.Logs, "deploy-line-2") {
		t.Fatalf("expected logs to contain deploy-line-1/2, got %q", getBody.Logs)
	}
	if getBody.NextLogOffset == 0 {
		t.Fatalf("expected nextLogOffset > 0, got %d", getBody.NextLogOffset)
	}

	// Truncation check with maxLogBytes=6.
	var truncBody struct {
		Logs          string `json:"logs"`
		NextLogOffset uint64 `json:"nextLogOffset"`
		LogTruncated  bool   `json:"logTruncated"`
	}
	respTrunc := doAuthReq(t, http.MethodGet, ts.URL+"/api/deployments/"+startedDep.DeployID+"?logOffset=0&maxLogBytes=6", "dep-secret", nil)
	defer respTrunc.Body.Close()
	if respTrunc.StatusCode != http.StatusOK {
		t.Fatalf("GET truncated deployment status = %d, want 200", respTrunc.StatusCode)
	}
	if err := json.NewDecoder(respTrunc.Body).Decode(&truncBody); err != nil {
		t.Fatal(err)
	}
	if !truncBody.LogTruncated || len(truncBody.Logs) != 6 || truncBody.NextLogOffset != 6 {
		t.Fatalf("unexpected truncated log response: %+v", truncBody)
	}

	// POST /api/deployments/{id}/cancel -> 200 ok.
	respCancel := doAuthReq(t, http.MethodPost, ts.URL+"/api/deployments/"+startedDep.DeployID+"/cancel", "dep-secret", nil)
	defer respCancel.Body.Close()
	if respCancel.StatusCode != http.StatusOK {
		t.Fatalf("POST cancel status = %d, want 200", respCancel.StatusCode)
	}
	var cancelRes map[string]bool
	if err := json.NewDecoder(respCancel.Body).Decode(&cancelRes); err != nil {
		t.Fatal(err)
	}
	if !cancelRes["ok"] {
		t.Fatalf("expected ok=true, got %+v", cancelRes)
	}
}

func TestDeploymentWebSocketReplaysAndStreamsLogs(t *testing.T) {
	srv, ts := newTestTemplateServer(t, "ws-dep-secret")
	wsBase := "ws" + strings.TrimPrefix(ts.URL, "http")

	outCh := make(chan *io.PipeWriter, 1)
	fc := newFakeDeployClient(func(cmd string, out *io.PipeWriter, done chan struct{}) {
		_, _ = out.Write([]byte("replay-chunk\n"))
		outCh <- out
		<-done
		_ = out.Close()
	})
	srv.sshBus.SetDialFunc(func(ctx context.Context, acc, sess string) (sshbus.Client, error) {
		return fc, nil
	})

	tpl := templates.Template{
		SchemaVersion: 1,
		ID:            "stream-task",
		Name:          "Stream Task",
		Category:      "training",
		Lifecycle: templates.LifecycleConfig{
			RunMode:     "task",
			StartScript: "echo streaming",
		},
	}
	respTpl := doAuthReq(t, http.MethodPut, ts.URL+"/api/templates/stream-task", "ws-dep-secret", tpl)
	respTpl.Body.Close()
	if respTpl.StatusCode != http.StatusOK {
		t.Fatalf("PUT template status = %d, want 200", respTpl.StatusCode)
	}

	respStart := doAuthReq(t, http.MethodPost, ts.URL+"/api/accounts/a1/sessions/s1/deploy", "ws-dep-secret", deploy.DeployReq{
		TemplateID: "stream-task",
	})
	var dep deploy.Deployment
	if err := json.NewDecoder(respStart.Body).Decode(&dep); err != nil {
		t.Fatal(err)
	}
	respStart.Body.Close()
	if respStart.StatusCode != http.StatusAccepted {
		t.Fatalf("POST deploy status = %d, want 202", respStart.StatusCode)
	}

	var pipeW *io.PipeWriter
	select {
	case pipeW = <-outCh:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for SSH task start")
	}

	// Ensure replay-chunk is already in ring buffer before dialing WS.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		data, _, _, err := srv.deploys.ReadLogs(dep.DeployID, 0)
		if err == nil && strings.Contains(string(data), "replay-chunk\n") {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	conn, _, err := websocket.Dial(ctx, wsBase+"/api/ws/deployments/"+dep.DeployID+"?token=ws-dep-secret", &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": []string{"file://"}},
	})
	if err != nil {
		t.Fatalf("deployment ws dial failed: %v", err)
	}

	_, replay, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("deployment ws replay read failed: %v", err)
	}
	if !strings.Contains(string(replay), "replay-chunk\n") {
		t.Fatalf("expected replay-chunk in %q", string(replay))
	}

	// Emit a live chunk after WS is connected.
	if _, err := pipeW.Write([]byte("live-chunk\n")); err != nil {
		t.Fatal(err)
	}
	_, live, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("deployment ws live read failed: %v", err)
	}
	if !strings.Contains(string(live), "live-chunk\n") {
		t.Fatalf("expected live-chunk in %q", string(live))
	}

	// Closing WS must NOT cancel the deployment.
	_ = conn.Close(websocket.StatusNormalClosure, "")
	time.Sleep(50 * time.Millisecond)

	afterClose, ok := srv.deploys.Get(dep.DeployID)
	if !ok {
		t.Fatal("deployment disappeared after WS close")
	}
	if afterClose.Status == "canceled" || afterClose.Status == "stopped" || afterClose.Status == "failed" {
		t.Fatalf("closing WS unexpectedly terminated deployment: status=%s", afterClose.Status)
	}

	// Disconnect hook debounces and then terminates active deployment if reconnect fails.
	close(fc.done)
	disconnectDeadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(disconnectDeadline) {
		st, _ := srv.deploys.Get(dep.DeployID)
		if st.Status == "failed" {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	st, _ := srv.deploys.Get(dep.DeployID)
	t.Fatalf("expected disconnect hook to mark deployment failed, got status=%s", st.Status)
}
