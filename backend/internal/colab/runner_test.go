package colab

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/xmsthc/colab-gui/backend/internal/config"
)

func TestRunnerUsesIsolatedADCAndConfigFlags(t *testing.T) {
	store, err := config.NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	fakeBin := filepath.Join(t.TempDir(), "colab")
	if err := os.WriteFile(fakeBin, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = store.SaveSettings(config.Settings{ColabBinaryPath: fakeBin})

	r := NewRunner(store)
	_, args, env, err := r.CommandArgs("acc-1", "new", "-s", "train", "--gpu", "A100", "--high-mem")
	if err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(args, " ")
	wantPrefix := "--auth=adc --config " + store.SessionsPath("acc-1")
	if !strings.HasPrefix(joined, wantPrefix) {
		t.Fatalf("args %q missing prefix %q", joined, wantPrefix)
	}
	foundADC := false
	for _, kv := range env {
		if kv == "GOOGLE_APPLICATION_CREDENTIALS="+store.ADCPath("acc-1") {
			foundADC = true
		}
	}
	if !foundADC {
		t.Fatalf("GOOGLE_APPLICATION_CREDENTIALS not set")
	}
}

func TestParseUsageOutputAnd60sCacheInvalidation(t *testing.T) {
	raw := "Current balance: 120.50 compute units\nUsage rate: 2.50/hr\nActive assignments: 1\n"
	info, err := ParseUsageOutput(raw, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if info.PaidComputeUnitsBalance != 120.5 || info.ConsumptionRateHourly != 2.5 || info.AssignmentsCount != 1 {
		t.Fatalf("unexpected usage: %+v", info)
	}
	if info.EstimatedHoursRemaining == nil || *info.EstimatedHoursRemaining != 48.2 {
		t.Fatalf("unexpected estimated hours: %+v", info.EstimatedHoursRemaining)
	}

	store, _ := config.NewStore(t.TempDir())
	counterFile := filepath.Join(t.TempDir(), "count")
	fakeBin := filepath.Join(t.TempDir(), "colab")
	script := `#!/bin/sh
echo x >> ` + counterFile + `
printf "Current balance: 50.00 compute units\nUsage rate: 1.00/hr\nActive assignments: 1\n"
`
	if err := os.WriteFile(fakeBin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = store.SaveSettings(config.Settings{ColabBinaryPath: fakeBin})

	r := NewRunner(store)
	if _, err := r.GetUsage(context.Background(), "acc-1", false); err != nil {
		t.Fatal(err)
	}
	if _, err := r.GetUsage(context.Background(), "acc-1", false); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(counterFile)
	if strings.Count(string(data), "x") != 1 {
		t.Fatalf("expected 1 invocation due to 60s cache, got %d", strings.Count(string(data), "x"))
	}
	if _, err := r.GetUsage(context.Background(), "acc-1", true); err != nil {
		t.Fatal(err)
	}
	data, _ = os.ReadFile(counterFile)
	if strings.Count(string(data), "x") != 2 {
		t.Fatalf("expected 2 invocations after forceRefresh, got %d", strings.Count(string(data), "x"))
	}
}

func TestRunnerHardeningClassificationAndVersion(t *testing.T) {
	if err := ValidateSessionName("good-name_1.0"); err != nil {
		t.Fatalf("expected valid name, got %v", err)
	}
	if err := ValidateSessionName("-bad name"); err == nil {
		t.Fatalf("expected invalid session name error")
	}
	redacted := SanitizeOutput("\x1b[31merror\x1b[0m Bearer abc.def hf_abcdefghijklmnopqrstuvwxyz 1//refresh")
	if strings.Contains(redacted, "abc.def") || strings.Contains(redacted, "hf_") || strings.Contains(redacted, "1//refresh") {
		t.Fatalf("secrets not redacted: %q", redacted)
	}
	if strings.Contains(redacted, "\x1b") {
		t.Fatalf("ANSI not stripped: %q", redacted)
	}
	if !LooksUnauthenticated("google.auth.exceptions.RefreshError: invalid_grant") || !LooksUnauthenticated("HTTP 401") {
		t.Fatalf("expected unauthenticated detection")
	}
	if !LooksSSHBusy("An already-active ssh session exists") {
		t.Fatalf("expected ssh busy detection")
	}
	if !LooksAllocationRefused("Allocation refused (precondition failed)") {
		t.Fatalf("expected allocation refused detection")
	}
	if !LooksSessionExists("session already exists") {
		t.Fatalf("expected session exists detection")
	}
	if !LooksSessionMissing("No active session") {
		t.Fatalf("expected session missing detection")
	}

	store, _ := config.NewStore(t.TempDir())
	fakeBin := filepath.Join(t.TempDir(), "colab")
	if err := os.WriteFile(fakeBin, []byte("#!/bin/sh\necho 'Version: 0.8.1'\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = store.SaveSettings(config.Settings{ColabBinaryPath: fakeBin})
	v, err := NewRunner(store).Version(context.Background())
	if err != nil || v != "0.8.1" {
		t.Fatalf("unexpected version %q err=%v", v, err)
	}
}

func TestCreateSessionWaitsReadyAndSuppressesHighMemForL4(t *testing.T) {
	store, _ := config.NewStore(t.TempDir())
	argsFile := filepath.Join(t.TempDir(), "args")
	fakeBin := filepath.Join(t.TempDir(), "colab")
	script := `#!/bin/sh
echo "$*" >> ` + argsFile + `
case "$*" in
  *" new "*) echo "[colab] created" ;;
  *" exec "*) cat >/dev/null 2>&1 || true; echo COLAB_GUI_READY ;;
  *" sessions"*) echo "[train] m-s-1 | Hardware: L4 | Shape: Standard | Variant: GPU" ;;
esac
`
	if err := os.WriteFile(fakeBin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = store.SaveSettings(config.Settings{ColabBinaryPath: fakeBin, SessionStartupTimeoutSec: 5})
	sess, err := NewRunner(store).CreateSession(context.Background(), "acc-1", CreateSessionReq{Name: "train", Accelerator: "L4", HighMem: true})
	if err != nil {
		t.Fatalf("CreateSession failed: %v", err)
	}
	if sess.Name != "train" || sess.Accelerator != "L4" {
		t.Fatalf("unexpected session: %+v", sess)
	}
	data, _ := os.ReadFile(argsFile)
	if strings.Contains(string(data), "--high-mem") {
		t.Fatalf("L4 must not receive --high-mem: %s", data)
	}
	if !strings.Contains(string(data), "exec -s train") {
		t.Fatalf("expected readiness probe via exec: %s", data)
	}

	// Invalid session name must fail before spawning the CLI.
	if _, err := NewRunner(store).CreateSession(context.Background(), "acc-1", CreateSessionReq{Name: "../bad", Accelerator: "T4"}); err == nil {
		t.Fatalf("expected invalid name error")
	}
}

func TestParseSessionsOutputIncludesOrphanedRemoteSessions(t *testing.T) {
	raw := `[train] m-s-abc123 | Hardware: A100 | Shape: High-RAM | Variant: GPU
[?] m-s-orphan99 | Hardware: T4 | Shape: Standard | Variant: GPU
`
	parsed := ParseSessionsOutput(raw, "acc-1")
	if len(parsed) != 2 {
		t.Fatalf("expected 2 sessions, got %d: %+v", len(parsed), parsed)
	}
	if parsed[0].Name != "train" || parsed[0].RemoteOnly || !parsed[0].HighMem || parsed[0].Accelerator != "A100" {
		t.Fatalf("unexpected first session: %+v", parsed[0])
	}
	if parsed[1].Name != "m-s-orphan99" || !parsed[1].RemoteOnly || parsed[1].Endpoint != "m-s-orphan99" || parsed[1].Accelerator != "T4" {
		t.Fatalf("unexpected orphan session: %+v", parsed[1])
	}
}
