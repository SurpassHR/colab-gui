package templates

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func minimalValidTemplate(id string) Template {
	return Template{
		SchemaVersion: 1,
		ID:            id,
		Name:          "Test App",
		Lifecycle: LifecycleConfig{
			StartScript: "echo hello\n",
		},
	}
}

func TestStoreSeedsBuiltinComfyUIWithoutOverwriting(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "templates")
	store, err := NewStore(dir)
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}

	dirInfo, err := os.Stat(dir)
	if err != nil {
		t.Fatalf("stat templates dir failed: %v", err)
	}
	if dirInfo.Mode().Perm() != 0o700 {
		t.Fatalf("expected templates dir mode 0700, got %o", dirInfo.Mode().Perm())
	}

	comfyPath := filepath.Join(dir, "comfyui.json")
	info, err := os.Stat(comfyPath)
	if err != nil {
		t.Fatalf("stat comfyui.json failed: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("expected comfyui.json mode 0600, got %o", info.Mode().Perm())
	}

	tpl, err := store.Get("comfyui")
	if err != nil {
		t.Fatalf("Get(comfyui) failed: %v", err)
	}
	if tpl.SchemaVersion != 1 || !tpl.Builtin || tpl.Runtime.Accelerator != "L4" || !tpl.Runtime.RequireDrive {
		t.Fatalf("unexpected comfyui metadata/runtime: %+v", tpl)
	}
	if len(tpl.Ports) != 1 || tpl.Ports[0].RemotePort != 8188 {
		t.Fatalf("expected port 8188, got %+v", tpl.Ports)
	}
	if tpl.Healthcheck.Type != "http" || tpl.Healthcheck.URL != "http://127.0.0.1:8188/system_stats" {
		t.Fatalf("unexpected healthcheck: %+v", tpl.Healthcheck)
	}
	if !tpl.Snapshot.Enabled || !tpl.Snapshot.AutoSaveOnFirstInstall {
		t.Fatalf("expected snapshot enabled and autoSaveOnFirstInstall=true: %+v", tpl.Snapshot)
	}
	if err := Validate(&tpl); err != nil {
		t.Fatalf("builtin comfyui template failed validation: %v", err)
	}

	tpl.Name = "ComfyUI Custom"
	tpl.Builtin = false
	updated, err := store.Upsert(tpl)
	if err != nil {
		t.Fatalf("Upsert(comfyui) failed: %v", err)
	}
	if !updated.Builtin {
		t.Fatalf("expected Upsert to preserve builtin=true on comfyui")
	}

	reopened, err := NewStore(dir)
	if err != nil {
		t.Fatalf("re-open NewStore failed: %v", err)
	}
	got, err := reopened.Get("comfyui")
	if err != nil {
		t.Fatalf("Get(comfyui) after reopen failed: %v", err)
	}
	if got.Name != "ComfyUI Custom" {
		t.Fatalf("expected custom name preserved, got %q", got.Name)
	}
	if !got.Builtin {
		t.Fatalf("expected builtin=true preserved after reopen")
	}
}

func TestStoreCRUDAndRejectDeleteBuiltin(t *testing.T) {
	store, err := NewStore(filepath.Join(t.TempDir(), "templates"))
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}

	custom := minimalValidTemplate("ai-toolkit")
	custom.Name = "AI Toolkit"
	saved, err := store.Upsert(custom)
	if err != nil {
		t.Fatalf("Upsert(ai-toolkit) failed: %v", err)
	}
	if saved.Category != "other" || saved.Runtime.Accelerator != "T4" || saved.Lifecycle.Workdir != "/content" || saved.Lifecycle.RunMode != "service" {
		t.Fatalf("expected defaults applied on Upsert, got %+v", saved)
	}

	list, err := store.List()
	if err != nil {
		t.Fatalf("List failed: %v", err)
	}
	if len(list) != 2 || list[0].ID != "ai-toolkit" || list[1].ID != "comfyui" {
		t.Fatalf("expected sorted list [ai-toolkit, comfyui], got %+v", list)
	}

	got, err := store.Get("ai-toolkit")
	if err != nil {
		t.Fatalf("Get(ai-toolkit) failed: %v", err)
	}
	if got.Name != "AI Toolkit" {
		t.Fatalf("expected name AI Toolkit, got %q", got.Name)
	}

	if err := store.Delete("ai-toolkit"); err != nil {
		t.Fatalf("Delete(ai-toolkit) failed: %v", err)
	}
	if _, err := store.Get("ai-toolkit"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound after delete, got %v", err)
	}

	if err := store.Delete("comfyui"); !errors.Is(err, ErrBuiltinTemplate) {
		t.Fatalf("expected ErrBuiltinTemplate when deleting comfyui, got %v", err)
	}
}

