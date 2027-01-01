package templates

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"

	"github.com/xmsthc/colab-gui/backend/internal/config"
)

const (
	dirMode         = 0o700
	idPattern       = `^[a-z0-9][a-z0-9_-]{0,63}$`
	paramKeyPattern = `^[A-Z][A-Z0-9_]{0,63}$`
	envKeyPattern   = `^[A-Za-z_][A-Za-z0-9_]*$`
)

var (
	idRegex            = regexp.MustCompile(idPattern)
	paramKeyRegex      = regexp.MustCompile(paramKeyPattern)
	envKeyRegex        = regexp.MustCompile(envKeyPattern)
	paramPlaceholderRe = regexp.MustCompile(`\{\{\s*param\.([A-Z][A-Z0-9_]{0,63})\s*\}\}`)

	validCategories = map[string]bool{
		"inference": true,
		"training":  true,
		"dev":       true,
		"other":     true,
	}
	validAccelerators = map[string]bool{
		"CPU":  true,
		"T4":   true,
		"L4":   true,
		"G4":   true,
		"A100": true,
		"H100": true,
		"V5E1": true,
		"V6E1": true,
	}
	validParamTypes = map[string]bool{
		"string":  true,
		"number":  true,
		"boolean": true,
		"secret":  true,
	}
	validRunModes = map[string]bool{
		"service": true,
		"task":    true,
	}
	validBindAddresses = map[string]bool{
		"127.0.0.1": true,
		"0.0.0.0":   true,
	}
	validProtocols = map[string]bool{
		"http": true,
		"tcp":  true,
	}
	validHealthcheckTypes = map[string]bool{
		"http": true,
		"tcp":  true,
		"none": true,
	}
)

type Store struct {
	dir string
	mu  sync.RWMutex
}

func NewStore(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, dirMode); err != nil {
		return nil, fmt.Errorf("create templates dir: %w", err)
	}
	_ = os.Chmod(dir, dirMode)

	s := &Store{dir: dir}
	if err := s.seedBuiltinComfyUI(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *Store) seedBuiltinComfyUI() error {
	target := s.templatePath("comfyui")
	if _, err := os.Stat(target); err == nil {
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("stat builtin comfyui template: %w", err)
	}

	tpl := builtinComfyUI()
	if err := Validate(&tpl); err != nil {
		return fmt.Errorf("validate builtin comfyui template: %w", err)
	}
	data, err := marshalTemplate(tpl)
	if err != nil {
		return err
	}
	return config.WriteFilePrivate(target, data)
}

func (s *Store) templatePath(id string) string {
	return filepath.Join(s.dir, id+".json")
}

func marshalTemplate(t Template) ([]byte, error) {
	data, err := json.MarshalIndent(t, "", "  ")
	if err != nil {
		return nil, err
	}
	return append(data, '\n'), nil
}

func (s *Store) List() ([]Template, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return nil, err
	}
	list := make([]Template, 0, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || strings.HasPrefix(name, ".") || !strings.HasSuffix(name, ".json") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(s.dir, name))
		if err != nil {
			return nil, err
		}
		var tpl Template
		if err := json.Unmarshal(data, &tpl); err != nil {
			return nil, fmt.Errorf("decode template %s: %w", name, err)
		}
		list = append(list, tpl)
	}
	sort.Slice(list, func(i, j int) bool {
		return list[i].ID < list[j].ID
	})
	return list, nil
}

func (s *Store) Get(id string) (Template, error) {
	if !idRegex.MatchString(id) {
		return Template{}, fmt.Errorf("%w: invalid template id %q", ErrInvalidTemplate, id)
	}
	s.mu.RLock()
	defer s.mu.RUnlock()

	return s.readLocked(id)
}

func (s *Store) readLocked(id string) (Template, error) {
	data, err := os.ReadFile(s.templatePath(id))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return Template{}, fmt.Errorf("%w: %s", ErrNotFound, id)
		}
		return Template{}, err
	}
	var tpl Template
	if err := json.Unmarshal(data, &tpl); err != nil {
		return Template{}, fmt.Errorf("decode template %s: %w", id, err)
	}
	return tpl, nil
}

