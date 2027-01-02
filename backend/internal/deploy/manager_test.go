package deploy_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/xmsthc/colab-gui/backend/internal/deploy"
	"github.com/xmsthc/colab-gui/backend/internal/ports"
	"github.com/xmsthc/colab-gui/backend/internal/sshbus"
	"github.com/xmsthc/colab-gui/backend/internal/templates"
	"golang.org/x/crypto/ssh"
)

type cmdResult struct {
	stdout           string
	afterCloseStdout string
	stderr           string
	exitCode         int
	err              error
	blockCh          chan struct{}
	streamFn         func(sw, ew io.Writer)
}

type fakeSSH struct {
	mu      sync.Mutex
	cmds    []string
	handler func(ctx context.Context, cmd string) cmdResult
	client  *fakeClient
}

func newFakeSSH(handler func(ctx context.Context, cmd string) cmdResult) *fakeSSH {
	f := &fakeSSH{handler: handler}
	f.client = &fakeClient{ssh: f, done: make(chan struct{})}
	return f
}

func (f *fakeSSH) GetClient(ctx context.Context, accountID, sessionName string) (sshbus.Client, error) {
	return f.client, nil
}

func (f *fakeSSH) recorded() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.cmds...)
}

type fakeClient struct {
	ssh  *fakeSSH
	done chan struct{}
}

func (c *fakeClient) NewSession() (sshbus.Session, error) {
	return &fakeSession{ssh: c.ssh, closed: make(chan struct{})}, nil
}

func (c *fakeClient) Dial(network, addr string) (net.Conn, error) {
	return nil, errors.New("not implemented")
}

func (c *fakeClient) Close() error {
	return nil
}

func (c *fakeClient) Done() <-chan struct{} {
	return c.done
}

type fakeSession struct {
	ssh       *fakeSSH
	mu        sync.Mutex
	stdoutR   *io.PipeReader
	stdoutW   *io.PipeWriter
	stderrR   *io.PipeReader
	stderrW   *io.PipeWriter
	closed    chan struct{}
	closeOnce sync.Once
	res       cmdResult
	waitDone  chan struct{}
	cmd       string
}

func (s *fakeSession) StdinPipe() (io.WriteCloser, error) { return nil, errors.New("unused") }
func (s *fakeSession) StdoutPipe() (io.Reader, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stdoutR == nil {
		s.stdoutR, s.stdoutW = io.Pipe()
	}
	return s.stdoutR, nil
}
func (s *fakeSession) StderrPipe() (io.Reader, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stderrR == nil {
		s.stderrR, s.stderrW = io.Pipe()
	}
	return s.stderrR, nil
}
func (s *fakeSession) RequestPty(term string, h, w int, termmodes ssh.TerminalModes) error {
	return nil
}
func (s *fakeSession) WindowChange(h, w int) error { return nil }

func (s *fakeSession) record(cmd string) {
	s.ssh.mu.Lock()
	s.ssh.cmds = append(s.ssh.cmds, cmd)
	s.ssh.mu.Unlock()
}

func (s *fakeSession) Start(cmd string) error {
	s.record(cmd)
	s.cmd = cmd
	s.waitDone = make(chan struct{})
	s.mu.Lock()
	if s.stdoutR == nil {
		s.stdoutR, s.stdoutW = io.Pipe()
	}
	if s.stderrR == nil {
		s.stderrR, s.stderrW = io.Pipe()
	}
	sw, ew := s.stdoutW, s.stderrW
	s.mu.Unlock()

	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		<-s.closed
		cancel()
	}()
	go func() {
		defer close(s.waitDone)
		res := s.ssh.handler(ctx, cmd)
		if res.streamFn != nil {
			res.streamFn(sw, ew)
		}
		if res.stdout != "" {
			_, _ = io.WriteString(sw, res.stdout)
		}
		if res.stderr != "" {
			_, _ = io.WriteString(ew, res.stderr)
		}
		if res.blockCh != nil {
			select {
			case <-res.blockCh:
			case <-s.closed:
			}
		}
		if res.afterCloseStdout != "" {
			_, _ = io.WriteString(sw, res.afterCloseStdout)
		}
		_ = sw.Close()
		_ = ew.Close()
		s.mu.Lock()
		s.res = res
		s.mu.Unlock()
	}()
	return nil
}

func (s *fakeSession) CombinedOutput(cmd string) ([]byte, error) {
	s.record(cmd)
	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		<-s.closed
		cancel()
	}()
	res := s.ssh.handler(ctx, cmd)
	if res.blockCh != nil {
		select {
		case <-res.blockCh:
		case <-s.closed:
			return nil, errors.New("closed")
		}
	}
	var out bytes.Buffer
	out.WriteString(res.stdout)
	out.WriteString(res.stderr)
	if res.err != nil {
		return out.Bytes(), res.err
	}
	if res.exitCode != 0 {
		return out.Bytes(), fmt.Errorf("exit status %d", res.exitCode)
	}
	return out.Bytes(), nil
}

func (s *fakeSession) Wait() error {
	if s.waitDone != nil {
		<-s.waitDone
	}
	s.mu.Lock()
	res := s.res
	s.mu.Unlock()
	if res.err != nil {
		return res.err
	}
	if res.exitCode != 0 {
		return fmt.Errorf("exit status %d", res.exitCode)
	}
	return nil
}

func (s *fakeSession) Close() error {
	s.closeOnce.Do(func() { close(s.closed) })
	return nil
}

type fakeMounts struct {
	mu      sync.Mutex
	onStart func(jobID, accountID, sessionName, mountPath string)
	nextID  int
	calls   []string
}

func (m *fakeMounts) StartMount(ctx context.Context, accountID, sessionName, mountPath string) (string, error) {
	m.mu.Lock()
	m.nextID++
	jobID := fmt.Sprintf("mount-%d", m.nextID)
	m.calls = append(m.calls, mountPath)
	fn := m.onStart
	m.mu.Unlock()
	if fn != nil {
		fn(jobID, accountID, sessionName, mountPath)
	}
	return jobID, nil
}

type fakePorts struct {
	mu          sync.Mutex
	forwards    map[string]ports.ForwardRule
	forwardErr  map[int]error
	reqs        []ports.ForwardReq
	unforwarded []string
	nextID      int
}

func newFakePorts() *fakePorts {
	return &fakePorts{
		forwards:   make(map[string]ports.ForwardRule),
		forwardErr: make(map[int]error),
	}
}

func (p *fakePorts) seed(rule ports.ForwardRule) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.forwards[rule.ID] = rule
}

func (p *fakePorts) List(accountID, sessionName string) ports.SessionPorts {
	p.mu.Lock()
	defer p.mu.Unlock()
	var list []ports.ForwardRule
	for _, r := range p.forwards {
		if accountID == "" || (r.AccountID == accountID && r.SessionName == sessionName) {
			list = append(list, r)
		}
	}
	return ports.SessionPorts{Forwards: list, Detected: []ports.DetectedPort{}}
}