func TestStoreUpsertPreventsForgingBuiltin(t *testing.T) {
	store, err := NewStore(filepath.Join(t.TempDir(), "templates"))
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}

	forged := minimalValidTemplate("forged-builtin")
	forged.Builtin = true
	saved, err := store.Upsert(forged)
	if err != nil {
		t.Fatalf("Upsert(forged-builtin) failed: %v", err)
	}
	if saved.Builtin {
		t.Fatalf("expected Upsert to force builtin=false for new template")
	}

	got, err := store.Get("forged-builtin")
	if err != nil {
		t.Fatalf("Get(forged-builtin) failed: %v", err)
	}
	if got.Builtin {
		t.Fatalf("expected persisted forged-builtin to have builtin=false")
	}

	if err := store.Delete("forged-builtin"); err != nil {
		t.Fatalf("expected Delete(forged-builtin) to succeed, got %v", err)
	}
}

func TestValidateRejectsInvalidEnvKeys(t *testing.T) {
	for _, badKey := range []string{"", "FOO;id", "123BAD", "BAD-KEY", "A B", "FOO=BAR"} {
		tpl := minimalValidTemplate("env-test")
		tpl.Env = map[string]string{badKey: "value"}
		if err := Validate(&tpl); !errors.Is(err, ErrInvalidTemplate) {
			t.Fatalf("expected ErrInvalidTemplate for env key %q, got %v", badKey, err)
		}
	}

	valid := minimalValidTemplate("env-valid")
	valid.Env = map[string]string{"_VALID_1": "ok", "FOO": "bar"}
	if err := Validate(&valid); err != nil {
		t.Fatalf("expected valid env keys accepted, got %v", err)
	}
}

func TestBuiltinComfyUIFingerprintCmd(t *testing.T) {
	cmdStr := builtinComfyUI().Snapshot.FingerprintCmd
	if strings.TrimSpace(cmdStr) == "" {
		t.Fatal("builtin comfyui FingerprintCmd is empty")
	}

	if out, err := exec.Command("bash", "-n", "-c", cmdStr).CombinedOutput(); err != nil {
		t.Fatalf("FingerprintCmd failed bash syntax check: %v\noutput: %s", err, string(out))
	}

	pyVerOut, err := exec.Command("python3", "-c", "import sys; print(f'{sys.version_info.major}{sys.version_info.minor}')").CombinedOutput()
	if err != nil {
		t.Fatalf("python3 unavailable: %v\noutput: %s", err, string(pyVerOut))
	}
	pyVer := strings.TrimSpace(string(pyVerOut))

	cases := []struct {
		name     string
		torchSrc string
		want     string
	}{
		{
			name:     "cuda 12.4",
			torchSrc: "class _V:\n    cuda = '12.4'\nversion = _V()\n",
			want:     fmt.Sprintf("py%s-cu124", pyVer),
		},
		{
			name:     "cuda none",
			torchSrc: "class _V:\n    cuda = None\nversion = _V()\n",
			want:     fmt.Sprintf("py%s-nocuda", pyVer),
		},
		{
			name:     "torch unavailable",
			torchSrc: "raise ImportError('no torch')\n",
			want:     fmt.Sprintf("py%s-nocuda", pyVer),
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			stubDir := t.TempDir()
			if err := os.WriteFile(filepath.Join(stubDir, "torch.py"), []byte(tc.torchSrc), 0o600); err != nil {
				t.Fatalf("write stub torch.py: %v", err)
			}
			cmd := exec.Command("bash", "-lc", cmdStr)
			cmd.Env = append(os.Environ(), "PYTHONPATH="+stubDir)
			out, err := cmd.CombinedOutput()
			if err != nil {
				t.Fatalf("FingerprintCmd failed: %v\noutput: %s", err, string(out))
			}
			got := strings.TrimSpace(string(out))
			if got != tc.want {
				t.Fatalf("expected %q, got %q", tc.want, got)
			}
			if !regexp.MustCompile(`^py\d{2,}-(cu\d+|nocuda)$`).MatchString(got) {
				t.Fatalf("fingerprint %q did not match expected format", got)
			}
		})
	}
}

