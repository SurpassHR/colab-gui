package deploy

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/xmsthc/colab-gui/backend/internal/ports"
	"github.com/xmsthc/colab-gui/backend/internal/sshbus"
	"github.com/xmsthc/colab-gui/backend/internal/templates"
	"github.com/xmsthc/colab-gui/backend/internal/terminal"
)

const (
	defaultMountPath   = "/content/drive"
	pendingDriveMaxLen = 64
)

type driveEventResult struct {
	eventType string
	errMsg    string
}

type deployment struct {
	mu                  sync.Mutex
	deployID            string
	accountID           string
	sessionName         string
	tpl                 templates.Template
	vars                renderVars
	envPreamble         string
	phase               string
	status              string
	errMsg              string
	warnings            []string
	portErrors          []PortError
	snapshotUsed        bool
	snapshotFingerprint string
	snapshotPath        string
	mountJobID          string
	forwardedPorts      []ForwardedPort
	ownedForwardIDs     []string
	publicParams        map[string]any
	updatedAt           time.Time
	savingSnapshot      bool
	restored            bool
	runExited           bool
	serviceStarted      bool
	stopRequested       bool
	terminalTarget      string
	terminalErr         string
	redactor            *secretRedactor
	logs                *terminal.RingBuffer
	subs                map[chan []byte]struct{}
	ctx                 context.Context
	cancel              context.CancelFunc
	done                chan struct{}
	doneOnce            sync.Once
}

func (d *deployment) snapshotLocked() Deployment {
	warningsCopy := append([]string(nil), d.warnings...)
	portErrsCopy := append([]PortError(nil), d.portErrors...)
	portsCopy := make([]ForwardedPort, len(d.forwardedPorts))
	copy(portsCopy, d.forwardedPorts)
	var paramsCopy map[string]any
	if len(d.publicParams) > 0 {
		paramsCopy = make(map[string]any, len(d.publicParams))
		for k, v := range d.publicParams {
			paramsCopy[k] = v
		}
	}
	return Deployment{
		DeployID:            d.deployID,
		AccountID:           d.accountID,
		SessionName:         d.sessionName,
		TemplateID:          d.tpl.ID,
		TemplateName:        d.tpl.Name,
		RunMode:             d.tpl.Lifecycle.RunMode,
		Phase:               d.phase,
		Status:              d.status,
		Error:               d.errMsg,
		Warnings:            warningsCopy,
		PortErrors:          portErrsCopy,
		SnapshotEnabled:     d.tpl.Snapshot.Enabled,
		SnapshotUsed:        d.snapshotUsed,
		Restored:            d.restored,
		SnapshotFingerprint: d.snapshotFingerprint,
		SnapshotPath:        d.snapshotPath,
		MountJobID:          d.mountJobID,
		ForwardedPorts:      portsCopy,
		Params:              paramsCopy,
		UpdatedAt:           d.updatedAt.UTC().Format(time.RFC3339),
	}
}

func (d *deployment) appendLog(raw []byte) {
	if len(raw) == 0 {
		return
	}
	redacted := d.redactor.redactBytes(raw)
	if len(redacted) == 0 {
		return
	}
	d.mu.Lock()
	d.logs.Write(redacted)
	subs := make([]chan []byte, 0, len(d.subs))
	for ch := range d.subs {
		subs = append(subs, ch)
	}
	d.mu.Unlock()

	for _, ch := range subs {
		chunk := make([]byte, len(redacted))
		copy(chunk, redacted)
		select {
		case ch <- chunk:
		default:
		}
	}
}

func (d *deployment) appendLine(msg string) {
	if !strings.HasSuffix(msg, "\n") {
		msg += "\n"
	}
	d.appendLog([]byte(msg))
}

func isTerminalStatus(s string) bool {
	return s == "completed" || s == "failed" || s == "canceled" || s == "stopped"
}

func sessionKey(accountID, sessionName string) string {
	return accountID + "::" + sessionName
}

type Manager struct {
	tpls               *templates.Store
	ssh                SSHProvider
	mounts             MountController
	ports              PortController
	publish            func(eventType string, data any)
	mu                 sync.Mutex
	deployments        map[string]*deployment
	sessionActive      map[string]string
	mountWaiters       map[string]chan driveEventResult
	pendingDriveEvents map[string]driveEventResult
	pendingOrder       []string
	stateFile          string
	persistMu          sync.Mutex
}

func NewManager(
	tpls *templates.Store,
	ssh SSHProvider,
	mounts MountController,
	ports PortController,
	publish func(eventType string, data any),
) *Manager {
	if publish == nil {
		publish = func(string, any) {}
	}
	return &Manager{
		tpls:               tpls,
		ssh:                ssh,
		mounts:             mounts,
		ports:              ports,
		publish:            publish,
		deployments:        make(map[string]*deployment),
		sessionActive:      make(map[string]string),
		mountWaiters:       make(map[string]chan driveEventResult),
		pendingDriveEvents: make(map[string]driveEventResult),
	}
}

