package colab

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/xmsthc/colab-gui/backend/internal/config"
)

const usageCacheTTL = 60 * time.Second

type SessionStateFile struct {
	Name         string `json:"name"`
	Token        string `json:"token"`
	URL          string `json:"url"`
	Endpoint     string `json:"endpoint"`
	Variant      string `json:"variant"`
	Accelerator  string `json:"accelerator"`
	MachineShape string `json:"machine_shape"`
}

type SessionInfo struct {
	Name         string `json:"name"`
	AccountID    string `json:"accountId"`
	Accelerator  string `json:"accelerator"`
	HighMem      bool   `json:"highMem"`
	Status       string `json:"status"`
	DriveMounted bool   `json:"driveMounted"`
	MountPath    string `json:"mountPath"`
	WebURL       string `json:"webUrl"`
	RemoteOnly   bool   `json:"remoteOnly,omitempty"`
	Endpoint     string `json:"endpoint,omitempty"`
}

var reSessionLine = regexp.MustCompile(`^\[([^\]]+)\]\s+(\S+)\s*\|\s*Hardware:\s*([^|]+)\|\s*Shape:\s*([^|]+)\|\s*Variant:\s*(\S+)`)

func ParseSessionsOutput(raw, accountID string) []SessionInfo {
	out := make([]SessionInfo, 0)
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		m := reSessionLine.FindStringSubmatch(line)
		if len(m) < 6 {
			continue
		}
		name := strings.TrimSpace(m[1])
		endpoint := strings.TrimSpace(m[2])
		hw := strings.ToUpper(strings.TrimSpace(m[3]))
		shape := strings.ToUpper(strings.TrimSpace(m[4]))
		remoteOnly := name == "?"
		if remoteOnly {
			name = endpoint
		}
		out = append(out, SessionInfo{
			Name:        name,
			AccountID:   accountID,
			Accelerator: hw,
			HighMem:     strings.Contains(shape, "HIGH"),
			Status:      "running",
			MountPath:   "/content/drive",
			WebURL:      fmt.Sprintf("https://colab.research.google.com/notebooks/empty.ipynb#datalabBackendUrl=https://colab.research.google.com/tun/m/%s", endpoint),
			RemoteOnly:  remoteOnly,
			Endpoint:    endpoint,
		})
	}
	return out
}

type CreateSessionReq struct {
	Name        string `json:"name"`
	Accelerator string `json:"accelerator"`
	HighMem     bool   `json:"highMem"`
}

type Runner struct {
	store      *config.Store
	mu         sync.Mutex
	usageCache map[string]UsageInfo
	mounted    map[string]string
	now        func() time.Time
}

func NewRunner(store *config.Store) *Runner {
	return &Runner{
		store:      store,
		usageCache: make(map[string]UsageInfo),
		mounted:    make(map[string]string),
		now:        time.Now,
	}
}

func (r *Runner) ColabBinary() (string, error) {
	if settings, err := r.store.LoadSettings(); err == nil && strings.TrimSpace(settings.ColabBinaryPath) != "" {
		if st, err := os.Stat(settings.ColabBinaryPath); err == nil && !st.IsDir() {
			return settings.ColabBinaryPath, nil
		}
	}
	if p, err := exec.LookPath("colab"); err == nil {
		return p, nil
	}
	if home, err := os.UserHomeDir(); err == nil {
		candidate := filepath.Join(home, ".local", "bin", "colab")
		if st, err := os.Stat(candidate); err == nil && !st.IsDir() {
			return candidate, nil
		}
	}
	return "", fmt.Errorf("colab CLI binary not found; install google-colab-cli or configure its path in Settings")
}

func (r *Runner) CommandArgs(accountID string, subcmd ...string) (string, []string, []string, error) {
	bin, err := r.ColabBinary()
	if err != nil {
		return "", nil, nil, err
	}
	if err := r.store.EnsureAccountDirs(accountID); err != nil {
		return "", nil, nil, err
	}
	settings, _ := r.store.LoadSettings()
	args := make([]string, 0, len(subcmd)+4)
	args = append(args, "--auth=adc", "--config", r.store.SessionsPath(accountID))
	args = append(args, subcmd...)
	env := config.BuildSubprocessEnv(os.Environ(), r.store.ADCPath(accountID), settings.ProxyURL)
	return bin, args, env, nil
}

func (r *Runner) Run(ctx context.Context, accountID string, subcmd ...string) (string, error) {
	bin, args, env, err := r.CommandArgs(accountID, subcmd...)
	if err != nil {
		return "", err
	}
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Env = env
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = strings.TrimSpace(stdout.String())
		}
		return stdout.String(), fmt.Errorf("colab %s failed: %w (%s)", strings.Join(subcmd, " "), err, msg)
	}
	return stdout.String(), nil
}

func (r *Runner) MarkDriveMounted(accountID, sessionName, mountPath string) {
	r.mu.Lock()
	r.mounted[accountID+"::"+sessionName] = mountPath
	r.mu.Unlock()
}

