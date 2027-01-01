package drivemount

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/xmsthc/colab-gui/backend/internal/colab"
	"github.com/xmsthc/colab-gui/backend/internal/config"
)

func TestDriveMountInterceptsAuthURLAndResumesOnConfirm(t *testing.T) {
	store, err := config.NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	_ = store.SaveAccount(config.Account{ID: "acc-1", Email: "alice@example.com"})

	fakeColab := filepath.Join(t.TempDir(), "colab")
	script := `#!/bin/sh
echo "[colab] REQUIRED: Google Drive Authorization needed."
echo "Please visit:"
echo ""
echo "https://accounts.google.com/o/oauth2/auth?test=1"
printf "Press Enter after you have granted access... "
read ans
echo "[colab] Credentials propagated. Resuming mount..."
echo "Mounted at /content/drive"
`
	if err := os.WriteFile(fakeColab, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = store.SaveSettings(config.Settings{ColabBinaryPath: fakeColab})

	events := make(chan Event, 32)
	mgr := NewManager(colab.NewRunner(store), store, func(e Event) {
		events <- e
	})

	jobID, err := mgr.StartMount(context.Background(), "acc-1", "s1", "/content/drive")
	if err != nil {
		t.Fatal(err)
	}

	deadline := time.After(5 * time.Second)
	var gotURL string
	for gotURL == "" {
		select {
		case e := <-events:
			if e.Type == "drive_auth_required" {
				m := e.Data.(map[string]string)
				gotURL = m["authUrl"]
				if m["email"] != "alice@example.com" {
					t.Fatalf("unexpected email: %v", m)
				}
			}
		case <-deadline:
			t.Fatal("timed out waiting for drive_auth_required")
		}
	}
	if gotURL != "https://accounts.google.com/o/oauth2/auth?test=1" {
		t.Fatalf("unexpected authUrl: %s", gotURL)
	}

	if err := mgr.Confirm(jobID); err != nil {
		t.Fatalf("Confirm failed: %v", err)
	}

	for {
		select {
		case e := <-events:
			if e.Type == "drive_mounted" {
				return
			}
			if e.Type == "drive_mount_failed" {
				t.Fatalf("unexpected failure: %+v", e.Data)
			}
		case <-deadline:
			t.Fatal("timed out waiting for drive_mounted")
		}
	}
}

func TestSuppressBrowserEnv(t *testing.T) {
	env := suppressBrowserEnv([]string{"PATH=/bin", "BROWSER=open", "HOME=/tmp"})
	var browserVals []string
	for _, kv := range env {
		if len(kv) >= 8 && kv[:8] == "BROWSER=" {
			browserVals = append(browserVals, kv)
		}
	}
	if len(browserVals) != 1 {
		t.Fatalf("expected exactly one BROWSER entry, got %v", browserVals)
	}
	if len(env) != 3 {
		t.Fatalf("unexpected env: %v", env)
	}
}

func TestDriveMountRetriesTransientConnectionLoss(t *testing.T) {
	store, err := config.NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	_ = store.SaveAccount(config.Account{ID: "acc-1", Email: "alice@example.com"})

	stateFile := filepath.Join(t.TempDir(), "attempt")
	fakeColab := filepath.Join(t.TempDir(), "colab")
	script := `#!/bin/sh
if [ ! -f ` + stateFile + ` ]; then
  touch ` + stateFile + `
  echo "RuntimeError: Connection was lost."
  exit 1
fi
echo "Mounted at /content/drive"
`
	if err := os.WriteFile(fakeColab, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = store.SaveSettings(config.Settings{ColabBinaryPath: fakeColab})

	events := make(chan Event, 64)
	mgr := NewManager(colab.NewRunner(store), store, func(e Event) { events <- e })

	if _, err := mgr.StartMount(context.Background(), "acc-1", "s1", "/content/drive"); err != nil {
		t.Fatal(err)
	}

	deadline := time.After(5 * time.Second)
	for {
		select {
		case e := <-events:
			if e.Type == "drive_mount_failed" {
				t.Fatalf("unexpected failure before retry: %+v", e.Data)
			}
			if e.Type == "drive_mounted" {
				return
			}
		case <-deadline:
			t.Fatal("timed out waiting for drive_mounted after transient retry")
		}
	}
}

func TestDriveMountDebouncesDuplicateRequests(t *testing.T) {
	store, err := config.NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	_ = store.SaveAccount(config.Account{ID: "acc-1", Email: "alice@example.com"})

	fakeColab := filepath.Join(t.TempDir(), "colab")
	script := `#!/bin/sh
sleep 5
`
	if err := os.WriteFile(fakeColab, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = store.SaveSettings(config.Settings{ColabBinaryPath: fakeColab})

	mgr := NewManager(colab.NewRunner(store), store, func(Event) {})
	first, err := mgr.StartMount(context.Background(), "acc-1", "s1", "/content/drive")
	if err != nil {
		t.Fatal(err)
	}
	second, err := mgr.StartMount(context.Background(), "acc-1", "s1", "/content/drive")
	if err != nil {
		t.Fatal(err)
	}
	if first != second {
		t.Fatalf("expected duplicate mount request to reuse job %q, got %q", first, second)
	}
	_ = mgr.Cancel(first)
}

func TestDriveMountStatusAndAlreadyMounted(t *testing.T) {
	store, err := config.NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	_ = store.SaveAccount(config.Account{ID: "acc-1", Email: "alice@example.com"})
	runner := colab.NewRunner(store)
	events := make(chan Event, 8)
	mgr := NewManager(runner, store, func(e Event) { events <- e })
	mgr.SetVerifier(func(ctx context.Context, accountID, sessionName, mountPath string) error {
		return nil
	})

	jobID, err := mgr.StartMount(context.Background(), "acc-1", "s1", "/content/drive")
	if err != nil {
		t.Fatal(err)
	}
	st, ok := mgr.Status(jobID)
	if !ok {
		t.Fatalf("expected status for %s", jobID)
	}
	if st.Status != "mounted" || !st.AlreadyMounted || st.MountPath != "/content/drive" {
		t.Fatalf("unexpected mount status: %+v", st)
	}
	latest, ok := mgr.LatestForSession("acc-1", "s1")
	if !ok || latest.MountJobID != jobID {
		t.Fatalf("unexpected latest status: ok=%v latest=%+v", ok, latest)
	}
}