func newDeployID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return "dep-" + hex.EncodeToString(b)
}

func (m *Manager) publishSnapshot(snap Deployment) {
	m.publish("deployment_updated", snap)
	m.persist()
}

func (m *Manager) setState(d *deployment, phase, status, errMsg string) {
	d.mu.Lock()
	if isTerminalStatus(d.status) {
		d.mu.Unlock()
		return
	}
	d.phase = phase
	d.status = status
	if errMsg != "" || isTerminalStatus(status) {
		d.errMsg = errMsg
	}
	d.updatedAt = time.Now().UTC()
	snap := d.snapshotLocked()
	d.mu.Unlock()
	m.publishSnapshot(snap)
}

func (m *Manager) Start(ctx context.Context, accountID, sessionName string, req DeployReq) (Deployment, error) {
	if strings.TrimSpace(req.TemplateID) == "" {
		return Deployment{}, fmt.Errorf("%w: templateId is required", ErrInvalidParams)
	}
	tpl, err := m.tpls.Get(req.TemplateID)
	if err != nil {
		if errors.Is(err, templates.ErrNotFound) {
			return Deployment{}, ErrNotFound
		}
		return Deployment{}, err
	}
	if tpl.Lifecycle.RunMode == "" {
		tpl.Lifecycle.RunMode = "service"
	}
	if tpl.Lifecycle.Workdir == "" {
		tpl.Lifecycle.Workdir = "/content"
	}

	resolved, err := resolveParams(tpl, req.Params)
	if err != nil {
		return Deployment{}, err
	}

	mountPath := strings.TrimSpace(tpl.Runtime.MountPath)
	if mountPath == "" {
		mountPath = defaultMountPath
	}
	mountPath = strings.TrimRight(mountPath, "/")
	vars := renderVars{
		mountPath:    mountPath,
		driveRoot:    mountPath + "/MyDrive",
		sessionName:  sessionName,
		accountID:    accountID,
		templateID:   tpl.ID,
		publicParams: resolved.publicStrings,
		secretKeys:   resolved.secretKeys,
	}

	envPreamble, err := buildEnvPreamble(tpl.Env, resolved.publicStrings, resolved.secretEnv, vars)
	if err != nil {
		return Deployment{}, err
	}

	key := sessionKey(accountID, sessionName)
	for {
		m.mu.Lock()
		activeID, busy := m.sessionActive[key]
		if !busy {
			break
		}
		prev := m.deployments[activeID]
		m.mu.Unlock()

		if !req.ReplaceExisting {
			return Deployment{}, ErrSessionBusy
		}
		if prev != nil {
			_ = m.stopDeployment(ctx, prev, "stopped", "")
			select {
			case <-prev.done:
			case <-ctx.Done():
				return Deployment{}, ctx.Err()
			}
		}
	}

	dctx, cancel := context.WithCancel(context.Background())
	d := &deployment{
		deployID:     newDeployID(),
		accountID:    accountID,
		sessionName:  sessionName,
		tpl:          tpl,
		vars:         vars,
		envPreamble:  envPreamble,
		phase:        "pending",
		status:       "pending",
		publicParams: resolved.publicParams,
		updatedAt:    time.Now().UTC(),
		redactor:     newSecretRedactor(resolved.secretValues),
		logs:         terminal.NewRingBuffer(terminal.DefaultRingBufferSize),
		subs:         make(map[chan []byte]struct{}),
		ctx:          dctx,
		cancel:       cancel,
		done:         make(chan struct{}),
	}
	m.deployments[d.deployID] = d
	m.sessionActive[key] = d.deployID
	snap := d.snapshotLocked()
	m.mu.Unlock()

	m.publishSnapshot(snap)
	go m.runDeployment(d, tpl, vars, envPreamble, req.SkipSnapshot)
	return snap, nil
}

func (m *Manager) List(accountID, sessionName string) []Deployment {
	m.mu.Lock()
	list := make([]*deployment, 0, len(m.deployments))
	for _, d := range m.deployments {
		if accountID != "" && d.accountID != accountID {
			continue
		}
		if sessionName != "" && d.sessionName != sessionName {
			continue
		}
		list = append(list, d)
	}
	m.mu.Unlock()

	out := make([]Deployment, 0, len(list))
	for _, d := range list {
		d.mu.Lock()
		out = append(out, d.snapshotLocked())
		d.mu.Unlock()
	}
	return out
}

