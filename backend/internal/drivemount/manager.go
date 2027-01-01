package drivemount

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/creack/pty"
	"github.com/xmsthc/colab-gui/backend/internal/colab"
	"github.com/xmsthc/colab-gui/backend/internal/config"
)

const (
	DefaultTimeout      = 600 * time.Second
	mountHistoryTTL     = 10 * time.Minute
	mountHistoryMaxSize = 64
)

var urlRe = regexp.MustCompile(`https://[^\s"'<>]+`)

type Event struct {
	Type string `json:"type"`
	Data any    `json:"data"`
}

type Publisher func(Event)

type MountStatus struct {
	MountJobID     string   `json:"mountJobId"`
	AccountID      string   `json:"accountId"`
	SessionName    string   `json:"sessionName"`
	MountPath      string   `json:"mountPath"`
	Status         string   `json:"status"` // starting | awaiting_auth | mounting | mounted | failed | canceled
	AlreadyMounted bool     `json:"alreadyMounted,omitempty"`
	AuthURL        string   `json:"authUrl,omitempty"`
	Email          string   `json:"email,omitempty"`
	Error          string   `json:"error,omitempty"`
	Logs           []string `json:"logs,omitempty"`
	UpdatedAt      string   `json:"updatedAt"`
}

type historyEntry struct {
	status    MountStatus
	updatedAt time.Time
}

type job struct {
	id          string
	accountID   string
	sessionName string
	mountPath   string
	email       string
	status      string
	authURL     string
	errMsg      string
	logs        []string
	updatedAt   time.Time
	canceled    bool
	ptmx        *os.File
	cmd         *exec.Cmd
	cancel      context.CancelFunc
	mu          sync.Mutex
	closed      bool
}

func (j *job) snapshotLocked() MountStatus {
	logsCopy := append([]string(nil), j.logs...)
	return MountStatus{
		MountJobID:  j.id,
		AccountID:   j.accountID,
		SessionName: j.sessionName,
		MountPath:   j.mountPath,
		Status:      j.status,
		AuthURL:     j.authURL,
		Email:       j.email,
		Error:       j.errMsg,
		Logs:        logsCopy,
		UpdatedAt:   j.updatedAt.UTC().Format(time.RFC3339),
	}
}

type VerifyFunc func(ctx context.Context, accountID, sessionName, mountPath string) error

type Manager struct {
	runner  *colab.Runner
	store   *config.Store
	publish Publisher
	timeout time.Duration
	verify  VerifyFunc
	mu      sync.Mutex
	jobs    map[string]*job
	history map[string]historyEntry
}

func (m *Manager) SetVerifier(fn VerifyFunc) {
	m.mu.Lock()
	m.verify = fn
	m.mu.Unlock()
}

func NewManager(runner *colab.Runner, store *config.Store, publish Publisher) *Manager {
	if publish == nil {
		publish = func(Event) {}
	}
	return &Manager{
		runner:  runner,
		store:   store,
		publish: publish,
		timeout: DefaultTimeout,
		jobs:    make(map[string]*job),
		history: make(map[string]historyEntry),
	}
}

func (m *Manager) recordHistoryLocked(st MountStatus, now time.Time) {
	if m.history == nil {
		m.history = make(map[string]historyEntry)
	}
	for id, entry := range m.history {
		if now.Sub(entry.updatedAt) > mountHistoryTTL {
			delete(m.history, id)
		}
	}
	m.history[st.MountJobID] = historyEntry{status: st, updatedAt: now}
	for len(m.history) > mountHistoryMaxSize {
		var oldestID string
		var oldestAt time.Time
		for id, entry := range m.history {
			if oldestID == "" || entry.updatedAt.Before(oldestAt) {
				oldestID = id
				oldestAt = entry.updatedAt
			}
		}
		if oldestID == "" {
			break
		}
		delete(m.history, oldestID)
	}
}

func (m *Manager) Status(jobID string) (MountStatus, bool) {
	m.mu.Lock()
	j, ok := m.jobs[jobID]
	if !ok {
		entry, hok := m.history[jobID]
		if hok && time.Since(entry.updatedAt) <= mountHistoryTTL {
			m.mu.Unlock()
			return entry.status, true
		}
		m.mu.Unlock()
		return MountStatus{}, false
	}
	m.mu.Unlock()

	j.mu.Lock()
	snap := j.snapshotLocked()
	j.mu.Unlock()
	return snap, true
}

func (m *Manager) LatestForSession(accountID, sessionName string) (MountStatus, bool) {
	m.mu.Lock()
	var active *job
	for _, j := range m.jobs {
		if j.accountID == accountID && j.sessionName == sessionName {
			active = j
			break
		}
	}
	if active != nil {
		m.mu.Unlock()
		active.mu.Lock()
		snap := active.snapshotLocked()
		active.mu.Unlock()
		return snap, true
	}
	var best historyEntry
	found := false
	now := time.Now()
	for _, entry := range m.history {
		if now.Sub(entry.updatedAt) > mountHistoryTTL {
			continue
		}
		if entry.status.AccountID == accountID && entry.status.SessionName == sessionName {
			if !found || entry.updatedAt.After(best.updatedAt) {
				best = entry
				found = true
			}
		}
	}
	m.mu.Unlock()
	if !found {
		return MountStatus{}, false
	}
	return best.status, true
}