func (p *fakePorts) Forward(ctx context.Context, accountID, sessionName string, req ports.ForwardReq) (ports.ForwardRule, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.reqs = append(p.reqs, req)
	if err, ok := p.forwardErr[req.RemotePort]; ok && err != nil {
		return ports.ForwardRule{}, err
	}
	bind := req.BindAddress
	if bind != "0.0.0.0" {
		bind = "127.0.0.1"
	}
	if req.ReuseExisting {
		for _, r := range p.forwards {
			if r.AccountID == accountID &&
				r.SessionName == sessionName &&
				r.RemotePort == req.RemotePort &&
				r.BindAddress == bind &&
				(req.LocalPort == 0 || r.LocalPort == req.LocalPort) {
				return r, nil
			}
		}
	}
	p.nextID++
	localPort := req.LocalPort
	if localPort == 0 {
		localPort = req.RemotePort
	}
	rule := ports.ForwardRule{
		ID:          fmt.Sprintf("fwd-%d", p.nextID),
		AccountID:   accountID,
		SessionName: sessionName,
		RemotePort:  req.RemotePort,
		LocalPort:   localPort,
		BindAddress: bind,
		Label:       req.Label,
		Status:      "active",
	}
	p.forwards[rule.ID] = rule
	return rule, nil
}

func (p *fakePorts) Unforward(forwardID string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.unforwarded = append(p.unforwarded, forwardID)
	delete(p.forwards, forwardID)
	return nil
}

func (p *fakePorts) unforwardedIDs() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]string(nil), p.unforwarded...)
}

type eventRecord struct {
	eventType string
	payload   string
}

type eventCollector struct {
	mu     sync.Mutex
	events []eventRecord
}

func (c *eventCollector) publish(eventType string, data any) {
	b, _ := json.Marshal(data)
	c.mu.Lock()
	c.events = append(c.events, eventRecord{eventType: eventType, payload: string(b)})
	c.mu.Unlock()
}

func (c *eventCollector) snapshot() []eventRecord {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]eventRecord(nil), c.events...)
}

func newTestStore(t *testing.T, tpls ...templates.Template) *templates.Store {
	t.Helper()
	store, err := templates.NewStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	for _, tpl := range tpls {
		if _, err := store.Upsert(tpl); err != nil {
			t.Fatalf("Upsert(%s): %v", tpl.ID, err)
		}
	}
	return store
}

func waitForStatus(t *testing.T, mgr *deploy.Manager, deployID string, want string) deploy.Deployment {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		d, ok := mgr.Get(deployID)
		if ok && d.Status == want {
			return d
		}
		time.Sleep(10 * time.Millisecond)
	}
	d, _ := mgr.Get(deployID)
	t.Fatalf("timed out waiting for status %q, last=%+v", want, d)
	return d
}

func baseServiceTemplate(id string) templates.Template {
	return templates.Template{
		SchemaVersion: 1,
		ID:            id,
		Name:          "Test App",
		Category:      "inference",
		Runtime: templates.RuntimeConfig{
			Accelerator:  "L4",
			RequireDrive: true,
			MountPath:    "/content/drive",
		},
		Drive: templates.DriveConfig{
			EnsureDirs: []string{"{{driveRoot}}/apps/" + id + "/models"},
			Symlinks: []templates.SymlinkSpec{
				{Target: "{{driveRoot}}/apps/" + id + "/output", Link: "/content/app/output"},
			},
			Files: []templates.RenderedFileSpec{
				{Path: "/content/app/config.yaml", Content: "base: {{driveRoot}}/apps/" + id + "\n"},
			},
		},
		Snapshot: templates.SnapshotConfig{
			Enabled:                true,
			AutoSaveOnFirstInstall: true,
			ArchiveDir:             "{{driveRoot}}/apps/" + id + "/snapshots",
			ArchivePrefix:          "env",
			Paths:                  []string{"/content/app", "/content/.venvs/app"},
			Excludes:               []string{"content/app/output"},
		},
		Lifecycle: templates.LifecycleConfig{
			Workdir:       "/content/app",
			RunMode:       "service",
			InstallScript: "echo INSTALLING_STEP",
			StartScript:   "echo STARTING_STEP",
		},
		Ports: []templates.PortSpec{
			{RemotePort: 8188, LocalPort: 0, BindAddress: "127.0.0.1", Label: "App", Protocol: "http"},
		},
		Healthcheck: templates.HealthcheckConfig{
			Type:        "http",
			URL:         "http://127.0.0.1:8188/system_stats",
			TimeoutSec:  5,
			IntervalSec: 1,
		},
	}
}

func TestManagerFullServiceLifecycleWithSnapshotRestoreAndPorts(t *testing.T) {
	tpl := baseServiceTemplate("svc-restore")
	store := newTestStore(t, tpl)
	events := &eventCollector{}
	portMgr := newFakePorts()
	mounts := &fakeMounts{}
	serviceBlock := make(chan struct{})
	defer close(serviceBlock)

	sshFake := newFakeSSH(func(ctx context.Context, cmd string) cmdResult {
		switch {
		case strings.Contains(cmd, "torch.version.cuda"):
			return cmdResult{stdout: "py311-cu124\n"}
		case strings.Contains(cmd, "if [ -s ") && strings.Contains(cmd, ".tar.zst"):
			return cmdResult{stdout: "zst\n"}
		case strings.Contains(cmd, "zstd -dc"):
			return cmdResult{stdout: "restored\n"}
		case strings.Contains(cmd, "curl -fsS"):
			return cmdResult{exitCode: 0}
		case strings.Contains(cmd, "STARTING_STEP"):
			return cmdResult{stdout: "ready\n", blockCh: serviceBlock}
		default:
			return cmdResult{}
		}
	})

	mgr := deploy.NewManager(store, sshFake, mounts, portMgr, events.publish)
	mounts.onStart = func(jobID, accountID, sessionName, mountPath string) {
		// Emit immediately before StartMount returns to exercise race-free buffering.
		mgr.HandleDriveEvent("drive_mounted", map[string]string{
			"mountJobId":  jobID,
			"accountId":   accountID,
			"sessionName": sessionName,
		})
	}

	dep, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	got := waitForStatus(t, mgr, dep.DeployID, "running")
	if got.Phase != "running" {
		t.Fatalf("expected phase running, got %q", got.Phase)
	}
	if !got.SnapshotUsed {
		t.Fatalf("expected snapshotUsed=true")
	}
	if got.SnapshotFingerprint != "py311-cu124" {
		t.Fatalf("expected fingerprint py311-cu124, got %q", got.SnapshotFingerprint)
	}
	if len(got.ForwardedPorts) != 1 || got.ForwardedPorts[0].LocalURL != "http://127.0.0.1:8188" || !got.ForwardedPorts[0].Owned {
		t.Fatalf("unexpected forwardedPorts: %+v", got.ForwardedPorts)
	}
	if len(portMgr.reqs) != 1 || !portMgr.reqs[0].ReuseExisting {
		t.Fatalf("expected ReuseExisting=true forward req, got %+v", portMgr.reqs)
	}
	for _, cmd := range sshFake.recorded() {
		if strings.Contains(cmd, "INSTALLING_STEP") {
			t.Fatalf("installScript should be skipped when snapshot hit, cmd=%s", cmd)
		}
	}
	sawEvent := false
	for _, ev := range events.snapshot() {
		if ev.eventType == "deployment_updated" && strings.Contains(ev.payload, `"status":"running"`) {
			sawEvent = true
		}
	}
	if !sawEvent {
		t.Fatalf("expected SSE deployment_updated running event, got %+v", events.snapshot())
	}
}

