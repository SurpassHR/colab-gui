package sshbus

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/xmsthc/colab-gui/backend/internal/colab"
	"github.com/xmsthc/colab-gui/backend/internal/config"
	"golang.org/x/crypto/ssh"
)

type Session interface {
	StdinPipe() (io.WriteCloser, error)
	StdoutPipe() (io.Reader, error)
	StderrPipe() (io.Reader, error)
	RequestPty(term string, h, w int, termmodes ssh.TerminalModes) error
	WindowChange(h, w int) error
	Start(cmd string) error
	CombinedOutput(cmd string) ([]byte, error)
	Wait() error
	Close() error
}

type Client interface {
	NewSession() (Session, error)
	Dial(network, addr string) (net.Conn, error)
	Close() error
	Done() <-chan struct{}
}

type DialFunc func(ctx context.Context, accountID, sessionName string) (Client, error)

type DisconnectHook func(accountID, sessionName string)

type Bus struct {
	runner       *colab.Runner
	store        *config.Store
	dial         DialFunc
	onDisconnect []DisconnectHook
	mu           sync.Mutex
	clients      map[string]Client
	inflight     map[string]chan struct{}
}

func NewBus(runner *colab.Runner, store *config.Store) *Bus {
	b := &Bus{
		runner:   runner,
		store:    store,
		clients:  make(map[string]Client),
		inflight: make(map[string]chan struct{}),
	}
	b.dial = b.dialColabSSH
	return b
}

func (b *Bus) OnDisconnect(fn DisconnectHook) {
	b.mu.Lock()
	b.onDisconnect = append(b.onDisconnect, fn)
	b.mu.Unlock()
}

func (b *Bus) SetDialFunc(fn DialFunc) {
	b.mu.Lock()
	b.dial = fn
	b.mu.Unlock()
}

func sessionKey(accountID, sessionName string) string {
	return accountID + "::" + sessionName
}