func (m *Manager) Get(deployID string) (Deployment, bool) {
	m.mu.Lock()
	d, ok := m.deployments[deployID]
	m.mu.Unlock()
	if !ok {
		return Deployment{}, false
	}
	d.mu.Lock()
	snap := d.snapshotLocked()
	d.mu.Unlock()
	return snap, true
}

func (m *Manager) ReadLogs(deployID string, offset uint64) ([]byte, uint64, string, error) {
	m.mu.Lock()
	d, ok := m.deployments[deployID]
	m.mu.Unlock()
	if !ok {
		return nil, 0, "", ErrNotFound
	}
	d.mu.Lock()
	data, next := d.logs.ReadFrom(offset)
	status := d.status
	d.mu.Unlock()
	return data, next, status, nil
}

func (m *Manager) Attach(deployID string) ([]byte, <-chan []byte, func(), error) {
	m.mu.Lock()
	d, ok := m.deployments[deployID]
	m.mu.Unlock()
	if !ok {
		return nil, nil, nil, ErrNotFound
	}
	ch := make(chan []byte, 128)
	d.mu.Lock()
	snapshot := d.logs.Bytes()
	d.subs[ch] = struct{}{}
	d.mu.Unlock()

	var once sync.Once
	detach := func() {
		once.Do(func() {
			d.mu.Lock()
			delete(d.subs, ch)
			d.mu.Unlock()
			close(ch)
		})
	}
	return snapshot, ch, detach, nil
}

func (m *Manager) Cancel(ctx context.Context, deployID string) error {
	m.mu.Lock()
	d, ok := m.deployments[deployID]
	m.mu.Unlock()
	if !ok {
		return ErrNotFound
	}
	if err := m.stopDeployment(ctx, d, "", ""); err != nil {
		return err
	}
	select {
	case <-d.done:
	case <-ctx.Done():
		return ctx.Err()
	}
	return nil
}

func (m *Manager) stopDeployment(ctx context.Context, d *deployment, targetStatus, errMsg string) error {
	d.mu.Lock()
	if isTerminalStatus(d.status) {
		d.mu.Unlock()
		return nil
	}
	d.stopRequested = true
	if targetStatus != "" {
		d.terminalTarget = targetStatus
	} else if d.status == "running" {
		d.terminalTarget = "stopped"
	} else {
		d.terminalTarget = "canceled"
	}
	if errMsg != "" {
		d.terminalErr = errMsg
	}
	shouldStopRemote := d.serviceStarted
	tpl := d.tpl
	vars := d.vars
	envPreamble := d.envPreamble
	accountID := d.accountID
	sessionName := d.sessionName
	deployID := d.deployID
	cancel := d.cancel
	d.mu.Unlock()

	if shouldStopRemote && m.ssh != nil {
		stopCtx, stopCancel := context.WithTimeout(context.Background(), 10*time.Second)
		if ctx != nil && ctx.Err() == nil {
			go func() {
				select {
				case <-ctx.Done():
					stopCancel()
				case <-stopCtx.Done():
				}
			}()
		}
		if client, err := m.ssh.GetClient(stopCtx, accountID, sessionName); err == nil {
			_ = stopRemoteService(stopCtx, client, deployID, tpl, envPreamble, vars)
		}
		stopCancel()
	}
	cancel()
	return nil
}

func (m *Manager) HandleDriveEvent(eventType string, data map[string]string) {
	if eventType != "drive_mounted" && eventType != "drive_mount_failed" {
		return
	}
	jobID := data["mountJobId"]
	if jobID == "" {
		return
	}
	res := driveEventResult{
		eventType: eventType,
		errMsg:    data["error"],
	}

	m.mu.Lock()
	if ch, ok := m.mountWaiters[jobID]; ok {
		delete(m.mountWaiters, jobID)
		m.mu.Unlock()
		ch <- res
		return
	}
	// Buffer early events emitted synchronously before StartMount returns jobID.
	if _, exists := m.pendingDriveEvents[jobID]; !exists {
		m.pendingOrder = append(m.pendingOrder, jobID)
	}
	m.pendingDriveEvents[jobID] = res
	for len(m.pendingOrder) > pendingDriveMaxLen {
		oldest := m.pendingOrder[0]
		m.pendingOrder = m.pendingOrder[1:]
		delete(m.pendingDriveEvents, oldest)
	}
	m.mu.Unlock()
}

func (m *Manager) registerDriveWaiter(jobID string) (<-chan driveEventResult, func()) {
	ch := make(chan driveEventResult, 1)
	m.mu.Lock()
	if res, ok := m.pendingDriveEvents[jobID]; ok {
		delete(m.pendingDriveEvents, jobID)
		m.mu.Unlock()
		ch <- res
		return ch, func() {}
	}
	m.mountWaiters[jobID] = ch
	m.mu.Unlock()

	cleanup := func() {
		m.mu.Lock()
		if cur, ok := m.mountWaiters[jobID]; ok && cur == ch {
			delete(m.mountWaiters, jobID)
		}
		m.mu.Unlock()
	}
	return ch, cleanup
}