func TestManagerRestoresPersistedDeploymentAndAllowsSnapshot(t *testing.T) {
	tpl := baseServiceTemplate("svc-persist")
	store := newTestStore(t, tpl)
	stateFile := filepath.Join(t.TempDir(), "deployments.json")
	events := &eventCollector{}
	portMgr := newFakePorts()
	mounts := &fakeMounts{}
	serviceBlock := make(chan struct{})
	defer close(serviceBlock)

	sshFake := newFakeSSH(func(ctx context.Context, cmd string) cmdResult {
		switch {
		case strings.Contains(cmd, "torch.version.cuda"):
			return cmdResult{stdout: "py311-cu124\n"}
		case strings.Contains(cmd, "if [ -s ") && strings.Contains(cmd, ".tar.zst"):
			return cmdResult{stdout: "none\n"}
		case strings.Contains(cmd, "INSTALLING_STEP"):
			return cmdResult{stdout: "installed\n"}
		case strings.Contains(cmd, "tar -C /"):
			return cmdResult{stdout: "__COLAB_SNAPSHOT_PATH__=/content/drive/MyDrive/apps/svc-persist/snapshots/env-py311-cu124.tar.zst\n"}
		case strings.Contains(cmd, "curl -fsS"):
			return cmdResult{exitCode: 0}
		case strings.Contains(cmd, "STARTING_STEP"):
			return cmdResult{stdout: "ready\n", blockCh: serviceBlock}
		default:
			return cmdResult{}
		}
	})

	mgr := deploy.NewManager(store, sshFake, mounts, portMgr, events.publish)
	mgr.SetStateFile(stateFile)
	mounts.onStart = func(jobID, accountID, sessionName, mountPath string) {
		mgr.HandleDriveEvent("drive_mounted", map[string]string{"mountJobId": jobID})
	}
	dep, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	waitForStatus(t, mgr, dep.DeployID, "running")

	restarted := deploy.NewManager(store, sshFake, mounts, portMgr, func(string, any) {})
	restarted.SetStateFile(stateFile)
	restarted.LoadState()
	restored, ok := restarted.Get(dep.DeployID)
	if !ok {
		t.Fatalf("expected deployment %s restored from state file", dep.DeployID)
	}
	if !restored.Restored || restored.Status != "stopped" {
		t.Fatalf("unexpected restored deployment: %+v", restored)
	}
	restoredLogs, _, _, err := restarted.ReadLogs(dep.DeployID, 0)
	if err != nil {
		t.Fatalf("ReadLogs on restored deployment: %v", err)
	}
	if !strings.Contains(string(restoredLogs), "installed") {
		t.Fatalf("expected persisted deployment logs after restart, got %q", string(restoredLogs))
	}
	if !strings.Contains(string(restoredLogs), "restored deployment record") {
		t.Fatalf("expected restored marker after persisted logs, got %q", string(restoredLogs))
	}
	if _, err := restarted.SaveSnapshot(context.Background(), dep.DeployID); err != nil {
		t.Fatalf("SaveSnapshot on restored deployment failed: %v", err)
	}
	if err := mgr.Cancel(context.Background(), dep.DeployID); err != nil {
		t.Fatalf("Cancel: %v", err)
	}
}

func TestManagerFirstInstallAutoSavesSnapshot(t *testing.T) {
	tpl := baseServiceTemplate("svc-first")
	store := newTestStore(t, tpl)
	events := &eventCollector{}
	portMgr := newFakePorts()
	mounts := &fakeMounts{}
	serviceBlock := make(chan struct{})
	defer close(serviceBlock)

	var phases []string
	sshFake := newFakeSSH(func(ctx context.Context, cmd string) cmdResult {
		switch {
		case strings.Contains(cmd, "torch.version.cuda"):
			return cmdResult{stdout: "py311-cu124\n"}
		case strings.Contains(cmd, "if [ -s ") && strings.Contains(cmd, ".tar.zst"):
			return cmdResult{stdout: "none\n"}
		case strings.Contains(cmd, "INSTALLING_STEP"):
			phases = append(phases, "install")
			return cmdResult{stdout: "installed\n"}
		case strings.Contains(cmd, "tar -C /"):
			phases = append(phases, "save")
			if !strings.Contains(cmd, "content/app") || !strings.Contains(cmd, "content/.venvs/app") {
				return cmdResult{stderr: "missing stripped relative paths", exitCode: 1}
			}
			if !strings.Contains(cmd, ".tmp-") || !strings.Contains(cmd, ".prev") || !strings.Contains(cmd, "mv -f") {
				return cmdResult{stderr: "missing atomic save sequence", exitCode: 1}
			}
			if strings.Contains(cmd, " -cf - /content/") || strings.Contains(cmd, " -czf \"$TMP\" /content/") {
				return cmdResult{stderr: "tar must strip leading slash", exitCode: 1}
			}
			return cmdResult{stdout: "__COLAB_SNAPSHOT_PATH__=/content/drive/MyDrive/apps/svc-first/snapshots/env-py311-cu124.tar.zst\n"}
		case strings.Contains(cmd, "ln -sfn"):
			phases = append(phases, "link")
			return cmdResult{}
		case strings.Contains(cmd, "curl -fsS"):
			return cmdResult{exitCode: 0}
		case strings.Contains(cmd, "STARTING_STEP"):
			phases = append(phases, "start")
			return cmdResult{stdout: "started\n", blockCh: serviceBlock}
		default:
			return cmdResult{}
		}
	})

	mgr := deploy.NewManager(store, sshFake, mounts, portMgr, events.publish)
	mounts.onStart = func(jobID, accountID, sessionName, mountPath string) {
		go mgr.HandleDriveEvent("drive_mounted", map[string]string{
			"mountJobId":  jobID,
			"accountId":   accountID,
			"sessionName": sessionName,
		})
	}

	dep, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	got := waitForStatus(t, mgr, dep.DeployID, "running")
	if got.SnapshotUsed {
		t.Fatalf("expected snapshotUsed=false on first install")
	}
	if !strings.HasSuffix(got.SnapshotPath, "env-py311-cu124.tar.zst") {
		t.Fatalf("unexpected snapshotPath: %q", got.SnapshotPath)
	}
	wantOrder := "install,save,link,start"
	if gotOrder := strings.Join(phases, ","); gotOrder != wantOrder {
		t.Fatalf("expected phase order %s, got %s", wantOrder, gotOrder)
	}
}