func (s *Store) Upsert(t Template) (Template, error) {
	if err := Validate(&t); err != nil {
		return Template{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	t.Builtin = false
	if existing, err := s.readLocked(t.ID); err == nil && existing.Builtin {
		t.Builtin = true
	} else if err != nil && !errors.Is(err, ErrNotFound) {
		return Template{}, err
	}

	data, err := marshalTemplate(t)
	if err != nil {
		return Template{}, err
	}
	if err := config.WriteFilePrivate(s.templatePath(t.ID), data); err != nil {
		return Template{}, err
	}
	return t, nil
}

func (s *Store) Delete(id string) error {
	if !idRegex.MatchString(id) {
		return fmt.Errorf("%w: invalid template id %q", ErrInvalidTemplate, id)
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	existing, err := s.readLocked(id)
	if err != nil {
		return err
	}
	if existing.Builtin {
		return fmt.Errorf("%w: %s", ErrBuiltinTemplate, id)
	}
	if err := os.Remove(s.templatePath(id)); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("%w: %s", ErrNotFound, id)
		}
		return err
	}
	return nil
}

func Validate(t *Template) error {
	if t == nil {
		return fmt.Errorf("%w: template is nil", ErrInvalidTemplate)
	}
	if t.SchemaVersion != 1 {
		return fmt.Errorf("%w: schemaVersion must be 1, got %d", ErrInvalidTemplate, t.SchemaVersion)
	}
	if !idRegex.MatchString(t.ID) {
		return fmt.Errorf("%w: invalid id %q", ErrInvalidTemplate, t.ID)
	}
	if strings.TrimSpace(t.Name) == "" {
		return fmt.Errorf("%w: name is required", ErrInvalidTemplate)
	}

	if t.Category == "" {
		t.Category = "other"
	}
	if !validCategories[t.Category] {
		return fmt.Errorf("%w: invalid category %q", ErrInvalidTemplate, t.Category)
	}

	if t.Runtime.Accelerator == "" {
		t.Runtime.Accelerator = "T4"
	}
	if !validAccelerators[t.Runtime.Accelerator] {
		return fmt.Errorf("%w: invalid runtime.accelerator %q", ErrInvalidTemplate, t.Runtime.Accelerator)
	}

	secretKeys := map[string]bool{}
	seenKeys := map[string]bool{}
	for i := range t.Params {
		p := t.Params[i]
		if !paramKeyRegex.MatchString(p.Key) {
			return fmt.Errorf("%w: invalid param key %q", ErrInvalidTemplate, p.Key)
		}
		if seenKeys[p.Key] {
			return fmt.Errorf("%w: duplicate param key %q", ErrInvalidTemplate, p.Key)
		}
		seenKeys[p.Key] = true
		if !validParamTypes[p.Type] {
			return fmt.Errorf("%w: invalid param type %q for %s", ErrInvalidTemplate, p.Type, p.Key)
		}
		if p.Type == "secret" {
			if p.Default != nil {
				if s, ok := p.Default.(string); !ok || s != "" {
					return fmt.Errorf("%w: secret param %s must not define a non-empty default", ErrInvalidTemplate, p.Key)
				}
			}
			secretKeys[p.Key] = true
		}
	}

	for k := range t.Env {
		if !envKeyRegex.MatchString(k) {
			return fmt.Errorf("%w: invalid env key %q", ErrInvalidTemplate, k)
		}
	}

	for _, f := range t.Drive.Files {
		if !isStrictlyUnderContent(f.Path) {
			return fmt.Errorf("%w: drive.files[].path %q must be under /content/", ErrInvalidTemplate, f.Path)
		}
	}

	if t.Snapshot.ArchivePrefix == "" {
		t.Snapshot.ArchivePrefix = "env"
	}
	for _, p := range t.Snapshot.Paths {
		if !isStrictlyUnderContent(p) || isDrivePath(p) {
			return fmt.Errorf("%w: snapshot.paths entry %q must be under /content/ and not under /content/drive", ErrInvalidTemplate, p)
		}
	}

	if t.Lifecycle.Workdir == "" {
		t.Lifecycle.Workdir = "/content"
	}
	if t.Lifecycle.RunMode == "" {
		t.Lifecycle.RunMode = "service"
	}
	if !validRunModes[t.Lifecycle.RunMode] {
		return fmt.Errorf("%w: invalid lifecycle.runMode %q", ErrInvalidTemplate, t.Lifecycle.RunMode)
	}
	if strings.TrimSpace(t.Lifecycle.StartScript) == "" {
		return fmt.Errorf("%w: lifecycle.startScript is required", ErrInvalidTemplate)
	}

	for i := range t.Ports {
		p := &t.Ports[i]
		if p.RemotePort < 1 || p.RemotePort > 65535 {
			return fmt.Errorf("%w: ports[%d].remotePort %d out of range 1..65535", ErrInvalidTemplate, i, p.RemotePort)
		}
		if p.LocalPort < 0 || p.LocalPort > 65535 {
			return fmt.Errorf("%w: ports[%d].localPort %d out of range 0..65535", ErrInvalidTemplate, i, p.LocalPort)
		}
		if p.BindAddress == "" {
			p.BindAddress = "127.0.0.1"
		}
		if !validBindAddresses[p.BindAddress] {
			return fmt.Errorf("%w: invalid ports[%d].bindAddress %q", ErrInvalidTemplate, i, p.BindAddress)
		}
		if p.Protocol == "" {
			p.Protocol = "http"
		}
		if !validProtocols[p.Protocol] {
			return fmt.Errorf("%w: invalid ports[%d].protocol %q", ErrInvalidTemplate, i, p.Protocol)
		}
	}

	if t.Healthcheck.Type == "" {
		t.Healthcheck.Type = "none"
	}
	if !validHealthcheckTypes[t.Healthcheck.Type] {
		return fmt.Errorf("%w: invalid healthcheck.type %q", ErrInvalidTemplate, t.Healthcheck.Type)
	}
	if t.Healthcheck.TimeoutSec <= 0 {
		t.Healthcheck.TimeoutSec = 180
	}
	if t.Healthcheck.IntervalSec <= 0 {
		t.Healthcheck.IntervalSec = 2
	}
	if t.Healthcheck.Type == "http" && strings.TrimSpace(t.Healthcheck.URL) == "" {
		return fmt.Errorf("%w: healthcheck.url is required when type is http", ErrInvalidTemplate)
	}
	if t.Healthcheck.Type == "tcp" && (t.Healthcheck.Port < 1 || t.Healthcheck.Port > 65535) {
		return fmt.Errorf("%w: healthcheck.port %d out of range 1..65535", ErrInvalidTemplate, t.Healthcheck.Port)
	}

	if len(secretKeys) > 0 {
		if err := rejectSecretPlaceholders(t, secretKeys); err != nil {
			return err
		}
	}

	return nil
}

func isStrictlyUnderContent(raw string) bool {
	if raw == "" || !strings.HasPrefix(raw, "/") || strings.ContainsRune(raw, 0) {
		return false
	}
	cleaned := path.Clean(raw)
	return strings.HasPrefix(cleaned, "/content/")
}

func isDrivePath(raw string) bool {
	cleaned := path.Clean(raw)
	return cleaned == "/content/drive" || strings.HasPrefix(cleaned, "/content/drive/")
}

func rejectSecretPlaceholders(t *Template, secretKeys map[string]bool) error {
	check := func(field, value string) error {
		for _, match := range paramPlaceholderRe.FindAllStringSubmatch(value, -1) {
			key := match[1]
			if secretKeys[key] {
				return fmt.Errorf("%w: secret param %s cannot be interpolated in %s", ErrInvalidTemplate, key, field)
			}
		}
		return nil
	}

	if err := check("name", t.Name); err != nil {
		return err
	}
	if err := check("description", t.Description); err != nil {
		return err
	}
	if err := check("runtime.sessionNamePrefix", t.Runtime.SessionNamePrefix); err != nil {
		return err
	}
	if err := check("runtime.mountPath", t.Runtime.MountPath); err != nil {
		return err
	}
	for k, v := range t.Env {
		if err := check("env."+k, k); err != nil {
			return err
		}
		if err := check("env."+k, v); err != nil {
			return err
		}
	}
	for i, d := range t.Drive.EnsureDirs {
		if err := check(fmt.Sprintf("drive.ensureDirs[%d]", i), d); err != nil {
			return err
		}
	}
	for i, s := range t.Drive.Symlinks {
		if err := check(fmt.Sprintf("drive.symlinks[%d].target", i), s.Target); err != nil {
			return err
		}
		if err := check(fmt.Sprintf("drive.symlinks[%d].link", i), s.Link); err != nil {
			return err
		}
	}
	for i, f := range t.Drive.Files {
		if err := check(fmt.Sprintf("drive.files[%d].path", i), f.Path); err != nil {
			return err
		}
		if err := check(fmt.Sprintf("drive.files[%d].content", i), f.Content); err != nil {
			return err
		}
	}
	if err := check("snapshot.archiveDir", t.Snapshot.ArchiveDir); err != nil {
		return err
	}
	if err := check("snapshot.archivePrefix", t.Snapshot.ArchivePrefix); err != nil {
		return err
	}
	for i, p := range t.Snapshot.Paths {
		if err := check(fmt.Sprintf("snapshot.paths[%d]", i), p); err != nil {
			return err
		}
	}
	for i, e := range t.Snapshot.Excludes {
		if err := check(fmt.Sprintf("snapshot.excludes[%d]", i), e); err != nil {
			return err
		}
	}
	if err := check("snapshot.fingerprintCmd", t.Snapshot.FingerprintCmd); err != nil {
		return err
	}
	if err := check("lifecycle.workdir", t.Lifecycle.Workdir); err != nil {
		return err
	}
	if err := check("lifecycle.installScript", t.Lifecycle.InstallScript); err != nil {
		return err
	}
	if err := check("lifecycle.startScript", t.Lifecycle.StartScript); err != nil {
		return err
	}
	if err := check("lifecycle.stopScript", t.Lifecycle.StopScript); err != nil {
		return err
	}
	for i, p := range t.Ports {
		if err := check(fmt.Sprintf("ports[%d].label", i), p.Label); err != nil {
			return err
		}
	}
	if err := check("healthcheck.url", t.Healthcheck.URL); err != nil {
		return err
	}
	return nil
}
