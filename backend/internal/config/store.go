package config

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	dirMode  = 0o700
	fileMode = 0o600
)

type Settings struct {
	ProxyURL                   string  `json:"proxyUrl"`
	ColabBinaryPath            string  `json:"colabBinaryPath"`
	DefaultMountPath           string  `json:"defaultMountPath"`
	AutoForwardPorts           bool    `json:"autoForwardPorts"`
	AuthBrowserMode            string  `json:"authBrowserMode"`
	AuthMode                   string  `json:"authMode,omitempty"`
	SessionStartupTimeoutSec   int     `json:"sessionStartupTimeoutSec,omitempty"`
	TerminalShell              string  `json:"terminalShell"`
	TerminalAutoInstallZsh     bool    `json:"terminalAutoInstallZsh"`
	TerminalAutoInstallOhMyZsh bool    `json:"terminalAutoInstallOhMyZsh"`
	TerminalZshSyntaxHighlight bool    `json:"terminalZshSyntaxHighlighting"`
	TerminalZshAutosuggestions bool    `json:"terminalZshAutosuggestions"`
	TerminalZshRobbyrussell    bool    `json:"terminalZshRobbyrussellTheme"`
	TerminalLocale             string  `json:"terminalLocale"`
	TerminalFont               string  `json:"terminalFont"`
	TerminalFallbackFont       string  `json:"terminalFallbackFont"`
	TerminalFontSize           float64 `json:"terminalFontSize"`
	ShowWelcomePage            bool    `json:"showWelcomePage"`
	Language                   string  `json:"language"`
}

func DefaultSettings() Settings {
	return Settings{
		DefaultMountPath:           "/content/drive",
		AuthBrowserMode:            "chrome",
		AuthMode:                   "adc",
		SessionStartupTimeoutSec:   300,
		TerminalShell:              "zsh",
		TerminalAutoInstallZsh:     true,
		TerminalAutoInstallOhMyZsh: true,
		TerminalZshSyntaxHighlight: true,
		TerminalZshAutosuggestions: true,
		TerminalZshRobbyrussell:    true,
		TerminalLocale:             "C.UTF-8",
		TerminalFont:               "JetBrains Mono",
		TerminalFallbackFont:       "PingFang SC",
		TerminalFontSize:           12.5,
		ShowWelcomePage:            true,
		Language:                   "system",
	}
}

func normalizeTerminalSettings(cfg *Settings) {
	if cfg.TerminalShell != "bash" {
		cfg.TerminalShell = "zsh"
	}
	locale := strings.TrimSpace(cfg.TerminalLocale)
	if !isSafeLocale(locale) {
		locale = "C.UTF-8"
	}
	cfg.TerminalLocale = locale
	fontName := strings.TrimSpace(cfg.TerminalFont)
	if fontName == "" || len(fontName) > 100 {
		fontName = "JetBrains Mono"
	}
	cfg.TerminalFont = fontName
	fallbackFont := strings.TrimSpace(cfg.TerminalFallbackFont)
	if len(fallbackFont) > 100 {
		fallbackFont = "PingFang SC"
	}
	cfg.TerminalFallbackFont = fallbackFont
	if cfg.TerminalFontSize < 8 || cfg.TerminalFontSize > 40 {
		cfg.TerminalFontSize = 12.5
	}
}

func normalizeLanguage(cfg *Settings) {
	switch cfg.Language {
	case "system", "zh-CN", "en-US":
	default:
		cfg.Language = "system"
	}
}

func isSafeLocale(locale string) bool {
	if locale == "" || len(locale) > 64 {
		return false
	}
	for _, r := range locale {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') ||
			r == '.' || r == '_' || r == '-' || r == '@' {
			continue
		}
		return false
	}
	return true
}

type Account struct {
	ID                      string    `json:"id"`
	Email                   string    `json:"email"`
	DisplayName             string    `json:"displayName"`
	AvatarURL               string    `json:"avatarUrl,omitempty"`
	Browser                 string    `json:"browser,omitempty"`
	BrowserProfileDirectory string    `json:"browserProfileDirectory,omitempty"`
	CreatedAt               time.Time `json:"createdAt"`
}

type Store struct {
	root string
	mu   sync.RWMutex
}

func DefaultConfigDir() (string, error) {
	if env := os.Getenv("COLAB_GUI_CONFIG_DIR"); env != "" {
		return env, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("resolve home dir: %w", err)
	}
	return filepath.Join(home, ".config", "colab-gui"), nil
}

func NewStore(rootDir string) (*Store, error) {
	if rootDir == "" {
		var err error
		rootDir, err = DefaultConfigDir()
		if err != nil {
			return nil, err
		}
	}
	if err := os.MkdirAll(rootDir, dirMode); err != nil {
		return nil, fmt.Errorf("create config dir: %w", err)
	}
	_ = os.Chmod(rootDir, dirMode)
	for _, sub := range []string{"accounts", "ssh", "templates"} {
		p := filepath.Join(rootDir, sub)
		if err := os.MkdirAll(p, dirMode); err != nil {
			return nil, fmt.Errorf("create subdir %s: %w", sub, err)
		}
		_ = os.Chmod(p, dirMode)
	}
	return &Store{root: rootDir}, nil
}