func TestValidateRejectsInvalidIDsAndPaths(t *testing.T) {
	buf := make([]byte, 65)
	for i := range buf {
		buf[i] = 'a'
	}
	longID := string(buf)

	for _, id := range []string{"../evil", "UPPER", "", longID, "-bad", "has space"} {
		tpl := minimalValidTemplate(id)
		if err := Validate(&tpl); !errors.Is(err, ErrInvalidTemplate) {
			t.Fatalf("expected ErrInvalidTemplate for id %q, got %v", id, err)
		}
	}

	for _, badSnapPath := range []string{
		"/content",
		"/content/drive",
		"/content/drive/MyDrive/x",
		"/tmp/foo",
		"/content/../etc/passwd",
		"/content2/app",
	} {
		tpl := minimalValidTemplate("snap-test")
		tpl.Snapshot = SnapshotConfig{Enabled: true, Paths: []string{badSnapPath}}
		if err := Validate(&tpl); !errors.Is(err, ErrInvalidTemplate) {
			t.Fatalf("expected ErrInvalidTemplate for snapshot.path %q, got %v", badSnapPath, err)
		}
	}

	for _, badFilePath := range []string{"/etc/passwd", "/content", "/tmp/a.yaml", "relative/a.yaml", "/content/../etc/shadow"} {
		tpl := minimalValidTemplate("file-test")
		tpl.Drive = DriveConfig{
			Files: []RenderedFileSpec{{Path: badFilePath, Content: "x: 1"}},
		}
		if err := Validate(&tpl); !errors.Is(err, ErrInvalidTemplate) {
			t.Fatalf("expected ErrInvalidTemplate for drive.files[].path %q, got %v", badFilePath, err)
		}
	}

	for _, badPort := range []int{0, -1, 65536, 99999} {
		tpl := minimalValidTemplate("port-test")
		tpl.Ports = []PortSpec{{RemotePort: badPort}}
		if err := Validate(&tpl); !errors.Is(err, ErrInvalidTemplate) {
			t.Fatalf("expected ErrInvalidTemplate for remotePort %d, got %v", badPort, err)
		}
	}

	for _, badKey := range []string{"", "lowercase", "1STARTS_DIGIT", "BAD-KEY", "A B"} {
		tpl := minimalValidTemplate("param-test")
		tpl.Params = []TemplateParam{{Key: badKey, Label: "Bad", Type: "string"}}
		if err := Validate(&tpl); !errors.Is(err, ErrInvalidTemplate) {
			t.Fatalf("expected ErrInvalidTemplate for param key %q, got %v", badKey, err)
		}
	}

	// Duplicate param key
	dup := minimalValidTemplate("dup-param")
	dup.Params = []TemplateParam{
		{Key: "FOO", Label: "Foo 1", Type: "string"},
		{Key: "FOO", Label: "Foo 2", Type: "string"},
	}
	if err := Validate(&dup); !errors.Is(err, ErrInvalidTemplate) {
		t.Fatalf("expected ErrInvalidTemplate for duplicate param key, got %v", err)
	}
}

func TestValidateRejectsSecretInterpolationAndDefault(t *testing.T) {
	// Non-empty secret default
	tpl := minimalValidTemplate("secret-default")
	tpl.Params = []TemplateParam{
		{Key: "HF_TOKEN", Label: "HF Token", Type: "secret", Default: "hf_123"},
	}
	if err := Validate(&tpl); !errors.Is(err, ErrInvalidTemplate) {
		t.Fatalf("expected ErrInvalidTemplate for non-empty secret default, got %v", err)
	}

	// Empty string secret default should be allowed
	tplEmpty := minimalValidTemplate("secret-empty")
	tplEmpty.Params = []TemplateParam{
		{Key: "HF_TOKEN", Label: "HF Token", Type: "secret", Default: ""},
	}
	if err := Validate(&tplEmpty); err != nil {
		t.Fatalf("expected empty secret default allowed, got %v", err)
	}

	cases := []struct {
		name   string
		mutate func(*Template)
	}{
		{
			name: "drive.files[].content",
			mutate: func(t *Template) {
				t.Drive.Files = []RenderedFileSpec{{Path: "/content/app/cfg.yaml", Content: "token: {{param.HF_TOKEN}}"}}
			},
		},
		{
			name: "env",
			mutate: func(t *Template) {
				t.Env = map[string]string{"TOKEN": "{{param.HF_TOKEN}}"}
			},
		},
		{
			name: "snapshot.archiveDir",
			mutate: func(t *Template) {
				t.Snapshot.ArchiveDir = "{{driveRoot}}/{{param.HF_TOKEN}}"
			},
		},
		{
			name: "lifecycle.startScript",
			mutate: func(t *Template) {
				t.Lifecycle.StartScript = "echo {{param.HF_TOKEN}}"
			},
		},
		{
			name: "lifecycle.installScript",
			mutate: func(t *Template) {
				t.Lifecycle.InstallScript = "echo {{ param.HF_TOKEN }}"
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c := minimalValidTemplate("secret-interp")
			c.Params = []TemplateParam{{Key: "HF_TOKEN", Label: "HF Token", Type: "secret"}}
			tc.mutate(&c)
			if err := Validate(&c); !errors.Is(err, ErrInvalidTemplate) {
				t.Fatalf("expected ErrInvalidTemplate for secret interpolation in %s, got %v", tc.name, err)
			}
		})
	}
}

func TestSchemaSpecContainsCoreSections(t *testing.T) {
	spec := SchemaSpec()
	if len(spec) == 0 {
		t.Fatal("SchemaSpec returned empty map")
	}
	for _, key := range []string{
		"schemaVersion",
		"fields",
		"placeholders",
		"runModes",
		"snapshotRules",
		"secretRules",
		"examples",
	} {
		if _, ok := spec[key]; !ok {
			t.Fatalf("SchemaSpec missing required key %q", key)
		}
	}
}