func (m *Manager) HandleSessionDisconnect(accountID, sessionName string) {
	m.terminateSession(accountID, sessionName, "failed", "SSH session disconnected")
}

func (m *Manager) CleanupSession(accountID, sessionName string) {
	m.terminateSession(accountID, sessionName, "stopped", "")
}

func (m *Manager) terminateSession(accountID, sessionName, targetStatus, errMsg string) {
	m.mu.Lock()
	var targets []*deployment
	for _, d := range m.deployments {
		if d.accountID == accountID && d.sessionName == sessionName {
			d.mu.Lock()
			active := !isTerminalStatus(d.status)
			d.mu.Unlock()
			if active {
				targets = append(targets, d)
			}
		}
	}
	m.mu.Unlock()

	for _, d := range targets {
		d.mu.Lock()
		if !isTerminalStatus(d.status) {
			d.stopRequested = true
			d.terminalTarget = targetStatus
			d.terminalErr = errMsg
		}
		cancel := d.cancel
		d.mu.Unlock()
		cancel()
		// Wait for runDeployment to finish so secrets stay redacted during trailing
		// writes and sessionActive is not freed while the old goroutine is still active.
		<-d.done
	}
}

func (m *Manager) SaveSnapshot(ctx context.Context, deployID string) (Deployment, error) {
	m.mu.Lock()
	d, ok := m.deployments[deployID]
	m.mu.Unlock()
	if !ok {
		return Deployment{}, ErrNotFound
	}
	if m.tpls != nil {
		if latest, err := m.tpls.Get(d.tpl.ID); err == nil {
			if latest.Lifecycle.RunMode == "" {
				latest.Lifecycle.RunMode = "service"
			}
			if latest.Lifecycle.Workdir == "" {
				latest.Lifecycle.Workdir = "/content"
			}
			d.mu.Lock()
			d.tpl = latest
			d.mu.Unlock()
		}
	}

	d.mu.Lock()
	if d.savingSnapshot || d.phase == "saving_snapshot" || d.phase == "installing" || d.phase == "restoring_snapshot" {
		d.mu.Unlock()
		return Deployment{}, ErrSnapshotBusy
	}
	if !d.restored {
		if isTerminalStatus(d.status) {
			status := d.status
			d.mu.Unlock()
			return Deployment{}, fmt.Errorf("%w: cannot save snapshot while deployment is %s", ErrInvalidParams, status)
		}
		if d.phase != "running" || d.status != "running" {
			d.mu.Unlock()
			return Deployment{}, ErrSnapshotBusy
		}
	}
	if !d.tpl.Snapshot.Enabled || len(d.tpl.Snapshot.Paths) == 0 || strings.TrimSpace(d.tpl.Snapshot.ArchiveDir) == "" {
		tplID := d.tpl.ID
		d.mu.Unlock()
		return Deployment{}, fmt.Errorf("%w: snapshot is not enabled for template %s", ErrInvalidParams, tplID)
	}
	prevPhase := d.phase
	d.savingSnapshot = true
	d.phase = "saving_snapshot"
	d.updatedAt = time.Now().UTC()
	snap := d.snapshotLocked()
	accountID := d.accountID
	sessionName := d.sessionName
	depCtx := d.ctx
	d.mu.Unlock()
	m.publishSnapshot(snap)

	snapCtx, snapCancel := context.WithCancel(ctx)
	go func() {
		select {
		case <-depCtx.Done():
			snapCancel()
		case <-snapCtx.Done():
		}
	}()
	defer snapCancel()

	defer func() {
		d.mu.Lock()
		d.savingSnapshot = false
		if d.runExited {
			d.redactor.clear()
		}
		var updated Deployment
		changed := false
		if d.phase == "saving_snapshot" && (d.restored || !isTerminalStatus(d.status)) {
			d.phase = prevPhase
			d.updatedAt = time.Now().UTC()
			updated = d.snapshotLocked()
			changed = true
		}
		d.mu.Unlock()
		if changed {
			m.publishSnapshot(updated)
		}
	}()

	client, err := m.ssh.GetClient(snapCtx, accountID, sessionName)
	if err != nil {
		d.appendLine(fmt.Sprintf("[snapshot] failed to get SSH client: %v", err))
		d.mu.Lock()
		out := d.snapshotLocked()
		d.mu.Unlock()
		return out, err
	}

	if err := m.runSaveSnapshot(snapCtx, d, client); err != nil {
		d.appendLine(fmt.Sprintf("[snapshot] save failed: %v", err))
		d.mu.Lock()
		out := d.snapshotLocked()
		d.mu.Unlock()
		return out, err
	}

	d.mu.Lock()
	out := d.snapshotLocked()
	d.mu.Unlock()
	return out, nil
}