func TestManagerTaskModeCompletesAndFailsOnExitCode(t *testing.T) {
	tpl := templates.Template{
		SchemaVersion: 1,
		ID:            "task-train",
		Name:          "Task",
		Lifecycle: templates.LifecycleConfig{
			Workdir:     "/content",
			RunMode:     "task",
			StartScript: "echo RUN_TASK",
		},
		Ports: []templates.PortSpec{
			{RemotePort: 6006, LocalPort: 0, BindAddress: "127.0.0.1", Label: "TensorBoard", Protocol: "http"},
		},
	}
	store := newTestStore(t, tpl)
	portMgr := newFakePorts()
	mounts := &fakeMounts{}

	var exitCode int
	sshFake := newFakeSSH(func(ctx context.Context, cmd string) cmdResult {
		if strings.Contains(cmd, "RUN_TASK") {
			return cmdResult{stdout: "epoch 1 done\n", exitCode: exitCode}
		}
		return cmdResult{}
	})

	mgr := deploy.NewManager(store, sshFake, mounts, portMgr, nil)

	exitCode = 0
	d1, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID})
	if err != nil {
		t.Fatalf("Start task 1: %v", err)
	}
	got1 := waitForStatus(t, mgr, d1.DeployID, "completed")
	if len(got1.ForwardedPorts) != 1 || got1.ForwardedPorts[0].RemotePort != 6006 {
		t.Fatalf("expected port 6006 forwarded during task starting phase, got %+v", got1.ForwardedPorts)
	}
	if len(portMgr.unforwardedIDs()) != 1 {
		t.Fatalf("expected owned task port unforwarded on completion, got %v", portMgr.unforwardedIDs())
	}

	exitCode = 1
	d2, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID})
	if err != nil {
		t.Fatalf("Start task 2: %v", err)
	}
	got2 := waitForStatus(t, mgr, d2.DeployID, "failed")
	if got2.Error == "" {
		t.Fatalf("expected non-empty error on task exit 1")
	}
}

func TestManagerRedactsSecretsInLogsAndStatus(t *testing.T) {
	tpl := templates.Template{
		SchemaVersion: 1,
		ID:            "task-secret",
		Name:          "Secret Task",
		Params: []templates.TemplateParam{
			{Key: "HF_TOKEN", Label: "HF Token", Type: "secret", Required: true},
			{Key: "MODEL", Label: "Model", Type: "string", Default: "sdxl"},
		},
		Lifecycle: templates.LifecycleConfig{
			Workdir:     "/content",
			RunMode:     "task",
			StartScript: "echo token=$HF_TOKEN model={{param.MODEL}}",
		},
	}
	store := newTestStore(t, tpl)
	events := &eventCollector{}
	secret := "hf_supersecret_value"

	sshFake := newFakeSSH(func(ctx context.Context, cmd string) cmdResult {
		if strings.Contains(cmd, "export MODEL=") && strings.Contains(cmd, "sdxl") && strings.Contains(cmd, "export HF_TOKEN=") && strings.Contains(cmd, "model=sdxl") {
			return cmdResult{stdout: "using token=" + secret + "\n"}
		}
		return cmdResult{}
	})

	mgr := deploy.NewManager(store, sshFake, &fakeMounts{}, newFakePorts(), events.publish)
	dep, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{
		TemplateID: tpl.ID,
		Params: map[string]any{
			"HF_TOKEN": secret,
		},
	})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	got := waitForStatus(t, mgr, dep.DeployID, "completed")

	b, _ := json.Marshal(got)
	if strings.Contains(string(b), secret) || strings.Contains(string(b), "HF_TOKEN") {
		t.Fatalf("Get leaked secret metadata/value: %s", string(b))
	}
	listJSON, _ := json.Marshal(mgr.List("acc1", "sess1"))
	if strings.Contains(string(listJSON), secret) || strings.Contains(string(listJSON), "HF_TOKEN") {
		t.Fatalf("List leaked secret metadata/value: %s", string(listJSON))
	}
	for _, ev := range events.snapshot() {
		if strings.Contains(ev.payload, secret) || strings.Contains(ev.payload, "HF_TOKEN") {
			t.Fatalf("SSE leaked secret: %s", ev.payload)
		}
	}

	logs, _, status, err := mgr.ReadLogs(dep.DeployID, 0)
	if err != nil {
		t.Fatalf("ReadLogs: %v", err)
	}
	if status != "completed" {
		t.Fatalf("expected status completed, got %q", status)
	}
	if strings.Contains(string(logs), secret) {
		t.Fatalf("ReadLogs leaked secret: %q", string(logs))
	}
	if !strings.Contains(string(logs), "***") {
		t.Fatalf("ReadLogs missing redaction marker: %q", string(logs))
	}

	snap, _, detach, err := mgr.Attach(dep.DeployID)
	if err != nil {
		t.Fatalf("Attach: %v", err)
	}
	defer detach()
	if strings.Contains(string(snap), secret) || !strings.Contains(string(snap), "***") {
		t.Fatalf("Attach snapshot unexpected: %q", string(snap))
	}
}

func TestManagerDriveMountCancelReleasesLock(t *testing.T) {
	tpl := baseServiceTemplate("svc-drive-cancel")
	store := newTestStore(t, tpl)
	mounts := &fakeMounts{}
	jobIDCh := make(chan string, 2)
	mounts.onStart = func(jobID, accountID, sessionName, mountPath string) {
		jobIDCh <- jobID
	}

	sshFake := newFakeSSH(func(ctx context.Context, cmd string) cmdResult {
		return cmdResult{stdout: "ok\n"}
	})

	mgr := deploy.NewManager(store, sshFake, mounts, newFakePorts(), nil)
	d1, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID})
	if err != nil {
		t.Fatalf("Start 1: %v", err)
	}
	jobID := <-jobIDCh
	waitForStatus(t, mgr, d1.DeployID, "awaiting_drive")

	mgr.HandleDriveEvent("drive_mount_failed", map[string]string{
		"mountJobId":  jobID,
		"accountId":   "acc1",
		"sessionName": "sess1",
		"error":       "canceled",
	})
	waitForStatus(t, mgr, d1.DeployID, "canceled")

	// Second start must succeed without ErrSessionBusy.
	d2, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID})
	if err != nil {
		t.Fatalf("Start 2 after drive cancel failed: %v", err)
	}
	<-jobIDCh
	waitForStatus(t, mgr, d2.DeployID, "awaiting_drive")

	if err := mgr.Cancel(context.Background(), d2.DeployID); err != nil {
		t.Fatalf("Cancel d2: %v", err)
	}
	waitForStatus(t, mgr, d2.DeployID, "canceled")
}

