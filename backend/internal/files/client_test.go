package files

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/xmsthc/colab-gui/backend/internal/colab"
	"github.com/xmsthc/colab-gui/backend/internal/config"
)

func TestWritableContentDirMapsDriveRootToMyDrive(t *testing.T) {
	if got := writableContentDir("/content/drive"); got != "/content/drive/MyDrive" {
		t.Fatalf("expected /content/drive to map to MyDrive, got %q", got)
	}
	if got := writableContentDir("/content/drive/MyDrive/sub"); got != "/content/drive/MyDrive/sub" {
		t.Fatalf("unexpected rewrite: %q", got)
	}
	if got := writableContentDir("/content"); got != "/content" {
		t.Fatalf("unexpected rewrite: %q", got)
	}
}

func TestFilesPathSanitizationAndSpaces(t *testing.T) {
	if _, err := SanitizeRemotePath("../../etc/passwd"); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("expected ErrInvalidPath for traversal, got %v", err)
	}
	got, err := SanitizeRemotePath("/content/drive/MyDrive/my dir (1)/data.csv")
	if err != nil || got != "/content/drive/MyDrive/my dir (1)/data.csv" {
		t.Fatalf("unexpected sanitized path: %q err=%v", got, err)
	}

	var seenPath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenPath = r.URL.EscapedPath()
		if r.URL.Query().Get("colab-runtime-proxy-token") != "tok-1" {
			http.Error(w, "missing token", http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"type": "directory",
			"content": []map[string]any{
				{"name": "model (v2).bin", "path": "content/drive/MyDrive/my dir (1)/model (v2).bin", "type": "file", "size": 42},
			},
		})
	}))
	defer srv.Close()

	store, err := config.NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	_ = store.EnsureAccountDirs("acc-1")
	sessJSON, _ := json.Marshal(map[string]any{
		"s1": map[string]any{"name": "s1", "token": "tok-1", "url": srv.URL, "endpoint": "ep1"},
	})
	if err := os.WriteFile(store.SessionsPath("acc-1"), sessJSON, 0o600); err != nil {
		t.Fatal(err)
	}

	svc := NewService(store, colab.NewRunner(store), nil)
	entries, err := svc.ListDir(context.Background(), "acc-1", "s1", "/content/drive/MyDrive/my dir (1)")
	if err != nil {
		t.Fatalf("ListDir failed: %v", err)
	}
	if !strings.Contains(seenPath, "my%20dir%20%281%29") {
		t.Fatalf("expected encoded spaces and parens, got %s", seenPath)
	}
	if len(entries) != 1 || entries[0].Name != "model (v2).bin" {
		t.Fatalf("unexpected entries: %+v", entries)
	}
	q := shellQuote("/content/drive/MyDrive/o'reilly (1).bin")
	if !strings.HasPrefix(q, "'") || !strings.Contains(q, "'\"'\"'") {
		t.Fatalf("unsafe shellQuote: %s", q)
	}
}