func (m *Manager) StartMount(ctx context.Context, accountID, sessionName, mountPath string) (string, error) {
	if strings.TrimSpace(mountPath) == "" {
		if s, err := m.store.LoadSettings(); err == nil && s.DefaultMountPath != "" {
			mountPath = s.DefaultMountPath
		} else {
			mountPath = "/content/drive"
		}
	}

	b := make([]byte, 6)
	_, _ = rand.Read(b)
	jobID := "mount-" + hex.EncodeToString(b)

	m.mu.Lock()
	verify := m.verify
	m.mu.Unlock()
	if verify != nil {
		vctx, vcancel := context.WithTimeout(ctx, 5*time.Second)
		err := verify(vctx, accountID, sessionName, mountPath)
		vcancel()
		if err == nil {
			now := time.Now().UTC()
			if m.runner != nil {
				m.runner.MarkDriveMounted(accountID, sessionName, mountPath)
			}
			st := MountStatus{
				MountJobID:     jobID,
				AccountID:      accountID,
				SessionName:    sessionName,
				MountPath:      mountPath,
				Status:         "mounted",
				AlreadyMounted: true,
				UpdatedAt:      now.Format(time.RFC3339),
			}
			m.mu.Lock()
			m.recordHistoryLocked(st, now)
			m.mu.Unlock()
			m.publish(Event{
				Type: "drive_mounted",
				Data: map[string]string{
					"mountJobId":  jobID,
					"accountId":   accountID,
					"sessionName": sessionName,
					"mountPath":   mountPath,
				},
			})
			return jobID, nil
		}
	}

	bin, args, env, err := m.runner.CommandArgs(accountID, "drivemount", "-s", sessionName, mountPath)
	if err != nil {
		return "", err
	}

	email := accountID
	browser := ""
	browserProfileDir := ""
	if acct, ok, err := m.store.GetAccount(accountID); err == nil && ok {
		email = acct.Email
		browser = acct.Browser
		browserProfileDir = acct.BrowserProfileDirectory
	}

	jobCtx, cancel := context.WithTimeout(context.Background(), m.timeout)
	cmd := exec.CommandContext(jobCtx, bin, args...)
	cmd.Env = suppressBrowserEnv(env)
	ptmx, err := pty.Start(cmd)
	if err != nil {
		cancel()
		return "", fmt.Errorf("start drivemount PTY: %w", err)
	}

	j := &job{
		id:          jobID,
		accountID:   accountID,
		sessionName: sessionName,
		mountPath:   mountPath,
		email:       email,
		status:      "starting",
		updatedAt:   time.Now().UTC(),
		ptmx:        ptmx,
		cmd:         cmd,
		cancel:      cancel,
	}
	m.mu.Lock()
	m.jobs[jobID] = j
	m.mu.Unlock()

	go m.watch(j, email, browser, browserProfileDir)
	return jobID, nil
}

// suppressBrowserEnv stops the colab CLI from opening the consent URL in the
// system default browser; the app opens it explicitly in the account browser.
func suppressBrowserEnv(env []string) []string {
	noop := "true"
	if runtime.GOOS == "windows" {
		noop = "whoami.exe"
	}
	out := make([]string, 0, len(env)+1)
	for _, kv := range env {
		if strings.HasPrefix(kv, "BROWSER=") {
			continue
		}
		out = append(out, kv)
	}
	return append(out, "BROWSER="+noop)
}