func TestManagerDegradesOnSnapshotAndPortForwardErrors(t *testing.T) {
	tpl := baseServiceTemplate("svc-degrade")
	store := newTestStore(t, tpl)
	portMgr := newFakePorts()
	portMgr.forwardErr[8188] = fmt.Errorf("%w: 127.0.0.1:8188", ports.ErrPortInUse)
	mounts := &fakeMounts{}
	serviceBlock := make(chan struct{})
	defer close(serviceBlock)

	var stopCalled bool
	sshFake := newFakeSSH(func(ctx context.Context, cmd string) cmdResult {
		switch {
		case strings.Contains(cmd, "torch.version.cuda"):
			return cmdResult{stdout: "py311-cu124\n"}
		case strings.Contains(cmd, "if [ -s ") && strings.Contains(cmd, ".tar.zst"):
			return cmdResult{stdout: "none\n"}
		case strings.Contains(cmd, "INSTALLING_STEP"):
			return cmdResult{stdout: "installed\n"}
		case strings.Contains(cmd, "tar -C /"):
			return cmdResult{stderr: "no space left on device", exitCode: 1}
		case strings.Contains(cmd, "curl -fsS"):
			return cmdResult{exitCode: 0}
		case strings.Contains(cmd, "STARTING_STEP"):
			return cmdResult{stdout: "running\n", blockCh: serviceBlock}
		case strings.Contains(cmd, "kill -TERM"):
			stopCalled = true
			return cmdResult{}
		default:
			return cmdResult{}
		}
	})

	mgr := deploy.NewManager(store, sshFake, mounts, portMgr, nil)
	mounts.onStart = func(jobID, accountID, sessionName, mountPath string) {
		go mgr.HandleDriveEvent("drive_mounted", map[string]string{
			"mountJobId":  jobID,
			"accountId":   accountID,
			"sessionName": sessionName,
		})
	}

	dep, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	got := waitForStatus(t, mgr, dep.DeployID, "running")
	if len(got.Warnings) < 2 {
		t.Fatalf("expected warnings for snapshot and port failure, got %+v", got.Warnings)
	}
	if len(got.PortErrors) != 1 || got.PortErrors[0].RemotePort != 8188 {
		t.Fatalf("expected portErrors for 8188, got %+v", got.PortErrors)
	}
	if stopCalled {
		t.Fatalf("remote service must NOT be killed on port forward error")
	}
}

func TestManagerServiceCrashReleasesLockAndCleansOwnedPorts(t *testing.T) {
	tpl := baseServiceTemplate("svc-crash")
	tpl.Runtime.RequireDrive = false
	tpl.Snapshot.Enabled = false
	tpl.Ports = []templates.PortSpec{
		{RemotePort: 6006, LocalPort: 0, BindAddress: "127.0.0.1", Label: "TB", Protocol: "http"},
		{RemotePort: 8188, LocalPort: 0, BindAddress: "127.0.0.1", Label: "App", Protocol: "http"},
	}
	store := newTestStore(t, tpl)
	portMgr := newFakePorts()
	portMgr.seed(ports.ForwardRule{
		ID:          "fwd-existing-6006",
		AccountID:   "acc1",
		SessionName: "sess1",
		RemotePort:  6006,
		LocalPort:   6006,
		BindAddress: "127.0.0.1",
		Label:       "TB",
		Status:      "active",
	})

	crashCh := make(chan struct{})
	serviceExitCode := 137
	sshFake := newFakeSSH(func(ctx context.Context, cmd string) cmdResult {
		switch {
		case strings.Contains(cmd, "curl -fsS"):
			return cmdResult{exitCode: 0}
		case strings.Contains(cmd, "STARTING_STEP"):
			return cmdResult{stdout: "booted\n", blockCh: crashCh, exitCode: serviceExitCode}
		default:
			return cmdResult{}
		}
	})

	mgr := deploy.NewManager(store, sshFake, &fakeMounts{}, portMgr, nil)
	dep, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	running := waitForStatus(t, mgr, dep.DeployID, "running")
	if len(running.ForwardedPorts) != 2 {
		t.Fatalf("expected 2 forwarded ports, got %+v", running.ForwardedPorts)
	}
	var ownedID string
	for _, fp := range running.ForwardedPorts {
		if fp.RemotePort == 6006 && fp.Owned {
			t.Fatalf("reused port 6006 must not be owned")
		}
		if fp.RemotePort == 8188 {
			if !fp.Owned {
				t.Fatalf("new port 8188 must be owned")
			}
			ownedID = fp.ID
		}
	}

	close(crashCh)
	waitForStatus(t, mgr, dep.DeployID, "failed")

	unfwd := portMgr.unforwardedIDs()
	if len(unfwd) != 1 || unfwd[0] != ownedID {
		t.Fatalf("expected only owned port %q unforwarded, got %v", ownedID, unfwd)
	}

	// Lock should be released.
	crashCh = make(chan struct{})
	serviceExitCode = 0
	if _, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID}); err != nil {
		t.Fatalf("expected Start to succeed after crash, got %v", err)
	}
	close(crashCh)
}

func TestManagerReplaceExistingStopsPrevious(t *testing.T) {
	tpl := baseServiceTemplate("svc-replace")
	tpl.Runtime.RequireDrive = false
	tpl.Snapshot.Enabled = false
	store := newTestStore(t, tpl)
	portMgr := newFakePorts()

	block1 := make(chan struct{})
	block2 := make(chan struct{})
	defer close(block2)
	call := 0
	var mu sync.Mutex
	sshFake := newFakeSSH(func(ctx context.Context, cmd string) cmdResult {
		switch {
		case strings.Contains(cmd, "curl -fsS"):
			return cmdResult{exitCode: 0}
		case strings.Contains(cmd, "STARTING_STEP"):
			mu.Lock()
			call++
			n := call
			mu.Unlock()
			if n == 1 {
				return cmdResult{stdout: "run1\n", blockCh: block1}
			}
			return cmdResult{stdout: "run2\n", blockCh: block2}
		case strings.Contains(cmd, "kill -TERM"):
			select {
			case <-block1:
			default:
				close(block1)
			}
			return cmdResult{}
		default:
			return cmdResult{}
		}
	})

	mgr := deploy.NewManager(store, sshFake, &fakeMounts{}, portMgr, nil)
	d1, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID})
	if err != nil {
		t.Fatalf("Start 1: %v", err)
	}
	running1 := waitForStatus(t, mgr, d1.DeployID, "running")
	port1ID := running1.ForwardedPorts[0].ID

	if _, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID, ReplaceExisting: false}); !errors.Is(err, deploy.ErrSessionBusy) {
		t.Fatalf("expected ErrSessionBusy, got %v", err)
	}

	d2, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID, ReplaceExisting: true})
	if err != nil {
		t.Fatalf("Start 2 with ReplaceExisting: %v", err)
	}
	waitForStatus(t, mgr, d2.DeployID, "running")

	got1, _ := mgr.Get(d1.DeployID)
	if got1.Status != "stopped" && got1.Status != "canceled" {
		t.Fatalf("expected d1 stopped/canceled, got %+v", got1)
	}
	foundUnfwd := false
	for _, id := range portMgr.unforwardedIDs() {
		if id == port1ID {
			foundUnfwd = true
		}
	}
	if !foundUnfwd {
		t.Fatalf("expected d1 owned port %q unforwarded, got %v", port1ID, portMgr.unforwardedIDs())
	}
}