func (m *Manager) runSaveSnapshot(ctx context.Context, d *deployment, client sshbus.Client) error {
	d.mu.Lock()
	tpl := d.tpl
	vars := d.vars
	fingerprint := d.snapshotFingerprint
	d.mu.Unlock()

	if fingerprint == "" {
		fingerprint = probeFingerprint(ctx, client, tpl, vars)
		d.mu.Lock()
		d.snapshotFingerprint = fingerprint
		d.updatedAt = time.Now().UTC()
		snap := d.snapshotLocked()
		d.mu.Unlock()
		m.publishSnapshot(snap)
	}

	archiveDir, err := renderString(tpl.Snapshot.ArchiveDir, vars)
	if err != nil {
		return err
	}
	prefix := tpl.Snapshot.ArchivePrefix
	if prefix == "" {
		prefix = "env"
	}
	renderedPaths := make([]string, 0, len(tpl.Snapshot.Paths))
	for _, p := range tpl.Snapshot.Paths {
		rp, err := renderString(p, vars)
		if err != nil {
			return err
		}
		renderedPaths = append(renderedPaths, rp)
	}
	renderedExcludes := make([]string, 0, len(tpl.Snapshot.Excludes))
	for _, ex := range tpl.Snapshot.Excludes {
		rex, err := renderString(ex, vars)
		if err != nil {
			return err
		}
		renderedExcludes = append(renderedExcludes, rex)
	}

	script, zstTarget, _ := buildSaveSnapshotScript(archiveDir, prefix, fingerprint, renderedPaths, renderedExcludes)
	d.appendLine(fmt.Sprintf("[snapshot] saving environment snapshot (%s)...", fingerprint))

	var savedPath string
	var outMu sync.Mutex
	var outBuf strings.Builder
	err = runStream(ctx, client, script, func(chunk []byte) {
		outMu.Lock()
		outBuf.Write(chunk)
		outMu.Unlock()
		d.appendLog(chunk)
	})
	if err != nil {
		return err
	}
	for _, line := range strings.Split(outBuf.String(), "\n") {
		if idx := strings.Index(line, snapshotPathMarker); idx >= 0 {
			savedPath = strings.TrimSpace(line[idx+len(snapshotPathMarker):])
		}
	}
	if savedPath == "" {
		savedPath = zstTarget
	}

	d.mu.Lock()
	d.snapshotPath = savedPath
	d.updatedAt = time.Now().UTC()
	snap := d.snapshotLocked()
	d.mu.Unlock()
	m.publishSnapshot(snap)
	d.appendLine(fmt.Sprintf("[snapshot] saved to %s", savedPath))
	return nil
}

func (m *Manager) forwardPorts(d *deployment, portSpecs []templates.PortSpec) {
	if m.ports == nil || len(portSpecs) == 0 {
		return
	}
	for _, ps := range portSpecs {
		if d.ctx.Err() != nil {
			return
		}
		d.mu.Lock()
		terminated := isTerminalStatus(d.status) || d.stopRequested
		d.mu.Unlock()
		if terminated {
			return
		}

		existing := m.ports.List(d.accountID, d.sessionName)
		existingIDs := make(map[string]bool, len(existing.Forwards))
		for _, r := range existing.Forwards {
			existingIDs[r.ID] = true
		}

		label := ps.Label
		if label == "" {
			label = fmt.Sprintf("port-%d", ps.RemotePort)
		}
		proto := ps.Protocol
		if proto == "" {
			proto = "http"
		}
		rule, err := m.ports.Forward(d.ctx, d.accountID, d.sessionName, ports.ForwardReq{
			RemotePort:    ps.RemotePort,
			LocalPort:     ps.LocalPort,
			BindAddress:   ps.BindAddress,
			Label:         label,
			ReuseExisting: true,
		})
		if err != nil {
			d.mu.Lock()
			terminated = isTerminalStatus(d.status) || d.stopRequested
			d.mu.Unlock()
			if d.ctx.Err() != nil || terminated {
				return
			}
			warn := fmt.Sprintf("port %d forward failed: %v", ps.RemotePort, err)
			d.appendLine("[ports] warning: " + warn)
			d.mu.Lock()
			d.warnings = append(d.warnings, warn)
			d.portErrors = append(d.portErrors, PortError{
				RemotePort: ps.RemotePort,
				Label:      label,
				Error:      err.Error(),
			})
			d.updatedAt = time.Now().UTC()
			snap := d.snapshotLocked()
			d.mu.Unlock()
			m.publishSnapshot(snap)
			continue
		}

		owned := !existingIDs[rule.ID]
		host := rule.BindAddress
		if host == "" || host == "0.0.0.0" {
			host = "127.0.0.1"
		}
		fp := ForwardedPort{
			ID:          rule.ID,
			RemotePort:  rule.RemotePort,
			LocalPort:   rule.LocalPort,
			BindAddress: rule.BindAddress,
			Label:       rule.Label,
			Protocol:    proto,
			LocalURL:    fmt.Sprintf("%s://%s:%d", proto, host, rule.LocalPort),
			Owned:       owned,
		}
		d.mu.Lock()
		if d.ctx.Err() != nil || isTerminalStatus(d.status) || d.stopRequested {
			d.mu.Unlock()
			if owned {
				_ = m.ports.Unforward(rule.ID)
			}
			return
		}
		d.forwardedPorts = append(d.forwardedPorts, fp)
		if owned {
			d.ownedForwardIDs = append(d.ownedForwardIDs, rule.ID)
		}
		d.updatedAt = time.Now().UTC()
		snap := d.snapshotLocked()
		d.mu.Unlock()
		m.publishSnapshot(snap)
	}
}