func (m *Manager) watch(j *job, email, browser, browserProfileDir string) {
	finish := func(finalStatus, errMsg string) {
		now := time.Now().UTC()
		j.mu.Lock()
		if j.canceled && finalStatus != "mounted" {
			finalStatus = "canceled"
			if errMsg == "" {
				errMsg = "canceled"
			}
		}
		j.status = finalStatus
		j.errMsg = errMsg
		j.updatedAt = now
		j.closed = true
		_ = j.ptmx.Close()
		snap := j.snapshotLocked()
		j.mu.Unlock()
		j.cancel()
		m.mu.Lock()
		delete(m.jobs, j.id)
		m.recordHistoryLocked(snap, now)
		m.mu.Unlock()
	}

	sawAuthHeader := false
	authEmitted := false
	var lastLines []string

	reader := bufio.NewReader(j.ptmx)
	var lineBuf bytes.Buffer
	buf := make([]byte, 1024)

	processLine := func(raw string) {
		line := strings.TrimSpace(strings.TrimRight(raw, "\r"))
		if line == "" {
			return
		}
		lastLines = append(lastLines, line)
		if len(lastLines) > 20 {
			lastLines = lastLines[1:]
		}
		j.mu.Lock()
		j.logs = append(j.logs, line)
		if len(j.logs) > 40 {
			j.logs = j.logs[len(j.logs)-40:]
		}
		j.updatedAt = time.Now().UTC()
		j.mu.Unlock()
		m.publish(Event{
			Type: "drive_mount_log",
			Data: map[string]string{
				"mountJobId": j.id,
				"line":       line,
			},
		})
		lower := strings.ToLower(line)
		if strings.Contains(lower, "google drive authorization needed") || strings.Contains(lower, "please visit") {
			sawAuthHeader = true
		}
		if sawAuthHeader && !authEmitted {
			if match := urlRe.FindString(line); match != "" {
				authEmitted = true
				j.mu.Lock()
				j.status = "awaiting_auth"
				j.authURL = match
				j.updatedAt = time.Now().UTC()
				j.mu.Unlock()
				m.publish(Event{
					Type: "drive_auth_required",
					Data: map[string]string{
						"mountJobId":              j.id,
						"accountId":               j.accountID,
						"sessionName":             j.sessionName,
						"email":                   email,
						"mountPath":               j.mountPath,
						"authUrl":                 match,
						"browser":                 browser,
						"browserProfileDirectory": browserProfileDir,
					},
				})
			}
		}
	}

	for {
		n, err := reader.Read(buf)
		if n > 0 {
			for _, ch := range buf[:n] {
				if ch == '\n' {
					processLine(lineBuf.String())
					lineBuf.Reset()
				} else {
					lineBuf.WriteByte(ch)
				}
			}
			// Also flush partial interactive prompts (no trailing newline)
			if lineBuf.Len() > 0 && strings.Contains(strings.ToLower(lineBuf.String()), "press enter") {
				processLine(lineBuf.String())
				lineBuf.Reset()
			}
		}
		if err != nil {
			if err != io.EOF && lineBuf.Len() > 0 {
				processLine(lineBuf.String())
			} else if lineBuf.Len() > 0 {
				processLine(lineBuf.String())
			}
			break
		}
	}

	waitErr := j.cmd.Wait()
	joined := strings.ToLower(strings.Join(lastLines, "\n"))
	if waitErr != nil || strings.Contains(joined, "could not be propagated") || strings.Contains(joined, "drive_auth_failed") {
		errMsg := "Google Drive 挂载失败"
		if waitErr != nil {
			errMsg = waitErr.Error()
		}
		if len(lastLines) > 0 {
			errMsg = lastLines[len(lastLines)-1]
		}
		finish("failed", errMsg)
		m.publish(Event{
			Type: "drive_mount_failed",
			Data: map[string]string{
				"mountJobId":  j.id,
				"accountId":   j.accountID,
				"sessionName": j.sessionName,
				"error":       errMsg,
			},
		})
		return
	}

	m.mu.Lock()
	verify := m.verify
	m.mu.Unlock()
	if verify != nil {
		vctx, vcancel := context.WithTimeout(context.Background(), 15*time.Second)
		verifyErr := verify(vctx, j.accountID, j.sessionName, j.mountPath)
		vcancel()
		if verifyErr != nil {
			errMsg := "drive mount verification failed: " + verifyErr.Error()
			finish("failed", errMsg)
			m.publish(Event{
				Type: "drive_mount_failed",
				Data: map[string]string{
					"mountJobId":  j.id,
					"accountId":   j.accountID,
					"sessionName": j.sessionName,
					"error":       errMsg,
				},
			})
			return
		}
	}

	m.runner.MarkDriveMounted(j.accountID, j.sessionName, j.mountPath)
	finish("mounted", "")
	m.publish(Event{
		Type: "drive_mounted",
		Data: map[string]string{
			"mountJobId":  j.id,
			"accountId":   j.accountID,
			"sessionName": j.sessionName,
			"mountPath":   j.mountPath,
		},
	})
}

func (m *Manager) Confirm(jobID string) error {
	m.mu.Lock()
	j, ok := m.jobs[jobID]
	m.mu.Unlock()
	if !ok {
		return fmt.Errorf("mount job %q not found or already finished", jobID)
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.closed {
		return fmt.Errorf("mount job %q already closed", jobID)
	}
	j.status = "mounting"
	j.updatedAt = time.Now().UTC()
	_, err := j.ptmx.Write([]byte("\n"))
	return err
}

func (m *Manager) Cancel(jobID string) error {
	m.mu.Lock()
	j, ok := m.jobs[jobID]
	m.mu.Unlock()
	if !ok {
		return nil
	}
	j.cancel()
	j.mu.Lock()
	j.canceled = true
	j.status = "canceled"
	j.updatedAt = time.Now().UTC()
	_ = j.ptmx.Close()
	j.mu.Unlock()
	return nil
}
