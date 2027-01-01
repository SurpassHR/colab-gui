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
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/xmsthc/colab-gui/backend/internal/config"
)

const usageCacheTTL = 60 * time.Second

var (
	ErrUnauthenticated   = errors.New("colab: unauthenticated")
	ErrSessionExists     = errors.New("colab: session already exists")
	ErrAllocationRefused = errors.New("colab: allocation refused")
	ErrSSHBusy           = errors.New("colab: ssh session active")
	ErrSessionMissing    = errors.New("colab: session missing")
)

var (
	reANSI    = regexp.MustCompile(`\x1b\[[0-9;?]*[ -/]*[@-~]`)
	secretREs = []*regexp.Regexp{
		regexp.MustCompile(`\bya29\.[A-Za-z0-9._-]+`),
		regexp.MustCompile(`\b1//[A-Za-z0-9._-]+`),
		regexp.MustCompile(`\bhf_[A-Za-z0-9]{16,}`),
		regexp.MustCompile(`(?i)(Bearer\s+)[A-Za-z0-9._~+/=-]+`),
		regexp.MustCompile(`(?i)(code_challenge|state|authorization_code|refresh_token|access_token)=[^&\s"']+`),
	}
	reSessionName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$`)
)

func SanitizeOutput(s string) string {
	out := reANSI.ReplaceAllString(s, "")
	for _, re := range secretREs {
		pattern := re.String()
		if strings.Contains(pattern, "Bearer") {
			out = re.ReplaceAllString(out, `$1[redacted]`)
		} else if strings.Contains(pattern, "=") && strings.Contains(pattern, "|") {
			out = re.ReplaceAllString(out, `$1=[redacted]`)
		} else {
			out = re.ReplaceAllString(out, "[redacted]")
		}
	}
	return out
}

func ValidateSessionName(name string) error {
	if !reSessionName.MatchString(strings.TrimSpace(name)) {
		return fmt.Errorf("invalid session name %q: use letters, digits, dot, underscore or dash (1-64 chars)", name)
	}
	return nil
}

func OutputIndicates(err error, needles ...string) bool {
	if err == nil {
		return false
	}
	lower := strings.ToLower(SanitizeOutput(err.Error()))
	for _, n := range needles {
		if strings.Contains(lower, strings.ToLower(n)) {
			return true
		}
	}
	return false
}

func LooksUnauthenticated(text string) bool {
	lower := strings.ToLower(SanitizeOutput(text))
	for _, p := range []string{
		"to authorize colab-cli", "enter the authorization code", "unauthorized",
		"invalid_grant", "credentials were not found", "application default credentials",
		"reauthentication is needed", "no credentials", "unauthenticated", "http 401",
	} {
		if strings.Contains(lower, p) {
			return true
		}
	}
	return false
}

func LooksSSHBusy(text string) bool {
	lower := strings.ToLower(SanitizeOutput(text))
	return strings.Contains(lower, "already-active ssh session") || strings.Contains(lower, "ssh session limit reached")
}

func LooksSessionMissing(text string) bool {
	lower := strings.ToLower(SanitizeOutput(text))
	for _, p := range []string{"no active session", "session not found", "no such session", "not found", "unknown session", "does not exist", "is not running", "no session named"} {
		if strings.Contains(lower, p) {
			return true
		}
	}
	return false
}

func LooksSessionExists(text string) bool {
	lower := strings.ToLower(SanitizeOutput(text))
	return strings.Contains(lower, "already exists") || strings.Contains(lower, "session already") || strings.Contains(lower, "already running")
}

func LooksAllocationRefused(text string) bool {
	lower := strings.ToLower(SanitizeOutput(text))
	return strings.Contains(lower, "allocation refused") || strings.Contains(lower, "too many active sessions") || strings.Contains(lower, "precondition failed")
}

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

type AcceleratorSpec struct {
	ID               string   `json:"id"`
	Label            string   `json:"label"`
	Kind             string   `json:"kind"`
	VRAMGB           *int     `json:"vramGB,omitempty"`
	HighMemSupported bool     `json:"highMemSupported"`
	TierHint         string   `json:"tierHint"`
	CUPerHour        float64  `json:"cuPerHour"`
	CUPerHourHighMem *float64 `json:"cuPerHourHighMem,omitempty"`
	CURateNote       string   `json:"cuRateNote"`
}

func intPtr(v int) *int         { return &v }
func floatPtr(v float64) *float64 { return &v }

func AcceleratorsCatalog() []AcceleratorSpec {
	return []AcceleratorSpec{
		{ID: "T4", Label: "NVIDIA T4", Kind: "gpu", VRAMGB: intPtr(16), HighMemSupported: true, TierHint: "Free / Pro", CUPerHour: 1.17, CUPerHourHighMem: floatPtr(1.27), CURateNote: "~1.07–1.27 CU/h"},
		{ID: "L4", Label: "NVIDIA L4", Kind: "gpu", VRAMGB: intPtr(24), HighMemSupported: false, TierHint: "Pro", CUPerHour: 1.71, CURateNote: "~1.54–1.71 CU/h"},
		{ID: "G4", Label: "NVIDIA G4 (RTX PRO 6000)", Kind: "gpu", VRAMGB: intPtr(96), HighMemSupported: false, TierHint: "Pro / Pro+", CUPerHour: 6.71, CURateNote: "~6.4–6.7 CU/h"},
		{ID: "A100", Label: "NVIDIA A100", Kind: "gpu", VRAMGB: intPtr(40), HighMemSupported: true, TierHint: "Pro / Pro+", CUPerHour: 5.40, CUPerHourHighMem: floatPtr(6.77), CURateNote: "~5.3–7.5 CU/h"},
		{ID: "H100", Label: "NVIDIA H100", Kind: "gpu", VRAMGB: intPtr(80), HighMemSupported: false, TierHint: "Pro+", CUPerHour: 18.05, CURateNote: "~18.05 CU/h"},
		{ID: "V5E1", Label: "TPU v5e-1", Kind: "tpu", VRAMGB: intPtr(16), HighMemSupported: false, TierHint: "Pro / Pro+", CUPerHour: 2.92, CURateNote: "~2.92 CU/h"},
		{ID: "V6E1", Label: "TPU v6e-1", Kind: "tpu", VRAMGB: intPtr(32), HighMemSupported: false, TierHint: "Pro+", CUPerHour: 4.08, CURateNote: "~4.08 CU/h"},
		{ID: "CPU", Label: "CPU Runtime", Kind: "cpu", HighMemSupported: true, TierHint: "Free / Pro", CUPerHour: 0.08, CUPerHourHighMem: floatPtr(0.14), CURateNote: "Free tier unbilled; paid/high-mem ~0.08–0.14 CU/h"},
	}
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
	authMode := settings.AuthMode
	if authMode != "oauth2" {
		authMode = "adc"
	}
	args := make([]string, 0, len(subcmd)+4)
	args = append(args, "--auth="+authMode, "--config", r.store.SessionsPath(accountID))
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
		combined := SanitizeOutput(stdout.String() + "\n" + stderr.String())
		msg := strings.TrimSpace(combined)
		if msg == "" {
			msg = strings.TrimSpace(SanitizeOutput(stdout.String()))
		}
		wrapped := fmt.Errorf("colab %s failed: %w (%s)", strings.Join(subcmd, " "), err, msg)
		if LooksUnauthenticated(combined) {
			return stdout.String(), fmt.Errorf("%w: %v", ErrUnauthenticated, wrapped)
		}
		return stdout.String(), wrapped
	}
	return stdout.String(), nil
}

func (r *Runner) RunWithInput(ctx context.Context, accountID string, input string, subcmd ...string) (string, error) {
	bin, args, env, err := r.CommandArgs(accountID, subcmd...)
	if err != nil {
		return "", err
	}
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Env = env
	cmd.Stdin = strings.NewReader(input)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		combined := SanitizeOutput(stdout.String() + "\n" + stderr.String())
		msg := strings.TrimSpace(combined)
		wrapped := fmt.Errorf("colab %s failed: %w (%s)", strings.Join(subcmd, " "), err, msg)
		if LooksUnauthenticated(combined) {
			return stdout.String(), fmt.Errorf("%w: %v", ErrUnauthenticated, wrapped)
		}
		return stdout.String(), wrapped
	}
	return stdout.String(), nil
}

func (r *Runner) Version(ctx context.Context) (string, error) {
	out, err := r.Run(ctx, "", "version")
	if err != nil {
		return "", err
	}
	cleaned := strings.TrimSpace(SanitizeOutput(out))
	m := regexp.MustCompile(`(\d+\.\d+(?:\.\d+)*)`).FindStringSubmatch(cleaned)
	if len(m) >= 2 {
		return m[1], nil
	}
	return cleaned, nil
}

func (r *Runner) ExecPython(ctx context.Context, accountID, sessionName, code string, timeoutSec int) (string, error) {
	if timeoutSec <= 0 {
		timeoutSec = 30
	}
	return r.RunWithInput(ctx, accountID, code, "exec", "-s", sessionName, "--timeout", strconv.Itoa(timeoutSec))
}

func (r *Runner) WaitSessionReady(ctx context.Context, accountID, sessionName string, timeout time.Duration, interval time.Duration) error {
	if timeout <= 0 {
		timeout = time.Duration(300) * time.Second
	}
	if interval <= 0 {
		interval = 2 * time.Second
	}
	deadline := time.Now().Add(timeout)
	var lastErr error
	for {
		attemptCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
		out, err := r.ExecPython(attemptCtx, accountID, sessionName, "print('COLAB_GUI_READY')\n", 15)
		cancel()
		if err == nil && strings.Contains(out, "COLAB_GUI_READY") {
			return nil
		}
		if err != nil {
			lastErr = err
			if errors.Is(err, ErrUnauthenticated) {
				return err
			}
		} else {
			lastErr = fmt.Errorf("kernel probe returned no readiness marker")
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("session %q not ready after %s: %w", sessionName, timeout, lastErr)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(interval):
		}
	}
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
	if name != "" {
		if err := ValidateSessionName(name); err != nil {
			return SessionInfo{}, err
		}
	}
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
	noHighMem := accel == "L4" || accel == "V5E1" || accel == "V6E1"
	if req.HighMem && !noHighMem {
		args = append(args, "--high-mem")
	}
	if _, err := r.Run(ctx, accountID, args...); err != nil {
		text := err.Error()
		switch {
		case errors.Is(err, ErrUnauthenticated):
			return SessionInfo{}, err
		case LooksSessionExists(text):
			// Reuse the existing session.
		case LooksAllocationRefused(text):
			sessions, listErr := r.ListSessions(ctx, accountID)
			found := false
			if listErr == nil {
				for _, s := range sessions {
					if s.Name == name && name != "" {
						found = true
						break
					}
				}
			}
			if !found {
				return SessionInfo{}, fmt.Errorf("%w: %v", ErrAllocationRefused, err)
			}
		default:
			return SessionInfo{}, err
		}
	}
	r.InvalidateUsage(accountID)
	settings, _ := r.store.LoadSettings()
	timeout := time.Duration(settings.SessionStartupTimeoutSec) * time.Second
	if timeout <= 0 {
		timeout = 300 * time.Second
	}
	if name != "" {
		if err := r.WaitSessionReady(ctx, accountID, name, timeout, 2*time.Second); err != nil {
			return SessionInfo{}, err
		}
	}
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
	return SessionInfo{Name: name, AccountID: accountID, Accelerator: accel, HighMem: req.HighMem && !noHighMem, Status: "running", MountPath: "/content/drive"}, nil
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
	if info, err := r.fetchCcuInfoJSON(ctx, accountID); err == nil {
		r.mu.Lock()
		r.usageCache[accountID] = info
		r.mu.Unlock()
		return info, nil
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