func (b *Bus) GetClient(ctx context.Context, accountID, sessionName string) (Client, error) {
	key := sessionKey(accountID, sessionName)
	for {
		b.mu.Lock()
		if c, ok := b.clients[key]; ok {
			select {
			case <-c.Done():
				delete(b.clients, key)
			default:
				b.mu.Unlock()
				return c, nil
			}
		}
		if ch, waiting := b.inflight[key]; waiting {
			b.mu.Unlock()
			select {
			case <-ch:
				continue
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		ch := make(chan struct{})
		b.inflight[key] = ch
		b.mu.Unlock()

		client, err := b.dial(ctx, accountID, sessionName)

		b.mu.Lock()
		delete(b.inflight, key)
		if err == nil {
			b.clients[key] = client
		}
		close(ch)
		b.mu.Unlock()

		if err != nil {
			return nil, err
		}

		go func(c Client, acc, sess, k string) {
			<-c.Done()
			b.mu.Lock()
			if cur, ok := b.clients[k]; ok && cur == c {
				delete(b.clients, k)
			}
			hooks := append([]DisconnectHook(nil), b.onDisconnect...)
			b.mu.Unlock()
			for _, fn := range hooks {
				fn(acc, sess)
			}
		}(client, accountID, sessionName, key)

		return client, nil
	}
}

func (b *Bus) CloseSession(accountID, sessionName string) error {
	key := sessionKey(accountID, sessionName)
	b.mu.Lock()
	c, ok := b.clients[key]
	delete(b.clients, key)
	b.mu.Unlock()
	if ok {
		return c.Close()
	}
	return nil
}

func (b *Bus) CloseAll() {
	b.mu.Lock()
	all := make([]Client, 0, len(b.clients))
	for _, c := range b.clients {
		all = append(all, c)
	}
	b.clients = make(map[string]Client)
	b.mu.Unlock()
	for _, c := range all {
		_ = c.Close()
	}
}

type realClient struct {
	sshClient *ssh.Client
	cmd       *exec.Cmd
	done      chan struct{}
	once      sync.Once
}

func (c *realClient) NewSession() (Session, error) {
	return c.sshClient.NewSession()
}

func (c *realClient) Dial(network, addr string) (net.Conn, error) {
	return c.sshClient.Dial(network, addr)
}

func (c *realClient) Done() <-chan struct{} {
	return c.done
}

func (c *realClient) Close() error {
	err := c.sshClient.Close()
	if c.cmd != nil && c.cmd.Process != nil {
		_ = c.cmd.Process.Kill()
	}
	c.once.Do(func() { close(c.done) })
	return err
}

func (b *Bus) dialColabSSH(ctx context.Context, accountID, sessionName string) (Client, error) {
	// Guard against colab ssh --proxy-mode auto-creating VMs for missing/stale session names.
	if b.runner != nil {
		if _, err := b.runner.ReadSessionState(accountID, sessionName); err != nil {
			return nil, fmt.Errorf("session %q is not active locally: %w", sessionName, err)
		}
	}
	privPath, _, signer, err := EnsureSSHKey(b.store.SSHKeyDir())
	if err != nil {
		return nil, err
	}
	bin, args, env, err := b.runner.CommandArgs(accountID, "ssh", "--proxy-mode", "-s", sessionName, "--identity", privPath)
	if err != nil {
		return nil, err
	}
	rc, err := startSSHProxy(ctx, bin, args, env, signer)
	if err == nil || !colab.LooksSSHBusy(err.Error()) {
		return rc, err
	}
	forcedArgs := append([]string(nil), args...)
	for i := range forcedArgs {
		if forcedArgs[i] == "--identity" {
			forcedArgs = append(forcedArgs[:i], append([]string{"--force"}, forcedArgs[i:]...)...)
			break
		}
	}
	backoffs := []time.Duration{500 * time.Millisecond, 1500 * time.Millisecond, 3000 * time.Millisecond}
	lastErr := err
	for _, wait := range backoffs {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(wait):
		}
		rc, lastErr = startSSHProxy(ctx, bin, forcedArgs, env, signer)
		if lastErr == nil {
			return rc, nil
		}
		if !colab.LooksSSHBusy(lastErr.Error()) {
			return nil, lastErr
		}
	}
	return nil, lastErr
}

func startSSHProxy(ctx context.Context, bin string, args []string, env []string, signer ssh.Signer) (*realClient, error) {
	cmd := exec.Command(bin, args...)
	cmd.Env = env
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	stderrBuf := &cappedBuffer{max: 4096}
	cmd.Stderr = stderrBuf
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("start colab ssh proxy-mode: %w", err)
	}

	conn := &stdioConn{r: stdout, w: stdin, cmd: cmd}
	sshCfg := &ssh.ClientConfig{
		User:            "root",
		Auth:            []ssh.AuthMethod{ssh.PublicKeys(signer)},
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         25 * time.Second,
	}

	type dialRes struct {
		client *ssh.Client
		err    error
	}
	resCh := make(chan dialRes, 1)
	go func() {
		c, chans, reqs, err := ssh.NewClientConn(conn, "colab-runtime", sshCfg)
		if err != nil {
			resCh <- dialRes{err: err}
			return
		}
		resCh <- dialRes{client: ssh.NewClient(c, chans, reqs)}
	}()

	select {
	case <-ctx.Done():
		_ = conn.Close()
		return nil, ctx.Err()
	case res := <-resCh:
		if res.err != nil {
			_ = conn.Close()
			if stderrText := strings.TrimSpace(stderrBuf.String()); stderrText != "" {
				return nil, fmt.Errorf("ssh handshake failed: %w (colab ssh stderr: %s)", res.err, stderrText)
			}
			return nil, fmt.Errorf("ssh handshake failed: %w", res.err)
		}
		rc := &realClient{
			sshClient: res.client,
			cmd:       cmd,
			done:      make(chan struct{}),
		}
		go func() {
			_ = res.client.Wait()
			rc.once.Do(func() { close(rc.done) })
		}()
		go func() {
			ticker := time.NewTicker(20 * time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-rc.done:
					return
				case <-ticker.C:
					_, _, err := res.client.SendRequest("keepalive@openssh.com", true, nil)
					if err != nil {
						_ = rc.Close()
						return
					}
				}
			}
		}()
		return rc, nil
	}
}

type stdioConn struct {
	r   io.ReadCloser
	w   io.WriteCloser
	cmd *exec.Cmd
}

func (s *stdioConn) Read(p []byte) (int, error)       { return s.r.Read(p) }
func (s *stdioConn) Write(p []byte) (int, error)      { return s.w.Write(p) }
func (s *stdioConn) LocalAddr() net.Addr              { return dummyAddr("local") }
func (s *stdioConn) RemoteAddr() net.Addr             { return dummyAddr("colab-runtime") }
func (s *stdioConn) SetDeadline(time.Time) error      { return nil }
func (s *stdioConn) SetReadDeadline(time.Time) error  { return nil }
func (s *stdioConn) SetWriteDeadline(time.Time) error { return nil }
func (s *stdioConn) Close() error {
	_ = s.w.Close()
	_ = s.r.Close()
	if s.cmd != nil && s.cmd.Process != nil {
		_ = s.cmd.Process.Kill()
		_, _ = s.cmd.Process.Wait()
	}
	return nil
}

type dummyAddr string

func (d dummyAddr) Network() string { return "stdio" }
func (d dummyAddr) String() string  { return string(d) }

type cappedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
	max int
}

func (b *cappedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	n := len(p)
	if b.buf.Len() >= b.max {
		return n, nil
	}
	remain := b.max - b.buf.Len()
	if len(p) > remain {
		p = p[:remain]
	}
	_, _ = b.buf.Write(p)
	return n, nil
}

func (b *cappedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}
