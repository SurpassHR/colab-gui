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
