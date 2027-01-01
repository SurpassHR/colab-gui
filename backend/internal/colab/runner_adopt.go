package colab

import (
	"context"
	"encoding/json"
	"fmt"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

const adoptMarker = "COLAB_GUI_ADOPT:"

const adoptSessionScript = `
import json, os, sys
from colab_cli.auth import AuthProvider, get_credentials
from colab_cli.client import Client, Prod
from colab_cli.state import SessionState, SettingsStore, StateStore

endpoint, name, auth_mode, sessions_path = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
provider = AuthProvider.ADC if auth_mode == "adc" else AuthProvider.OAUTH2
try:
    cfg_path = None if auth_mode == "adc" else os.path.expanduser("~/.colab-cli-oauth-config.json")
    creds = get_credentials(cfg_path, provider=provider)
    client = Client(Prod(), creds, use_public_api=False, settings_store=SettingsStore())
    assignment = next((a for a in client.list_assignments() if str(a.endpoint) == endpoint), None)
    if assignment is None:
        print("COLAB_GUI_ADOPT:" + json.dumps({"ok": False, "error": "assignment not found: " + endpoint}))
        raise SystemExit(2)
    info = assignment.runtime_proxy_info
    exp = None
    try:
        exp = info.expires_at()
    except Exception:
        exp = None
    state = SessionState(
        name=name,
        token=info.token,
        url=info.url,
        endpoint=assignment.endpoint,
        token_expires_at=exp,
        variant=getattr(assignment.variant, "name", str(assignment.variant)),
        accelerator=getattr(assignment.accelerator, "value", str(assignment.accelerator)),
        machine_shape=getattr(assignment.machine_shape, "name", str(assignment.machine_shape)),
    )
    StateStore(sessions_path).add(state)
    print("COLAB_GUI_ADOPT:" + json.dumps({
        "ok": True,
        "name": name,
        "endpoint": assignment.endpoint,
        "accelerator": state.accelerator,
        "variant": state.variant,
        "machine_shape": state.machine_shape,
    }))
except SystemExit:
    raise
except Exception as exc:
    print("COLAB_GUI_ADOPT:" + json.dumps({"ok": False, "error": str(exc)}))
    raise SystemExit(1)
`

var reEndpoint = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]*$`)

type AdoptResult struct {
	Endpoint    string `json:"endpoint"`
	Name        string `json:"name"`
	Accelerator string `json:"accelerator"`
	Variant     string `json:"variant,omitempty"`
	Shape       string `json:"machineShape,omitempty"`
}

func (r *Runner) AdoptSession(ctx context.Context, accountID, endpoint, name string) (AdoptResult, error) {
	endpoint = strings.TrimSpace(endpoint)
	if !reEndpoint.MatchString(endpoint) {
		return AdoptResult{}, fmt.Errorf("invalid colab session endpoint %q", endpoint)
	}
	if err := ValidateSessionName(name); err != nil {
		return AdoptResult{}, err
	}
	bin, err := r.ColabBinary()
	if err != nil {
		return AdoptResult{}, err
	}
	pyBin, pyArgs := pythonFromShebang(bin)
	settings, _ := r.store.LoadSettings()
	authMode := settings.AuthMode
	if authMode != "oauth2" {
		authMode = "adc"
	}
	args := append(pyArgs, "-c", adoptSessionScript, endpoint, name, authMode, r.store.SessionsPath(accountID))
	runCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(runCtx, pyBin, args...)
	cmd.Stdin = nil
	cmd.Env = append(cmd.Environ(), "NO_COLOR=1", "TERM=dumb")
	// Include ADC credentials via the same environment used for CLI commands.
	_, _, env, envErr := r.CommandArgs(accountID)
	if envErr == nil {
		cmd.Env = env
	}
	out, runErr := cmd.CombinedOutput()
	combined := SanitizeOutput(string(out))
	if LooksUnauthenticated(combined) {
		return AdoptResult{}, fmt.Errorf("%w: %s", ErrUnauthenticated, strings.TrimSpace(combined))
	}
	var payload struct {
		OK          bool   `json:"ok"`
		Error       string `json:"error"`
		Name        string `json:"name"`
		Endpoint    string `json:"endpoint"`
		Accelerator string `json:"accelerator"`
		Variant     string `json:"variant"`
		Shape       string `json:"machine_shape"`
	}
	found := false
	for _, line := range strings.Split(combined, "\n") {
		line = strings.TrimSpace(line)
		idx := strings.Index(line, adoptMarker)
		if idx < 0 {
			continue
		}
		if err := json.Unmarshal([]byte(line[idx+len(adoptMarker):]), &payload); err == nil {
			found = true
		}
	}
	if !found || !payload.OK {
		msg := payload.Error
		if msg == "" {
			msg = strings.TrimSpace(combined)
		}
		if msg == "" && runErr != nil {
			msg = runErr.Error()
		}
		if msg == "" {
			msg = "adopt session failed"
		}
		return AdoptResult{}, fmt.Errorf("adopt colab session %s: %s", endpoint, msg)
	}
	return AdoptResult{
		Endpoint:    payload.Endpoint,
		Name:        payload.Name,
		Accelerator: payload.Accelerator,
		Variant:     payload.Variant,
		Shape:       payload.Shape,
	}, nil
}