func TestManagerSaveSnapshotRejectsConcurrentBusy(t *testing.T) {
	tpl := baseServiceTemplate("svc-snapbusy")
	tpl.Runtime.RequireDrive = false
	store := newTestStore(t, tpl)
	installBlock := make(chan struct{})
	saveBlock := make(chan struct{})
	serviceBlock := make(chan struct{})
	defer close(serviceBlock)

	sshFake := newFakeSSH(func(ctx context.Context, cmd string) cmdResult {
		switch {
		case strings.Contains(cmd, "torch.version.cuda"):
			return cmdResult{stdout: "py311-cu124\n"}
		case strings.Contains(cmd, "if [ -s ") && strings.Contains(cmd, ".tar.zst"):
			return cmdResult{stdout: "none\n"}
		case strings.Contains(cmd, "INSTALLING_STEP"):
			return cmdResult{stdout: "installing\n", blockCh: installBlock}
		case strings.Contains(cmd, "tar -C /"):
			return cmdResult{
				stdout:  "__COLAB_SNAPSHOT_PATH__=/content/drive/MyDrive/apps/svc-snapbusy/snapshots/env-py311-cu124.tar.zst\n",
				blockCh: saveBlock,
			}
		case strings.Contains(cmd, "curl -fsS"):
			return cmdResult{exitCode: 0}
		case strings.Contains(cmd, "STARTING_STEP"):
			return cmdResult{stdout: "started\n", blockCh: serviceBlock}
		default:
			return cmdResult{}
		}
	})

	mgr := deploy.NewManager(store, sshFake, &fakeMounts{}, newFakePorts(), nil)
	dep, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	waitForStatus(t, mgr, dep.DeployID, "installing")
	if _, err := mgr.SaveSnapshot(context.Background(), dep.DeployID); !errors.Is(err, deploy.ErrSnapshotBusy) {
		t.Fatalf("expected ErrSnapshotBusy during installing, got %v", err)
	}

	close(installBlock)
	waitForStatus(t, mgr, dep.DeployID, "running")

	errCh := make(chan error, 1)
	go func() {
		_, err := mgr.SaveSnapshot(context.Background(), dep.DeployID)
		errCh <- err
	}()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if d, ok := mgr.Get(dep.DeployID); ok && d.Phase == "saving_snapshot" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, err := mgr.SaveSnapshot(context.Background(), dep.DeployID); !errors.Is(err, deploy.ErrSnapshotBusy) {
		t.Fatalf("expected ErrSnapshotBusy during saving_snapshot, got %v", err)
	}
	close(saveBlock)
	if err := <-errCh; err != nil {
		t.Fatalf("first SaveSnapshot failed: %v", err)
	}
	got, _ := mgr.Get(dep.DeployID)
	if got.Phase != "running" || got.Status != "running" {
		t.Fatalf("expected phase/status restored to running, got %+v", got)
	}
}

func TestManagerDisconnectAndCleanupReleaseLockAndPorts(t *testing.T) {
	tpl := baseServiceTemplate("svc-cleanup")
	tpl.Runtime.RequireDrive = false
	tpl.Snapshot.Enabled = false
	store := newTestStore(t, tpl)
	portMgr := newFakePorts()
	serviceBlock := make(chan struct{})
	defer close(serviceBlock)

	sshFake := newFakeSSH(func(ctx context.Context, cmd string) cmdResult {
		switch {
		case strings.Contains(cmd, "curl -fsS"):
			return cmdResult{exitCode: 0}
		case strings.Contains(cmd, "STARTING_STEP"):
			return cmdResult{stdout: "running\n", blockCh: serviceBlock}
		default:
			return cmdResult{}
		}
	})

	mgr := deploy.NewManager(store, sshFake, &fakeMounts{}, portMgr, nil)
	d1, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID})
	if err != nil {
		t.Fatalf("Start d1: %v", err)
	}
	r1 := waitForStatus(t, mgr, d1.DeployID, "running")
	mgr.HandleSessionDisconnect("acc1", "sess1")
	got1 := waitForStatus(t, mgr, d1.DeployID, "failed")
	if got1.Error == "" {
		t.Fatalf("expected disconnect error message")
	}
	if ids := portMgr.unforwardedIDs(); len(ids) != 1 || ids[0] != r1.ForwardedPorts[0].ID {
		t.Fatalf("expected owned port %q unforwarded on disconnect, got %v", r1.ForwardedPorts[0].ID, ids)
	}

	d2, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID})
	if err != nil {
		t.Fatalf("Start d2 after disconnect: %v", err)
	}
	r2 := waitForStatus(t, mgr, d2.DeployID, "running")
	mgr.CleanupSession("acc1", "sess1")
	waitForStatus(t, mgr, d2.DeployID, "stopped")
	if ids := portMgr.unforwardedIDs(); len(ids) != 2 || ids[1] != r2.ForwardedPorts[0].ID {
		t.Fatalf("expected owned port %q unforwarded on cleanup, got %v", r2.ForwardedPorts[0].ID, ids)
	}
}

