package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStorePermissionsAndAccountPaths(t *testing.T) {
	dir := t.TempDir()
	s, err := NewStore(filepath.Join(dir, "colab-gui"))
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}

	info, err := os.Stat(s.RootDir())
	if err != nil {
		t.Fatalf("stat root failed: %v", err)
	}
	if info.Mode().Perm() != 0o700 {
		t.Fatalf("expected root mode 0700, got %o", info.Mode().Perm())
	}

	tplInfo, err := os.Stat(s.TemplatesDir())
	if err != nil {
		t.Fatalf("stat templates dir failed: %v", err)
	}
	if tplInfo.Mode().Perm() != 0o700 {
		t.Fatalf("expected templates dir mode 0700, got %o", tplInfo.Mode().Perm())
	}

	acct := Account{ID: "acc1", Email: "alice@example.com", DisplayName: "Alice"}
	if err := s.SaveAccount(acct); err != nil {
		t.Fatalf("SaveAccount failed: %v", err)
	}

	acctFile := filepath.Join(s.RootDir(), "accounts.json")
	finfo, err := os.Stat(acctFile)
	if err != nil {
		t.Fatalf("stat accounts.json failed: %v", err)
	}
	if finfo.Mode().Perm() != 0o600 {
		t.Fatalf("expected accounts.json mode 0600, got %o", finfo.Mode().Perm())
	}

	got, err := s.ListAccounts()
	if err != nil {
		t.Fatalf("ListAccounts failed: %v", err)
	}
	if len(got) != 1 || got[0].Email != "alice@example.com" {
		t.Fatalf("unexpected accounts: %+v", got)
	}
}

func TestBuildSubprocessEnvSetsADCAndProxy(t *testing.T) {
	env := BuildSubprocessEnv([]string{"PATH=/usr/bin", "HTTP_PROXY=http://old"}, "/tmp/acc1/adc.json", "http://127.0.0.1:7890")
	m := map[string]string{}
	for _, kv := range env {
		k, v, ok := strings.Cut(kv, "=")
		if ok {
			m[k] = v
		}
	}
	if m["GOOGLE_APPLICATION_CREDENTIALS"] != "/tmp/acc1/adc.json" {
		t.Fatalf("missing ADC env: %+v", m)
	}
	if m["HTTP_PROXY"] != "http://127.0.0.1:7890" || m["HTTPS_PROXY"] != "http://127.0.0.1:7890" {
		t.Fatalf("proxy override not applied: %+v", m)
	}
}

func TestSettingsLanguageNormalization(t *testing.T) {
	dir := t.TempDir()
	s, err := NewStore(filepath.Join(dir, "colab-gui"))
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}

	cfg := DefaultSettings()
	if cfg.Language != "system" {
		t.Fatalf("expected default language system, got %q", cfg.Language)
	}

	cfg.Language = "en-US"
	if err := s.SaveSettings(cfg); err != nil {
		t.Fatalf("SaveSettings failed: %v", err)
	}
	loaded, err := s.LoadSettings()
	if err != nil {
		t.Fatalf("LoadSettings failed: %v", err)
	}
	if loaded.Language != "en-US" {
		t.Fatalf("expected en-US, got %q", loaded.Language)
	}

	cfg.Language = "klingon"
	if err := s.SaveSettings(cfg); err != nil {
		t.Fatalf("SaveSettings failed: %v", err)
	}
	loaded, err = s.LoadSettings()
	if err != nil {
		t.Fatalf("LoadSettings failed: %v", err)
	}
	if loaded.Language != "system" {
		t.Fatalf("expected invalid language to normalize to system, got %q", loaded.Language)
	}
}