func (s *Store) RootDir() string { return s.root }

func (s *Store) SSHKeyDir() string { return filepath.Join(s.root, "ssh") }

func (s *Store) TemplatesDir() string { return filepath.Join(s.root, "templates") }

func (s *Store) AccountDir(id string) string {
	return filepath.Join(s.root, "accounts", filepath.Base(id))
}

func (s *Store) ADCPath(id string) string {
	return filepath.Join(s.AccountDir(id), "adc.json")
}

func (s *Store) SessionsPath(id string) string {
	return filepath.Join(s.AccountDir(id), "sessions.json")
}

func (s *Store) DiscoveryPath() string { return filepath.Join(s.root, "desktop.json") }

func (s *Store) BrowserProfileDir(id string) string {
	return filepath.Join(s.AccountDir(id), "browser-profile")
}

func (s *Store) EnsureAccountDirs(id string) error {
	for _, d := range []string{s.AccountDir(id), s.BrowserProfileDir(id)} {
		if err := os.MkdirAll(d, dirMode); err != nil {
			return err
		}
		_ = os.Chmod(d, dirMode)
	}
	return nil
}

func NewAccountID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return "acc-" + hex.EncodeToString(b)
}

func WriteFilePrivate(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, dirMode); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer func() {
		_ = os.Remove(tmpName)
	}()
	if err := tmp.Chmod(fileMode); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmpName, path)
}

func (s *Store) settingsPath() string { return filepath.Join(s.root, "settings.json") }
func (s *Store) accountsPath() string { return filepath.Join(s.root, "accounts.json") }

func (s *Store) LoadSettings() (Settings, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	cfg := DefaultSettings()
	data, err := os.ReadFile(s.settingsPath())
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return cfg, nil
		}
		return cfg, err
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return DefaultSettings(), err
	}
	if cfg.DefaultMountPath == "" {
		cfg.DefaultMountPath = "/content/drive"
	}
	if cfg.AuthBrowserMode != "electron" && cfg.AuthBrowserMode != "chrome" {
		cfg.AuthBrowserMode = "chrome"
	}
	if cfg.AuthMode != "oauth2" {
		cfg.AuthMode = "adc"
	}
	if cfg.SessionStartupTimeoutSec <= 0 {
		cfg.SessionStartupTimeoutSec = 300
	}
	normalizeTerminalSettings(&cfg)
	normalizeLanguage(&cfg)
	return cfg, nil
}

func (s *Store) SaveSettings(cfg Settings) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if cfg.DefaultMountPath == "" {
		cfg.DefaultMountPath = "/content/drive"
	}
	if cfg.AuthBrowserMode != "electron" && cfg.AuthBrowserMode != "chrome" {
		cfg.AuthBrowserMode = "chrome"
	}
	if cfg.AuthMode != "oauth2" {
		cfg.AuthMode = "adc"
	}
	if cfg.SessionStartupTimeoutSec <= 0 {
		cfg.SessionStartupTimeoutSec = 300
	}
	normalizeTerminalSettings(&cfg)
	normalizeLanguage(&cfg)
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	return WriteFilePrivate(s.settingsPath(), data)
}

func (s *Store) ListAccounts() ([]Account, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.listAccountsLocked()
}

func (s *Store) listAccountsLocked() ([]Account, error) {
	data, err := os.ReadFile(s.accountsPath())
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []Account{}, nil
		}
		return nil, err
	}
	var list []Account
	if err := json.Unmarshal(data, &list); err != nil {
		return nil, err
	}
	if list == nil {
		list = []Account{}
	}
	return list, nil
}

func (s *Store) GetAccount(id string) (Account, bool, error) {
	list, err := s.ListAccounts()
	if err != nil {
		return Account{}, false, err
	}
	for _, a := range list {
		if a.ID == id {
			return a, true, nil
		}
	}
	return Account{}, false, nil
}

func (s *Store) SaveAccount(acct Account) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	list, err := s.listAccountsLocked()
	if err != nil {
		return err
	}
	if acct.CreatedAt.IsZero() {
		acct.CreatedAt = time.Now().UTC()
	}
	updated := false
	for i := range list {
		if list[i].ID == acct.ID || (acct.Email != "" && list[i].Email == acct.Email) {
			acct.ID = list[i].ID
			list[i] = acct
			updated = true
			break
		}
	}
	if !updated {
		list = append(list, acct)
	}
	if err := s.EnsureAccountDirs(acct.ID); err != nil {
		return err
	}
	data, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	return WriteFilePrivate(s.accountsPath(), data)
}

func (s *Store) DeleteAccount(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	list, err := s.listAccountsLocked()
	if err != nil {
		return err
	}
	filtered := make([]Account, 0, len(list))
	for _, a := range list {
		if a.ID != id {
			filtered = append(filtered, a)
		}
	}
	data, err := json.MarshalIndent(filtered, "", "  ")
	if err != nil {
		return err
	}
	if err := WriteFilePrivate(s.accountsPath(), data); err != nil {
		return err
	}
	_ = os.RemoveAll(s.AccountDir(id))
	return nil
}
