package terminal

import (
	"bytes"
	"context"
	"io"
	"net"
	"sync"
	"testing"

	"github.com/xmsthc/colab-gui/backend/internal/sshbus"
	"golang.org/x/crypto/ssh"
)

type fakeTermSession struct {
	stdoutR *io.PipeReader
	stdoutW *io.PipeWriter
	stdinR  *io.PipeReader
	stdinW  *io.PipeWriter
	done    chan struct{}
	once    sync.Once
	closed  bool
}

func newFakeTermSession() *fakeTermSession {
	or, ow := io.Pipe()
	ir, iw := io.Pipe()
	return &fakeTermSession{stdoutR: or, stdoutW: ow, stdinR: ir, stdinW: iw, done: make(chan struct{})}
}
func (s *fakeTermSession) StdinPipe() (io.WriteCloser, error)  { return s.stdinW, nil }
func (s *fakeTermSession) StdoutPipe() (io.Reader, error)      { return s.stdoutR, nil }
func (s *fakeTermSession) StderrPipe() (io.Reader, error)      { return nil, nil }
func (s *fakeTermSession) RequestPty(string, int, int, ssh.TerminalModes) error {
	return nil
}
func (s *fakeTermSession) WindowChange(int, int) error         { return nil }
func (s *fakeTermSession) Start(string) error                  { return nil }
func (s *fakeTermSession) CombinedOutput(string) ([]byte, error) { return nil, nil }
func (s *fakeTermSession) Wait() error                         { <-s.done; return nil }
func (s *fakeTermSession) Close() error {
	s.closed = true
	s.once.Do(func() {
		close(s.done)
		_ = s.stdoutW.Close()
		_ = s.stdinW.Close()
	})
	return nil
}

type mockTermClient struct {
	sess *fakeTermSession
	done chan struct{}
}

func (c *mockTermClient) NewSession() (sshbus.Session, error) { return c.sess, nil }
func (c *mockTermClient) Dial(string, string) (net.Conn, error) {
	return nil, net.ErrClosed
}
func (c *mockTermClient) Close() error          { return c.sess.Close() }
func (c *mockTermClient) Done() <-chan struct{} { return c.done }

func TestTerminalRingBufferReplays256KBOnReattach(t *testing.T) {
	rb := NewRingBuffer(DefaultRingBufferSize)
	payload := bytes.Repeat([]byte("A"), 44*1024)
	tail := bytes.Repeat([]byte("B"), DefaultRingBufferSize)
	rb.Write(payload)
	rb.Write(tail)
	got := rb.Bytes()
	if len(got) != DefaultRingBufferSize || !bytes.Equal(got, tail) {
		t.Fatalf("ring buffer mismatch: len=%d", len(got))
	}

	bus := sshbus.NewBus(nil, nil)
	fs := newFakeTermSession()
	// Swap via unexported test helper? Instead test RingBuffer + direct Manager map in same package.
	_ = bus
	m := &Manager{sessions: make(map[string]*termSession)}
	ts := &termSession{
		id:          "term-test",
		accountID:   "acc-1",
		sessionName: "s1",
		title:       "s1 · bash",
		sshSess:     fs,
		stdin:       fs.stdinW,
		ring:        NewRingBuffer(DefaultRingBufferSize),
		status:      "connected",
		subs:        make(map[int]chan []byte),
	}
	m.sessions[ts.id] = ts
	ts.ring.Write([]byte("before-detach\n"))

	replay1, _, _, _, detach1, err := m.Attach(ts.id)
	if err != nil {
		t.Fatal(err)
	}
	if string(replay1) != "before-detach\n" {
		t.Fatalf("unexpected replay1: %q", string(replay1))
	}
	detach1()
	if fs.closed {
		t.Fatal("detaching client must not terminate SSH session")
	}

	ts.ring.Write([]byte("after-detach\n"))
	replay2, _, _, _, detach2, err := m.Attach(ts.id)
	if err != nil {
		t.Fatal(err)
	}
	defer detach2()
	if string(replay2) != "before-detach\nafter-detach\n" {
		t.Fatalf("unexpected replay2: %q", string(replay2))
	}

	if err := m.Terminate(ts.id); err != nil {
		t.Fatal(err)
	}
	if !fs.closed {
		t.Fatal("Terminate must close SSH session")
	}
	_ = context.Background()
}