func (m *Manager) unforwardOwnedPorts(d *deployment) {
	if m.ports == nil {
		return
	}
	d.mu.Lock()
	ids := append([]string(nil), d.ownedForwardIDs...)
	d.ownedForwardIDs = nil
	d.mu.Unlock()
	for _, id := range ids {
		_ = m.ports.Unforward(id)
	}
}

func (m *Manager) finalize(d *deployment, status, errMsg string) {
	m.unforwardOwnedPorts(d)

	var snap Deployment
	var changed bool
	d.mu.Lock()
	if !isTerminalStatus(d.status) {
		if d.terminalTarget != "" {
			status = d.terminalTarget
			if d.terminalErr != "" {
				errMsg = d.terminalErr
			}
		}
		d.phase = status
		d.status = status
		d.errMsg = errMsg
		d.envPreamble = ""
		d.updatedAt = time.Now().UTC()
		snap = d.snapshotLocked()
		changed = true
	}
	d.runExited = true
	if !d.savingSnapshot {
		d.redactor.clear()
	}
	d.mu.Unlock()

	if changed {
		key := sessionKey(d.accountID, d.sessionName)
		m.mu.Lock()
		if m.sessionActive[key] == d.deployID {
			delete(m.sessionActive, key)
		}
		m.mu.Unlock()
		m.publishSnapshot(snap)
	}
	d.doneOnce.Do(func() { close(d.done) })
}

