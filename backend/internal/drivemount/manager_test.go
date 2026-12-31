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