func (r *Runner) ReadSessionState(accountID, sessionName string) (SessionStateFile, error) {
	data, err := os.ReadFile(r.store.SessionsPath(accountID))
	if err != nil {
		return SessionStateFile{}, err
	}
	var all map[string]SessionStateFile
	if err := json.Unmarshal(data, &all); err != nil {
		return SessionStateFile{}, err
	}
	st, ok := all[sessionName]
	if !ok {
		return SessionStateFile{}, fmt.Errorf("session %q not found for account %s", sessionName, accountID)
	}
	return st, nil
}

func (r *Runner) ListSessions(ctx context.Context, accountID string) ([]SessionInfo, error) {
	var remoteSessions []SessionInfo
	syncCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
	if out, err := r.Run(syncCtx, accountID, "sessions"); err == nil {
		remoteSessions = ParseSessionsOutput(out, accountID)
	}
	cancel()

	data, err := os.ReadFile(r.store.SessionsPath(accountID))
	var all map[string]SessionStateFile
	if err == nil && len(bytes.TrimSpace(data)) > 0 {
		_ = json.Unmarshal(data, &all)
	} else if err != nil && !errors.Is(err, os.ErrNotExist) && len(remoteSessions) == 0 {
		return nil, err
	}

	out := make([]SessionInfo, 0, len(all)+len(remoteSessions))
	seenEndpoints := map[string]bool{}
	r.mu.Lock()
	defer r.mu.Unlock()
	for name, st := range all {
		accel := strings.ToUpper(st.Accelerator)
		if accel == "" || accel == "NONE" {
			accel = "CPU"
		}
		mountPath := r.mounted[accountID+"::"+name]
		driveMounted := mountPath != ""
		if mountPath == "" {
			mountPath = "/content/drive"
		}
		seenEndpoints[st.Endpoint] = true
		out = append(out, SessionInfo{
			Name:         name,
			AccountID:    accountID,
			Accelerator:  accel,
			HighMem:      strings.Contains(strings.ToUpper(st.MachineShape), "HIGH"),
			Status:       "running",
			DriveMounted: driveMounted,
			MountPath:    mountPath,
			WebURL:       fmt.Sprintf("https://colab.research.google.com/notebooks/empty.ipynb#datalabBackendUrl=https://colab.research.google.com/tun/m/%s", st.Endpoint),
			Endpoint:     st.Endpoint,
		})
	}
	for _, rs := range remoteSessions {
		if rs.Endpoint != "" && seenEndpoints[rs.Endpoint] {
			continue
		}
		out = append(out, rs)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func (r *Runner) CreateSession(ctx context.Context, accountID string, req CreateSessionReq) (SessionInfo, error) {
	name := strings.TrimSpace(req.Name)
	args := []string{"new"}
	if name != "" {
		args = append(args, "-s", name)
	}
	accel := strings.ToUpper(strings.TrimSpace(req.Accelerator))
	switch accel {
	case "", "CPU":
	case "V5E1", "V6E1":
		args = append(args, "--tpu", accel)
	default:
		args = append(args, "--gpu", accel)
	}
	if req.HighMem {
		args = append(args, "--high-mem")
	}
	if _, err := r.Run(ctx, accountID, args...); err != nil {
		return SessionInfo{}, err
	}
	r.InvalidateUsage(accountID)
	sessions, err := r.ListSessions(ctx, accountID)
	if err != nil {
		return SessionInfo{}, err
	}
	for _, s := range sessions {
		if s.Name == name {
			return s, nil
		}
	}
	if len(sessions) > 0 {
		return sessions[len(sessions)-1], nil
	}
	return SessionInfo{Name: name, AccountID: accountID, Accelerator: accel, HighMem: req.HighMem, Status: "running", MountPath: "/content/drive"}, nil
}

func (r *Runner) StopSession(ctx context.Context, accountID, sessionName string) error {
	_, err := r.Run(ctx, accountID, "stop", "-s", sessionName)
	r.InvalidateUsage(accountID)
	r.mu.Lock()
	delete(r.mounted, accountID+"::"+sessionName)
	r.mu.Unlock()
	return err
}

func (r *Runner) RestartKernel(ctx context.Context, accountID, sessionName string) error {
	_, err := r.Run(ctx, accountID, "restart-kernel", "-s", sessionName)
	return err
}

func (r *Runner) SessionWebURL(ctx context.Context, accountID, sessionName string) (string, error) {
	out, err := r.Run(ctx, accountID, "url", "-s", sessionName)
	if err != nil {
		return "", err
	}
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "https://") {
			return line, nil
		}
	}
	return "", fmt.Errorf("no URL returned for session %s", sessionName)
}

func (r *Runner) InvalidateUsage(accountID string) {
	r.mu.Lock()
	delete(r.usageCache, accountID)
	r.mu.Unlock()
}

func (r *Runner) GetUsage(ctx context.Context, accountID string, forceRefresh bool) (UsageInfo, error) {
	if !forceRefresh {
		r.mu.Lock()
		cached, ok := r.usageCache[accountID]
		r.mu.Unlock()
		if ok && r.now().Sub(cached.FetchedAt) < usageCacheTTL {
			return cached, nil
		}
	}
	out, err := r.Run(ctx, accountID, "usage")
	if err != nil {
		return UsageInfo{}, err
	}
	info, err := ParseUsageOutput(out, r.now().UTC())
	if err != nil {
		return UsageInfo{}, err
	}
	r.mu.Lock()
	r.usageCache[accountID] = info
	r.mu.Unlock()
	return info, nil
}