func TestManagerRejectsInvalidAndSecretInterpolatedParams(t *testing.T) {
	tpl := templates.Template{
		SchemaVersion: 1,
		ID:            "task-params",
		Name:          "Param Check",
		Params: []templates.TemplateParam{
			{Key: "API_KEY", Label: "API Key", Type: "secret", Required: true},
			{Key: "EPOCHS", Label: "Epochs", Type: "number", Default: 3},
		},
		Lifecycle: templates.LifecycleConfig{
			Workdir:     "/content",
			RunMode:     "task",
			StartScript: "echo $API_KEY $EPOCHS",
		},
	}
	store := newTestStore(t, tpl)
	mgr := deploy.NewManager(store, newFakeSSH(func(ctx context.Context, cmd string) cmdResult {
		return cmdResult{}
	}), &fakeMounts{}, newFakePorts(), nil)

	if _, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID}); !errors.Is(err, deploy.ErrInvalidParams) {
		t.Fatalf("expected ErrInvalidParams for missing required secret, got %v", err)
	}
	if _, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{
		TemplateID: tpl.ID,
		Params:     map[string]any{"API_KEY": "validsecret", "EPOCHS": "not-a-number"},
	}); !errors.Is(err, deploy.ErrInvalidParams) {
		t.Fatalf("expected ErrInvalidParams for wrong number type, got %v", err)
	}
	if _, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{
		TemplateID: tpl.ID,
		Params:     map[string]any{"API_KEY": "validsecret", "UNKNOWN": "x"},
	}); !errors.Is(err, deploy.ErrInvalidParams) {
		t.Fatalf("expected ErrInvalidParams for unknown param, got %v", err)
	}

	// Write raw template JSON directly to bypass templates.Store.Upsert validation.
	rawDir := t.TempDir()
	rawStore, err := templates.NewStore(rawDir)
	if err != nil {
		t.Fatalf("NewStore(rawDir): %v", err)
	}
	envSecretTpl := tpl
	envSecretTpl.ID = "task-secret-env"
	envSecretTpl.Env = map[string]string{"LEAK": "{{param.API_KEY}}"}
	envSecretJSON, _ := json.Marshal(envSecretTpl)
	if err := os.WriteFile(filepath.Join(rawDir, envSecretTpl.ID+".json"), envSecretJSON, 0o600); err != nil {
		t.Fatalf("WriteFile envSecretTpl: %v", err)
	}
	rawMgr := deploy.NewManager(rawStore, newFakeSSH(func(ctx context.Context, cmd string) cmdResult {
		return cmdResult{}
	}), &fakeMounts{}, newFakePorts(), nil)
	if _, err := rawMgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{
		TemplateID: envSecretTpl.ID,
		Params:     map[string]any{"API_KEY": "validsecret_env"},
	}); !errors.Is(err, deploy.ErrInvalidParams) {
		t.Fatalf("expected ErrInvalidParams for {{param.API_KEY}} in env, got %v", err)
	}

	scriptSecretTpl := tpl
	scriptSecretTpl.ID = "task-secret-script"
	scriptSecretTpl.Env = nil
	scriptSecretTpl.Lifecycle.StartScript = "echo {{param.API_KEY}}"
	scriptSecretJSON, _ := json.Marshal(scriptSecretTpl)
	if err := os.WriteFile(filepath.Join(rawDir, scriptSecretTpl.ID+".json"), scriptSecretJSON, 0o600); err != nil {
		t.Fatalf("WriteFile scriptSecretTpl: %v", err)
	}
	dep, err := rawMgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{
		TemplateID: scriptSecretTpl.ID,
		Params:     map[string]any{"API_KEY": "validsecret_script"},
	})
	if err != nil {
		t.Fatalf("expected async rejection for startScript interpolation, got err=%v", err)
	}
	failed := waitForStatus(t, rawMgr, dep.DeployID, "failed")
	if !strings.Contains(failed.Error, "cannot be interpolated") {
		t.Fatalf("expected interpolation error, got %+v", failed)
	}
	if strings.Contains(failed.Error, "validsecret_script") {
		t.Fatalf("error leaked secret value: %+v", failed)
	}
}

func TestManagerBuildEnvPreambleRejectsShellInjectionKeys(t *testing.T) {
	rawDir := t.TempDir()
	store, err := templates.NewStore(rawDir)
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	badKeys := []string{"FOO;id", "BAD-KEY", "1INVALID", "A B"}
	for i, badKey := range badKeys {
		tpl := templates.Template{
			SchemaVersion: 1,
			ID:            fmt.Sprintf("bad-env-%d", i),
			Name:          "Bad Env",
			Env:           map[string]string{badKey: "1"},
			Lifecycle: templates.LifecycleConfig{
				Workdir:     "/content",
				RunMode:     "task",
				StartScript: "echo hi",
			},
		}
		b, _ := json.Marshal(tpl)
		if err := os.WriteFile(filepath.Join(rawDir, tpl.ID+".json"), b, 0o600); err != nil {
			t.Fatalf("WriteFile: %v", err)
		}
		mgr := deploy.NewManager(store, newFakeSSH(func(ctx context.Context, cmd string) cmdResult {
			return cmdResult{}
		}), &fakeMounts{}, newFakePorts(), nil)
		if _, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID}); !errors.Is(err, deploy.ErrInvalidParams) {
			t.Fatalf("expected ErrInvalidParams for env key %q, got %v", badKey, err)
		}
	}
}

type disconnectOnForwardPorts struct {
	*fakePorts
	onForward func()
	once      sync.Once
}

func (p *disconnectOnForwardPorts) Forward(ctx context.Context, accountID, sessionName string, req ports.ForwardReq) (ports.ForwardRule, error) {
	rule, err := p.fakePorts.Forward(ctx, accountID, sessionName, req)
	p.once.Do(func() {
		if p.onForward != nil {
			p.onForward()
		}
	})
	return rule, err
}

func TestManagerTerminateSessionRedactsTrailingLogsAndNeverResurrects(t *testing.T) {
	tpl := baseServiceTemplate("svc-disconnect-race")
	tpl.Runtime.RequireDrive = false
	tpl.Snapshot.Enabled = false
	tpl.Params = []templates.TemplateParam{
		{Key: "HF_TOKEN", Label: "HF Token", Type: "secret", Required: true},
	}
	tpl.Ports = []templates.PortSpec{
		{RemotePort: 8188, LocalPort: 0, BindAddress: "127.0.0.1", Label: "App", Protocol: "http"},
		{RemotePort: 8189, LocalPort: 0, BindAddress: "127.0.0.1", Label: "Extra", Protocol: "http"},
	}
	store := newTestStore(t, tpl)
	events := &eventCollector{}
	secret := "hf_disconnect_secret_9999"
	serviceBlock := make(chan struct{})
	basePorts := newFakePorts()
	hookPorts := &disconnectOnForwardPorts{fakePorts: basePorts}

	sshFake := newFakeSSH(func(ctx context.Context, cmd string) cmdResult {
		switch {
		case strings.Contains(cmd, "curl -fsS"):
			return cmdResult{exitCode: 0}
		case strings.Contains(cmd, "STARTING_STEP"):
			return cmdResult{
				stdout:           "booting\n",
				afterCloseStdout: "trailing leak=" + secret + "\n",
				blockCh:          serviceBlock,
			}
		default:
			return cmdResult{}
		}
	})

	mgr := deploy.NewManager(store, sshFake, &fakeMounts{}, hookPorts, events.publish)
	discDone := make(chan struct{})
	hookPorts.onForward = func() {
		go func() {
			defer close(discDone)
			mgr.HandleSessionDisconnect("acc1", "sess1")
		}()
		// Give HandleSessionDisconnect a chance to cancel before forwardPorts continues.
		time.Sleep(30 * time.Millisecond)
	}

	dep, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{
		TemplateID: tpl.ID,
		Params:     map[string]any{"HF_TOKEN": secret},
	})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	<-discDone

	got, ok := mgr.Get(dep.DeployID)
	if !ok || got.Status != "failed" || got.Phase != "failed" {
		t.Fatalf("expected terminal failed status/phase after disconnect, got %+v", got)
	}
	if len(basePorts.List("acc1", "sess1").Forwards) != 0 {
		t.Fatalf("expected zero dangling forwards after disconnect, got %+v", basePorts.List("acc1", "sess1").Forwards)
	}
	if len(basePorts.reqs) > 1 {
		t.Fatalf("expected forwardPorts to stop after cancellation, got %d requests", len(basePorts.reqs))
	}
	sawFailed := false
	for _, ev := range events.snapshot() {
		if ev.eventType != "deployment_updated" {
			continue
		}
		if strings.Contains(ev.payload, `"status":"failed"`) {
			sawFailed = true
		} else if sawFailed {
			t.Fatalf("SSE emitted post-terminal event after failed: %s", ev.payload)
		}
	}
	if !sawFailed {
		t.Fatalf("expected failed SSE event")
	}

	logs, _, _, err := mgr.ReadLogs(dep.DeployID, 0)
	if err != nil {
		t.Fatalf("ReadLogs: %v", err)
	}
	if strings.Contains(string(logs), secret) {
		t.Fatalf("trailing log leaked secret after disconnect: %q", string(logs))
	}
	if !strings.Contains(string(logs), "***") {
		t.Fatalf("expected redacted marker in trailing log, got %q", string(logs))
	}
}

