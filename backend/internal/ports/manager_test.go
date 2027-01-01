package ports

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"sync/atomic"
	"testing"
	"time"

	"github.com/xmsthc/colab-gui/backend/internal/sshbus"
)

type mockDialClient struct {
	dialFn func(network, addr string) (net.Conn, error)
	done   chan struct{}
}

func (c *mockDialClient) NewSession() (sshbus.Session, error) { return nil, nil }
func (c *mockDialClient) Dial(n, addr string) (net.Conn, error) {
	return c.dialFn(n, addr)
}
func (c *mockDialClient) Close() error          { return nil }
func (c *mockDialClient) Done() <-chan struct{} { return c.done }

func TestPortForwardProxiesTrafficDynamically(t *testing.T) {
	bus := sshbus.NewBus(nil, nil)
	mc := &mockDialClient{
		done: make(chan struct{}),
		dialFn: func(network, addr string) (net.Conn, error) {
			clientSide, serverSide := net.Pipe()
			go func() {
				defer serverSide.Close()
				_, _ = io.Copy(serverSide, serverSide)
			}()
			return clientSide, nil
		},
	}
	// Seed directly via a stub helper using real TCP server? Better: expose simple SetDialerForTest or test serveForward + Listen.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	m := NewManager(bus, nil, nil)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go m.serveForward(ctx, mc, ln, 8000)

	conn, err := net.DialTimeout("tcp", ln.Addr().String(), 2*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_, _ = conn.Write([]byte("hello-colab"))
	buf := make([]byte, 11)
	if _, err := io.ReadFull(conn, buf); err != nil {
		t.Fatal(err)
	}
	if string(buf) != "hello-colab" {
		t.Fatalf("expected echo hello-colab, got %q", string(buf))
	}
}

func TestPortForwardCollisionAndRemoteRefused(t *testing.T) {
	// Occupy a local port
	occupied, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer occupied.Close()
	occupiedPort := occupied.Addr().(*net.TCPAddr).Port

	bus := sshbus.NewBus(nil, nil)
	m := NewManager(bus, nil, nil)

	// Explicit occupied localPort must return ErrPortInUse
	_, err = m.Forward(context.Background(), "acc-1", "s1", ForwardReq{
		RemotePort: 8000,
		LocalPort:  occupiedPort,
	})
	if !errors.Is(err, ErrPortInUse) {
		t.Fatalf("expected ErrPortInUse, got %v", err)
	}

	// Refused remote dial must close incoming socket cleanly while keeping listener alive
	var dials atomic.Int32
	mc := &mockDialClient{
		done: make(chan struct{}),
		dialFn: func(network, addr string) (net.Conn, error) {
			dials.Add(1)
			return nil, fmt.Errorf("connection refused")
		},
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go m.serveForward(ctx, mc, ln, 9999)

	for i := 0; i < 2; i++ {
		c, err := net.DialTimeout("tcp", ln.Addr().String(), 2*time.Second)
		if err != nil {
			t.Fatalf("listener died after refused dial #%d: %v", i, err)
		}
		_ = c.SetReadDeadline(time.Now().Add(1 * time.Second))
		_, rerr := c.Read(make([]byte, 1))
		_ = c.Close()
		if rerr == nil {
			t.Fatal("expected EOF/close when remote dial refused")
		}
	}
	if dials.Load() != 2 {
		t.Fatalf("expected 2 dial attempts, got %d", dials.Load())
	}
}

func TestPortForwardReuseExisting(t *testing.T) {
	bus := sshbus.NewBus(nil, nil)
	m := NewManager(bus, nil, nil)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	localPort := ln.Addr().(*net.TCPAddr).Port

	existing := ForwardRule{
		ID:          "fwd-existing",
		AccountID:   "acc-1",
		SessionName: "s1",
		RemotePort:  8081,
		LocalPort:   localPort,
		BindAddress: "127.0.0.1",
		Label:       "svc",
		Status:      "active",
	}
	_, cancel := context.WithCancel(context.Background())
	defer cancel()
	m.forwards[existing.ID] = &activeForward{rule: existing, listener: ln, cancel: cancel}

	got, err := m.Forward(context.Background(), "acc-1", "s1", ForwardReq{
		RemotePort:    8081,
		LocalPort:     localPort,
		ReuseExisting: true,
	})
	if err != nil {
		t.Fatalf("expected reuse to succeed, got %v", err)
	}
	if got.ID != "fwd-existing" {
		t.Fatalf("expected fwd-existing, got %+v", got)
	}

	gotAnyLocal, err := m.Forward(context.Background(), "acc-1", "s1", ForwardReq{
		RemotePort:    8081,
		ReuseExisting: true,
	})
	if err != nil || gotAnyLocal.ID != "fwd-existing" {
		t.Fatalf("expected reuse with localPort=0, got %+v err=%v", gotAnyLocal, err)
	}

	_, err = m.Forward(context.Background(), "acc-1", "s1", ForwardReq{
		RemotePort:    8081,
		LocalPort:     localPort,
		ReuseExisting: false,
	})
	if !errors.Is(err, ErrPortInUse) {
		t.Fatalf("expected ErrPortInUse when reuseExisting=false, got %v", err)
	}
}