func (m *Manager) runDeployment(d *deployment, tpl templates.Template, vars renderVars, envPreamble string, skipSnapshot bool) {
	driveMounted := false

	failOrCancel := func(err error) {
		if d.ctx.Err() != nil {
			d.mu.Lock()
			target := d.terminalTarget
			errMsg := d.terminalErr
			d.mu.Unlock()
			if target == "" {
				target = "canceled"
			}
			m.finalize(d, target, errMsg)
			return
		}
		msg := ""
		if err != nil {
			msg = d.redactor.redact(err.Error())
		}
		if msg != "" {
			d.appendLine("[deploy] error: " + msg)
		}
		m.finalize(d, "failed", msg)
	}

	if tpl.Runtime.RequireDrive {
		m.setState(d, "awaiting_drive", "awaiting_drive", "")
		if m.mounts == nil {
			failOrCancel(errors.New("drive mount controller not configured"))
			return
		}
		d.appendLine(fmt.Sprintf("[drive] ensuring Google Drive is mounted at %s...", vars.mountPath))
		jobID, err := m.mounts.StartMount(d.ctx, d.accountID, d.sessionName, vars.mountPath)
		if err != nil {
			failOrCancel(fmt.Errorf("start drive mount: %w", err))
			return
		}
		d.mu.Lock()
		d.mountJobID = jobID
		d.updatedAt = time.Now().UTC()
		snap := d.snapshotLocked()
		d.mu.Unlock()
		m.publishSnapshot(snap)

		waitCh, cleanup := m.registerDriveWaiter(jobID)
		defer cleanup()

		select {
		case ev := <-waitCh:
			if ev.eventType == "drive_mount_failed" {
				if strings.EqualFold(strings.TrimSpace(ev.errMsg), "canceled") {
					d.appendLine("[drive] mount canceled")
					m.finalize(d, "canceled", "drive mount canceled")
					return
				}
				msg := ev.errMsg
				if msg == "" {
					msg = "drive mount failed"
				}
				failOrCancel(errors.New(msg))
				return
			}
			driveMounted = true
			d.appendLine("[drive] mounted successfully")
		case <-d.ctx.Done():
			m.finalize(d, "canceled", "")
			return
		}
	}

	if d.ctx.Err() != nil {
		failOrCancel(d.ctx.Err())
		return
	}

	baseClient, err := m.ssh.GetClient(d.ctx, d.accountID, d.sessionName)
	if err != nil {
		failOrCancel(fmt.Errorf("ssh connect: %w", err))
		return
	}
	client := newResilientClient(d.ctx, m.ssh, d.accountID, d.sessionName, baseClient)

	snapshotUsed := false
	installed := false
	if tpl.Snapshot.Enabled && !skipSnapshot && strings.TrimSpace(tpl.Snapshot.ArchiveDir) != "" {
		archiveDir, err := renderString(tpl.Snapshot.ArchiveDir, vars)
		if err != nil {
			failOrCancel(err)
			return
		}
		prefix := tpl.Snapshot.ArchivePrefix
		if prefix == "" {
			prefix = "env"
		}
		fp := probeFingerprint(d.ctx, client, tpl, vars)
		d.mu.Lock()
		d.snapshotFingerprint = fp
		d.updatedAt = time.Now().UTC()
		snap := d.snapshotLocked()
		d.mu.Unlock()
		m.publishSnapshot(snap)

		snapPath, format, found, err := findSnapshot(d.ctx, client, archiveDir, prefix, fp)
		if err != nil && d.ctx.Err() != nil {
			failOrCancel(d.ctx.Err())
			return
		}
		if found {
			m.setState(d, "restoring_snapshot", "restoring_snapshot", "")
			d.appendLine(fmt.Sprintf("[snapshot] restoring %s...", snapPath))
			restoreScript := buildRestoreSnapshotScript(snapPath, format)
			if err := runStreamResilient(d.ctx, client, restoreScript, d.appendLog); err != nil {
				if d.ctx.Err() != nil {
					failOrCancel(d.ctx.Err())
					return
				}
				warn := fmt.Sprintf("snapshot restore failed, falling back to install: %v", err)
				d.appendLine("[snapshot] warning: " + warn)
				d.mu.Lock()
				d.warnings = append(d.warnings, warn)
				d.updatedAt = time.Now().UTC()
				snap := d.snapshotLocked()
				d.mu.Unlock()
				m.publishSnapshot(snap)
			} else {
				snapshotUsed = true
				d.mu.Lock()
				d.snapshotUsed = true
				d.snapshotPath = snapPath
				d.updatedAt = time.Now().UTC()
				snap := d.snapshotLocked()
				d.mu.Unlock()
				m.publishSnapshot(snap)
				d.appendLine("[snapshot] restore completed")
			}
		}
	}

	if !snapshotUsed && strings.TrimSpace(tpl.Lifecycle.InstallScript) != "" {
		m.setState(d, "installing", "installing", "")
		renderedInstall, err := renderString(tpl.Lifecycle.InstallScript, vars)
		if err != nil {
			failOrCancel(err)
			return
		}
		installCmd := buildTaskStartScript("", envPreamble, renderedInstall)
		if err := runStreamResilient(d.ctx, client, installCmd, d.appendLog); err != nil {
			failOrCancel(fmt.Errorf("install script failed: %w", err))
			return
		}
		installed = true
	}

	if installed && tpl.Snapshot.Enabled && tpl.Snapshot.AutoSaveOnFirstInstall && driveMounted && len(tpl.Snapshot.Paths) > 0 && strings.TrimSpace(tpl.Snapshot.ArchiveDir) != "" {
		d.mu.Lock()
		d.savingSnapshot = true
		d.mu.Unlock()
		m.setState(d, "saving_snapshot", "saving_snapshot", "")
		if err := m.runSaveSnapshot(d.ctx, d, client); err != nil {
			if d.ctx.Err() != nil {
				d.mu.Lock()
				d.savingSnapshot = false
				d.mu.Unlock()
				failOrCancel(d.ctx.Err())
				return
			}
			warn := fmt.Sprintf("auto-save snapshot failed: %v", err)
			d.appendLine("[snapshot] warning: " + warn)
			d.mu.Lock()
			d.warnings = append(d.warnings, warn)
			d.updatedAt = time.Now().UTC()
			snap := d.snapshotLocked()
			d.mu.Unlock()
			m.publishSnapshot(snap)
		}
		d.mu.Lock()
		d.savingSnapshot = false
		d.mu.Unlock()
	}

	if len(tpl.Drive.EnsureDirs) > 0 || len(tpl.Drive.Symlinks) > 0 || len(tpl.Drive.Files) > 0 {
		if d.ctx.Err() != nil {
			failOrCancel(d.ctx.Err())
			return
		}
		m.setState(d, "linking", "linking", "")
		linkScript, err := buildLinkScript(tpl, vars)
		if err != nil {
			failOrCancel(err)
			return
		}
		if err := runStreamResilient(d.ctx, client, linkScript, d.appendLog); err != nil {
			failOrCancel(fmt.Errorf("linking step failed: %w", err))
			return
		}
	}

	if d.ctx.Err() != nil {
		failOrCancel(d.ctx.Err())
		return
	}

	workdir, err := renderString(tpl.Lifecycle.Workdir, vars)
	if err != nil {
		failOrCancel(err)
		return
	}
	renderedStart, err := renderString(tpl.Lifecycle.StartScript, vars)
	if err != nil {
		failOrCancel(err)
		return
	}

	if tpl.Lifecycle.RunMode == "task" {
		m.setState(d, "starting", "starting", "")
		m.forwardPorts(d, tpl.Ports)
		if d.ctx.Err() != nil {
			failOrCancel(d.ctx.Err())
			return
		}
		taskScript := buildTaskStartScript(workdir, envPreamble, renderedStart)
		if err := runStream(d.ctx, client, taskScript, d.appendLog); err != nil {
			failOrCancel(fmt.Errorf("task exited with error: %w", err))
			return
		}
		m.finalize(d, "completed", "")
		return
	}

	m.setState(d, "starting", "starting", "")
	serviceScript := buildServiceStartScript(d.deployID, workdir, envPreamble, renderedStart)
	d.mu.Lock()
	d.serviceStarted = true
	d.mu.Unlock()

	serviceDone := make(chan error, 1)
	go func() {
		var offset atomic.Int64
		emit := func(chunk []byte) {
			offset.Add(int64(len(chunk)))
			d.appendLog(chunk)
		}
		err := runStream(d.ctx, client, serviceScript, emit)
		for attempt := 0; err != nil && d.ctx.Err() == nil && isConnectionError(err) && attempt < len(retryBackoffs); attempt++ {
			d.appendLine(fmt.Sprintf("[deploy] SSH connection lost while streaming service logs (%v), reconnecting in %s (%d/%d)...", err, retryBackoffs[attempt], attempt+1, len(retryBackoffs)+1))
			timer := time.NewTimer(retryBackoffs[attempt])
			select {
			case <-timer.C:
			case <-d.ctx.Done():
				timer.Stop()
				serviceDone <- d.ctx.Err()
				return
			}
			resumeScript := buildResumeServiceScript(d.deployID, offset.Load())
			err = runStream(d.ctx, client, resumeScript, emit)
		}
		serviceDone <- err
	}()

	if tpl.Healthcheck.Type != "" && tpl.Healthcheck.Type != "none" {
		m.setState(d, "waiting_ready", "waiting_ready", "")
		hcCtx, hcCancel := context.WithCancel(d.ctx)
		hcDone := make(chan error, 1)
		go func() {
			hcDone <- runHealthcheck(hcCtx, client, tpl.Healthcheck, vars)
		}()

		select {
		case err := <-serviceDone:
			hcCancel()
			<-hcDone
			if d.ctx.Err() != nil {
				failOrCancel(d.ctx.Err())
				return
			}
			if err == nil {
				m.finalize(d, "stopped", "")
				return
			}
			failOrCancel(fmt.Errorf("service exited before becoming ready: %w", err))
			return
		case err := <-hcDone:
			hcCancel()
			if err != nil {
				if d.ctx.Err() != nil {
					<-serviceDone
					failOrCancel(d.ctx.Err())
					return
				}
				hcErr := fmt.Errorf("service failed healthcheck: %w", err)
				_ = m.stopDeployment(context.Background(), d, "failed", hcErr.Error())
				<-serviceDone
				m.finalize(d, "failed", hcErr.Error())
				return
			}
		}
	}

	if d.ctx.Err() != nil {
		<-serviceDone
		failOrCancel(d.ctx.Err())
		return
	}

	if len(tpl.Ports) > 0 {
		m.setState(d, "forwarding_ports", "forwarding_ports", "")
		m.forwardPorts(d, tpl.Ports)
	}

	if d.ctx.Err() != nil {
		<-serviceDone
		failOrCancel(d.ctx.Err())
		return
	}

	m.setState(d, "running", "running", "")

	err = <-serviceDone
	d.mu.Lock()
	stopReq := d.stopRequested
	target := d.terminalTarget
	termErr := d.terminalErr
	d.mu.Unlock()
	if stopReq || d.ctx.Err() != nil {
		if target == "" {
			target = "stopped"
		}
		m.finalize(d, target, termErr)
		return
	}
	if err != nil {
		failOrCancel(fmt.Errorf("service exited unexpectedly: %w", err))
		return
	}
	m.finalize(d, "stopped", "")
}
