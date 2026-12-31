package server

import (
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
	"github.com/xmsthc/colab-gui/backend/internal/sshbus"
	"golang.org/x/crypto/ssh"
)

type fakeWSSession struct {
	stdoutR *io.PipeReader
	stdoutW *io.PipeWriter
	stdinR  *io.PipeReader
	stdinW  *io.PipeWriter
	done    chan struct{}
	once    sync.Once
	mu      sync.Mutex
	resized [2]int
}

func newFakeWSSession() *fakeWSSession {
	or, ow := io.Pipe()
	ir, iw := io.Pipe()
	return &fakeWSSession{stdoutR: or, stdoutW: ow, stdinR: ir, stdinW: iw, done: make(chan struct{})}
}

func (s *fakeWSSession) StdinPipe() (io.WriteCloser, error)  { return s.stdinW, nil }
func (s *fakeWSSession) StdoutPipe() (io.Reader, error)      { return s.stdoutR, nil }
func (s *fakeWSSession) StderrPipe() (io.Reader, error)      { return nil, nil }
func (s *fakeWSSession) RequestPty(string, int, int, ssh.TerminalModes) error {
	return nil
}
func (s *fakeWSSession) WindowChange(h, w int) error {
	s.mu.Lock()
	s.resized = [2]int{w, h}
	s.mu.Unlock()
	return nil
}
func (s *fakeWSSession) Start(string) error                  { return nil }
func (s *fakeWSSession) CombinedOutput(string) ([]byte, error) { return nil, nil }
func (s *fakeWSSession) Wait() error                         { <-s.done; return nil }
func (s *fakeWSSession) Close() error {
	s.once.Do(func() {
		close(s.done)
		_ = s.stdoutW.Close()
		_ = s.stdinW.Close()
	})
	return nil
}

type fakeWSClient struct {
	sess *fakeWSSession
	done chan struct{}
}

func (c *fakeWSClient) NewSession() (sshbus.Session, error) { return c.sess, nil }
func (c *fakeWSClient) Dial(string, string) (net.Conn, error) {
	return nil, net.ErrClosed
}
func (c *fakeWSClient) Done() <-chan struct{} { return c.done }
func (c *fakeWSClient) Close() error          { return c.sess.Close() }

func TestWebSocketEndpointsEndToEnd(t *testing.T) {
	store, err := config.NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	srv := New(Options{Store: store, Token: "ws-secret"})
	fs := newFakeWSSession()
	srv.sshBus.SetDialFunc(func(ctx context.Context, acc, sess string) (sshbus.Client, error) {
		return &fakeWSClient{sess: fs, done: make(chan struct{})}, nil
	})
	defer srv.Shutdown()

	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	wsBase := "ws" + strings.TrimPrefix(ts.URL, "http")

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// 1. Telemetry WS connects with file:// origin and receives JSON snapshot
	telConn, _, err := websocket.Dial(ctx, wsBase+"/api/ws/telemetry?token=ws-secret", &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": []string{"file://"}},
	})
	if err != nil {
		t.Fatalf("telemetry ws dial failed: %v", err)
	}
	_, telData, err := telConn.Read(ctx)
	if err != nil {
		t.Fatalf("telemetry ws read failed: %v", err)
	}
	var snap map[string]any
	if err := json.Unmarshal(telData, &snap); err != nil {
		t.Fatalf("invalid telemetry JSON: %v", err)
	}
	_ = telConn.Close(websocket.StatusNormalClosure, "")

	// 2. Terminal WS attaches, handles resize, stdin/stdout, detach, and replay
	info, err := srv.terminals.Create(ctx, "acc-1", "exp-demo", 80, 24)
	if err != nil {
		t.Fatalf("create terminal failed: %v", err)
	}
	_, _ = fs.stdoutW.Write([]byte("boot-banner\n"))
	time.Sleep(30 * time.Millisecond)

	termConn, _, err := websocket.Dial(ctx, wsBase+"/api/ws/terminals/"+info.ID+"?token=ws-secret", &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": []string{"file://"}},
	})
	if err != nil {
		t.Fatalf("terminal ws dial failed: %v", err)
	}

	_, replay, err := termConn.Read(ctx)
	if err != nil {
		t.Fatalf("terminal replay read failed: %v", err)
	}
	if string(replay) != "boot-banner\n" {
		t.Fatalf("unexpected replay: %q", string(replay))
	}

	if err := termConn.Write(ctx, websocket.MessageText, []byte(`{"type":"resize","cols":120,"rows":36}`)); err != nil {
		t.Fatalf("resize write failed: %v", err)
	}

	stdinGot := make(chan string, 1)
	go func() {
		buf := make([]byte, 32)
		n, _ := fs.stdinR.Read(buf)
		stdinGot <- string(buf[:n])
	}()
	if err := termConn.Write(ctx, websocket.MessageBinary, []byte("ls\r")); err != nil {
		t.Fatalf("stdin write failed: %v", err)
	}
	select {
	case got := <-stdinGot:
		if got != "ls\r" {
			t.Fatalf("unexpected stdin forwarded: %q", got)
		}
	case <-ctx.Done():
		t.Fatal("timed out waiting for stdin")
	}

	_, _ = fs.stdoutW.Write([]byte("README.md\n"))
	_, outData, err := termConn.Read(ctx)
	if err != nil {
		t.Fatalf("stdout ws read failed: %v", err)
	}
	if string(outData) != "README.md\n" {
		t.Fatalf("unexpected stdout: %q", string(outData))
	}

	fs.mu.Lock()
	resized := fs.resized
	fs.mu.Unlock()
	if resized != [2]int{120, 36} {
		t.Fatalf("expected resize [120 36], got %v", resized)
	}

	_ = termConn.Close(websocket.StatusNormalClosure, "")

	// Reattach must replay full history
	reConn, _, err := websocket.Dial(ctx, wsBase+"/api/ws/terminals/"+info.ID+"?token=ws-secret", &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": []string{"file://"}},
	})
	if err != nil {
		t.Fatalf("terminal reattach dial failed: %v", err)
	}
	defer reConn.Close(websocket.StatusNormalClosure, "")
	_, reData, err := reConn.Read(ctx)
	if err != nil {
		t.Fatalf("terminal reattach read failed: %v", err)
	}
	if string(reData) != "boot-banner\nREADME.md\n" {
		t.Fatalf("unexpected reattach replay: %q", string(reData))
	}
}
