package sshbus

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/xmsthc/colab-gui/backend/internal/colab"
	"github.com/xmsthc/colab-gui/backend/internal/config"
)

type fakeClient struct {
	done chan struct{}
	once sync.Once
}

func newFakeClient() *fakeClient {
	return &fakeClient{done: make(chan struct{})}
}

func (f *fakeClient) NewSession() (Session, error) { return nil, nil }
func (f *fakeClient) Dial(string, string) (net.Conn, error) {
	return nil, net.ErrClosed
}
func (f *fakeClient) Done() <-chan struct{} { return f.done }
func (f *fakeClient) Close() error {
	f.once.Do(func() { close(f.done) })
	return nil
}

func TestBusReusesSingleClientPerSession(t *testing.T) {
	b := NewBus(nil, nil)
	var calls atomic.Int32
	b.dial = func(ctx context.Context, acc, sess string) (Client, error) {
		calls.Add(1)
		time.Sleep(25 * time.Millisecond)
		return newFakeClient(), nil
	}

	var wg sync.WaitGroup
	results := make([]Client, 4)
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			c, err := b.GetClient(context.Background(), "acc-1", "s1")
			if err != nil {
				t.Errorf("GetClient error: %v", err)
			}
			results[idx] = c
		}(i)
	}
	wg.Wait()

	if calls.Load() != 1 {
		t.Fatalf("expected 1 dial call, got %d", calls.Load())
	}
	for i := 1; i < len(results); i++ {
		if results[i] != results[0] {
			t.Fatalf("expected shared client instance")
		}
	}
}

func TestBusDisconnectCleansUpWithoutLeak(t *testing.T) {
	b := NewBus(nil, nil)
	disconnected := make(chan string, 1)
	b.OnDisconnect(func(acc, sess string) {
		disconnected <- acc + "::" + sess
	})
	var calls atomic.Int32
	b.dial = func(ctx context.Context, acc, sess string) (Client, error) {
		calls.Add(1)
		return newFakeClient(), nil
	}

	c1, err := b.GetClient(context.Background(), "acc-1", "s1")
	if err != nil {
		t.Fatal(err)
	}
	_ = c1.Close()

	select {
	case key := <-disconnected:
		if key != "acc-1::s1" {
			t.Fatalf("unexpected disconnect key: %s", key)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("disconnect hook did not fire")
	}

	c2, err := b.GetClient(context.Background(), "acc-1", "s1")
	if err != nil {
		t.Fatal(err)
	}
	if c2 == c1 || calls.Load() != 2 {
		t.Fatalf("expected fresh client after disconnect, calls=%d", calls.Load())
	}
}

func TestDialRejectsMissingSessionWithoutSpawningColab(t *testing.T) {
	store, err := config.NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	marker := filepath.Join(t.TempDir(), "spawned")
	fakeBin := filepath.Join(t.TempDir(), "colab")
	if err := os.WriteFile(fakeBin, []byte("#!/bin/sh\ntouch "+marker+"\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = store.SaveSettings(config.Settings{ColabBinaryPath: fakeBin})

	b := NewBus(colab.NewRunner(store), store)
	_, err = b.GetClient(context.Background(), "acc-missing", "train-a100")
	if err == nil || !strings.Contains(err.Error(), "not active locally") {
		t.Fatalf("expected missing session guard error, got: %v", err)
	}
	if _, statErr := os.Stat(marker); statErr == nil {
		t.Fatal("colab binary must NOT be spawned for a missing session")
	}
}
