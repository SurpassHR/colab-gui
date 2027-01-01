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
	"strings"
	"sync"
	"time"

	"github.com/creack/pty"
	"github.com/xmsthc/colab-gui/backend/internal/colab"
	"github.com/xmsthc/colab-gui/backend/internal/config"
)

const DefaultTimeout = 600 * time.Second

var urlRe = regexp.MustCompile(`https://[^\s"'<>]+`)

type Event struct {
	Type string `json:"type"`
	Data any    `json:"data"`
}

type Publisher func(Event)

type job struct {
	id          string
	accountID   string
	sessionName string
	mountPath   string
	ptmx        *os.File
	cmd         *exec.Cmd
	cancel      context.CancelFunc
	mu          sync.Mutex
	closed      bool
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
	}
}

func (m *Manager) StartMount(ctx context.Context, accountID, sessionName, mountPath string) (string, error) {
	if strings.TrimSpace(mountPath) == "" {
		if s, err := m.store.LoadSettings(); err == nil && s.DefaultMountPath != "" {
			mountPath = s.DefaultMountPath
		} else {
			mountPath = "/content/drive"
		}
	}
	bin, args, env, err := m.runner.CommandArgs(accountID, "drivemount", "-s", sessionName, mountPath)
	if err != nil {
		return "", err
	}

	b := make([]byte, 6)
	_, _ = rand.Read(b)
	jobID := "mount-" + hex.EncodeToString(b)

	email := accountID
	browser := ""
	browserProfileDir := ""
	if acct, ok, err := m.store.GetAccount(accountID); err == nil && ok {
		email = acct.Email
		browser = acct.Browser
		browserProfileDir = acct.BrowserProfileDirectory
	}

	jobCtx, cancel := context.WithTimeout(context.Background(), m.timeout)
	_ = ctx
	cmd := exec.CommandContext(jobCtx, bin, args...)
	cmd.Env = env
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

func (m *Manager) watch(j *job, email, browser, browserProfileDir string) {
	defer func() {
		j.mu.Lock()
		j.closed = true
		_ = j.ptmx.Close()
		j.mu.Unlock()
		j.cancel()
		m.mu.Lock()
		delete(m.jobs, j.id)
		m.mu.Unlock()
	}()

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
			m.publish(Event{
				Type: "drive_mount_failed",
				Data: map[string]string{
					"mountJobId":  j.id,
					"accountId":   j.accountID,
					"sessionName": j.sessionName,
					"error":       "drive mount verification failed: " + verifyErr.Error(),
				},
			})
			return
		}
	}

	m.runner.MarkDriveMounted(j.accountID, j.sessionName, j.mountPath)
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
	_ = j.ptmx.Close()
	j.mu.Unlock()
	return nil
}