func TestManagerSaveSnapshotRejectsTerminalAndEarlyPhases(t *testing.T) {
	tpl := baseServiceTemplate("svc-snap-states")
	store := newTestStore(t, tpl)
	jobIDCh := make(chan string, 1)
	mounts := &fakeMounts{
		onStart: func(jobID, accountID, sessionName, mountPath string) {
			jobIDCh <- jobID
		},
	}
	mgr := deploy.NewManager(store, newFakeSSH(func(ctx context.Context, cmd string) cmdResult {
		return cmdResult{}
	}), mounts, newFakePorts(), nil)

	dep, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	<-jobIDCh
	waitForStatus(t, mgr, dep.DeployID, "awaiting_drive")

	if _, err := mgr.SaveSnapshot(context.Background(), dep.DeployID); !errors.Is(err, deploy.ErrSnapshotBusy) {
		t.Fatalf("expected ErrSnapshotBusy during awaiting_drive, got %v", err)
	}

	if err := mgr.Cancel(context.Background(), dep.DeployID); err != nil {
		t.Fatalf("Cancel: %v", err)
	}
	waitForStatus(t, mgr, dep.DeployID, "canceled")

	if _, err := mgr.SaveSnapshot(context.Background(), dep.DeployID); !errors.Is(err, deploy.ErrInvalidParams) {
		t.Fatalf("expected ErrInvalidParams on terminal deployment, got %v", err)
	}
	got, _ := mgr.Get(dep.DeployID)
	if got.Phase != "canceled" || got.Status != "canceled" {
		t.Fatalf("terminal deployment phase must remain canceled, got %+v", got)
	}
}

func TestManagerHealthcheckTimeoutMarksFailedNotCanceled(t *testing.T) {
	tpl := baseServiceTemplate("svc-hc-fail")
	tpl.Runtime.RequireDrive = false
	tpl.Snapshot.Enabled = false
	tpl.Healthcheck.TimeoutSec = 1
	tpl.Healthcheck.IntervalSec = 1
	store := newTestStore(t, tpl)
	serviceBlock := make(chan struct{})

	sshFake := newFakeSSH(func(ctx context.Context, cmd string) cmdResult {
		switch {
		case strings.Contains(cmd, "curl -fsS"):
			return cmdResult{exitCode: 7}
		case strings.Contains(cmd, "STARTING_STEP"):
			return cmdResult{stdout: "booting\n", blockCh: serviceBlock}
		case strings.Contains(cmd, "kill -TERM"):
			select {
			case <-serviceBlock:
			default:
				close(serviceBlock)
			}
			return cmdResult{}
		default:
			return cmdResult{}
		}
	})

	mgr := deploy.NewManager(store, sshFake, &fakeMounts{}, newFakePorts(), nil)
	dep, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	got := waitForStatus(t, mgr, dep.DeployID, "failed")
	if !strings.Contains(got.Error, "healthcheck") {
		t.Fatalf("expected healthcheck error, got %+v", got)
	}
}

func TestManagerSaveSnapshotConcurrentStdoutStderrRace(t *testing.T) {
	tpl := baseServiceTemplate("svc-snap-race")
	tpl.Runtime.RequireDrive = false
	store := newTestStore(t, tpl)
	serviceBlock := make(chan struct{})
	defer close(serviceBlock)
	wantPath := "/content/drive/MyDrive/apps/svc-snap-race/snapshots/env-py311-cu124.tar.zst"

	sshFake := newFakeSSH(func(ctx context.Context, cmd string) cmdResult {
		switch {
		case strings.Contains(cmd, "torch.version.cuda"):
			return cmdResult{stdout: "py311-cu124\n"}
		case strings.Contains(cmd, "if [ -s ") && strings.Contains(cmd, ".tar.zst"):
			return cmdResult{stdout: "none\n"}
		case strings.Contains(cmd, "INSTALLING_STEP"):
			return cmdResult{stdout: "installed\n"}
		case strings.Contains(cmd, "tar -C /"):
			return cmdResult{
				streamFn: func(sw, ew io.Writer) {
					var wg sync.WaitGroup
					wg.Add(2)
					go func() {
						defer wg.Done()
						for i := 0; i < 200; i++ {
							_, _ = fmt.Fprintf(sw, "stdout-line-%d\n", i)
						}
						_, _ = fmt.Fprintf(sw, "__COLAB_SNAPSHOT_PATH__=%s\n", wantPath)
					}()
					go func() {
						defer wg.Done()
						for i := 0; i < 200; i++ {
							_, _ = fmt.Fprintf(ew, "stderr-line-%d\n", i)
						}
					}()
					wg.Wait()
				},
			}
		case strings.Contains(cmd, "curl -fsS"):
			return cmdResult{exitCode: 0}
		case strings.Contains(cmd, "STARTING_STEP"):
			return cmdResult{stdout: "started\n", blockCh: serviceBlock}
		default:
			return cmdResult{}
		}
	})

	mgr := deploy.NewManager(store, sshFake, &fakeMounts{}, newFakePorts(), nil)
	dep, err := mgr.Start(context.Background(), "acc1", "sess1", deploy.DeployReq{TemplateID: tpl.ID})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	waitForStatus(t, mgr, dep.DeployID, "running")

	got, err := mgr.SaveSnapshot(context.Background(), dep.DeployID)
	if err != nil {
		t.Fatalf("SaveSnapshot: %v", err)
	}
	if got.SnapshotPath != wantPath {
		t.Fatalf("expected snapshotPath %q, got %q", wantPath, got.SnapshotPath)
	}
}
