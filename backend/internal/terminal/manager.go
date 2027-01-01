package terminal

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"sync"

	"github.com/xmsthc/colab-gui/backend/internal/sshbus"
	"golang.org/x/crypto/ssh"
)

type Info struct {
	ID             string `json:"id"`
	AccountID      string `json:"accountId"`
	SessionName    string `json:"sessionName"`
	Title          string `json:"title"`
	Status         string `json:"status"`
	BufferBytes    int    `json:"bufferBytes"`
	MaxBufferBytes int    `json:"maxBufferBytes"`
}

type termSession struct {
	id          string
	accountID   string
	sessionName string
	title       string
	sshSess     sshbus.Session
	stdin       io.WriteCloser
	ring        *RingBuffer
	mu          sync.Mutex
	status      string
	subs        map[int]chan []byte
	nextSubID   int
}

type Manager struct {
	bus      *sshbus.Bus
	mu       sync.Mutex
	sessions map[string]*termSession
}

func NewManager(bus *sshbus.Bus) *Manager {
	return &Manager{
		bus:      bus,
		sessions: make(map[string]*termSession),
	}
}

func (m *Manager) Create(ctx context.Context, accountID, sessionName string, cols, rows int) (Info, error) {
	if cols <= 0 {
		cols = 120
	}
	if rows <= 0 {
		rows = 32
	}
	client, err := m.bus.GetClient(ctx, accountID, sessionName)
	if err != nil {
		return Info{}, err
	}
	sess, err := client.NewSession()
	if err != nil {
		return Info{}, fmt.Errorf("open ssh session: %w", err)
	}
	modes := ssh.TerminalModes{
		ssh.ECHO:          1,
		ssh.TTY_OP_ISPEED: 14400,
		ssh.TTY_OP_OSPEED: 14400,
	}
	if err := sess.RequestPty("xterm-256color", rows, cols, modes); err != nil {
		_ = sess.Close()
		return Info{}, fmt.Errorf("request pty: %w", err)
	}
	stdin, err := sess.StdinPipe()
	if err != nil {
		_ = sess.Close()
		return Info{}, err
	}
	stdout, err := sess.StdoutPipe()
	if err != nil {
		_ = sess.Close()
		return Info{}, err
	}
	stderr, _ := sess.StderrPipe()

	if err := sess.Start("cd /content 2>/dev/null; exec ${SHELL:-/bin/bash} -l"); err != nil {
		_ = sess.Close()
		return Info{}, fmt.Errorf("start remote shell: %w", err)
	}

	b := make([]byte, 5)
	_, _ = rand.Read(b)
	id := "term-" + hex.EncodeToString(b)

	ts := &termSession{
		id:          id,
		accountID:   accountID,
		sessionName: sessionName,
		title:       sessionName + " · bash",
		sshSess:     sess,
		stdin:       stdin,
		ring:        NewRingBuffer(DefaultRingBufferSize),
		status:      "connected",
		subs:        make(map[int]chan []byte),
	}

	m.mu.Lock()
	m.sessions[id] = ts
	m.mu.Unlock()

	pump := func(r io.Reader) {
		buf := make([]byte, 8192)
		for {
			n, err := r.Read(buf)
			if n > 0 {
				chunk := make([]byte, n)
				copy(chunk, buf[:n])
				ts.ring.Write(chunk)
				ts.mu.Lock()
				for _, ch := range ts.subs {
					select {
					case ch <- chunk:
					default:
					}
				}
				ts.mu.Unlock()
			}
			if err != nil {
				return
			}
		}
	}

	go pump(stdout)
	if stderr != nil {
		go pump(stderr)
	}
	go func() {
		_ = sess.Wait()
		ts.mu.Lock()
		ts.status = "exited"
		for id, ch := range ts.subs {
			close(ch)
			delete(ts.subs, id)
		}
		ts.mu.Unlock()
	}()

	return Info{
		ID:             ts.id,
		AccountID:      ts.accountID,
		SessionName:    ts.sessionName,
		Title:          ts.title,
		Status:         ts.status,
		BufferBytes:    ts.ring.Len(),
		MaxBufferBytes: DefaultRingBufferSize,
	}, nil
}

func (m *Manager) List() []Info {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]Info, 0, len(m.sessions))
	for _, ts := range m.sessions {
		ts.mu.Lock()
		out = append(out, Info{
			ID:             ts.id,
			AccountID:      ts.accountID,
			SessionName:    ts.sessionName,
			Title:          ts.title,
			Status:         ts.status,
			BufferBytes:    ts.ring.Len(),
			MaxBufferBytes: DefaultRingBufferSize,
		})
		ts.mu.Unlock()
	}
	return out
}

func (m *Manager) Attach(terminalID string) ([]byte, <-chan []byte, func([]byte) error, func(cols, rows int) error, func(), error) {
	m.mu.Lock()
	ts, ok := m.sessions[terminalID]
	m.mu.Unlock()
	if !ok {
		return nil, nil, nil, nil, nil, fmt.Errorf("terminal %q not found", terminalID)
	}

	ch := make(chan []byte, 64)
	ts.mu.Lock()
	replay := ts.ring.Bytes()
	var subID int
	if ts.status == "exited" {
		close(ch)
		ts.mu.Unlock()
		return replay, ch, func([]byte) error { return io.EOF }, func(int, int) error { return nil }, func() {}, nil
	}
	subID = ts.nextSubID
	ts.nextSubID++
	ts.subs[subID] = ch
	ts.mu.Unlock()

	writeFn := func(p []byte) error {
		_, err := ts.stdin.Write(p)
		return err
	}
	resizeFn := func(cols, rows int) error {
		if cols <= 0 || rows <= 0 {
			return nil
		}
		return ts.sshSess.WindowChange(rows, cols)
	}
	detach := func() {
		ts.mu.Lock()
		if existing, exists := ts.subs[subID]; exists {
			delete(ts.subs, subID)
			close(existing)
		}
		ts.mu.Unlock()
	}
	return replay, ch, writeFn, resizeFn, detach, nil
}

func (m *Manager) Write(terminalID string, data []byte) error {
	m.mu.Lock()
	ts, ok := m.sessions[terminalID]
	m.mu.Unlock()
	if !ok {
		return fmt.Errorf("terminal %q not found", terminalID)
	}
	_, err := ts.stdin.Write(data)
	return err
}

func (m *Manager) Read(terminalID string, offset uint64) ([]byte, uint64, string, error) {
	m.mu.Lock()
	ts, ok := m.sessions[terminalID]
	m.mu.Unlock()
	if !ok {
		return nil, 0, "", fmt.Errorf("terminal %q not found", terminalID)
	}
	data, next := ts.ring.ReadFrom(offset)
	ts.mu.Lock()
	status := ts.status
	ts.mu.Unlock()
	return data, next, status, nil
}

func (m *Manager) Terminate(terminalID string) error {
	m.mu.Lock()
	ts, ok := m.sessions[terminalID]
	delete(m.sessions, terminalID)
	m.mu.Unlock()
	if !ok {
		return nil
	}
	ts.mu.Lock()
	ts.status = "exited"
	for id, ch := range ts.subs {
		close(ch)
		delete(ts.subs, id)
	}
	ts.mu.Unlock()
	_ = ts.stdin.Close()
	return ts.sshSess.Close()
}
