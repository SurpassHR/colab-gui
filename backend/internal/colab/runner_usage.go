package colab

import (
	"context"
	"encoding/json"
	"fmt"
	"os/exec"
	"strings"
	"time"
)

const usageMarker = "COLAB_GUI_USAGE:"

const fetchCcuInfoScript = `
import json, os, sys
from colab_cli.auth import AuthProvider, get_credentials
from colab_cli.client import Prod
from google.auth.transport.requests import AuthorizedSession

auth_mode = sys.argv[1]
provider = AuthProvider.ADC if auth_mode == "adc" else AuthProvider.OAUTH2
try:
    cfg_path = None if auth_mode == "adc" else os.path.expanduser("~/.colab-cli-oauth-config.json")
    creds = get_credentials(cfg_path, provider=provider)
    sess = AuthorizedSession(creds)
    url = Prod().domain.rstrip("/") + "/tun/m/ccu-info"
    resp = sess.get(
        url,
        params={"authuser": "0"},
        headers={"Accept": "application/json", "X-Colab-Client-Agent": "colab-cli"},
        timeout=20,
    )
    if not resp.ok:
        print("COLAB_GUI_USAGE:" + json.dumps({"ok": False, "error": f"HTTP {resp.status_code}: {resp.text[:200]}"}))
        raise SystemExit(1)
    body = resp.text
    if body.startswith(")]}'\n"):
        body = body[5:]
    parsed = json.loads(body)
    print("COLAB_GUI_USAGE:" + json.dumps({"ok": True, "data": parsed}))
except SystemExit:
    raise
except Exception as exc:
    print("COLAB_GUI_USAGE:" + json.dumps({"ok": False, "error": str(exc)}))
    raise SystemExit(1)
`

func (r *Runner) fetchCcuInfoJSON(ctx context.Context, accountID string) (UsageInfo, error) {
	bin, err := r.ColabBinary()
	if err != nil {
		return UsageInfo{}, err
	}
	pyBin, pyArgs := pythonFromShebang(bin)
	if !strings.Contains(strings.ToLower(pyBin), "python") && len(pyArgs) == 0 {
		return UsageInfo{}, fmt.Errorf("colab binary is not a python script")
	}
	settings, _ := r.store.LoadSettings()
	authMode := settings.AuthMode
	if authMode != "oauth2" {
		authMode = "adc"
	}
	args := append(pyArgs, "-c", fetchCcuInfoScript, authMode)
	runCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(runCtx, pyBin, args...)
	cmd.Stdin = nil
	_, _, env, envErr := r.CommandArgs(accountID)
	if envErr == nil {
		cmd.Env = env
	} else {
		cmd.Env = append(cmd.Environ(), "NO_COLOR=1", "TERM=dumb")
	}
	out, runErr := cmd.CombinedOutput()
	combined := SanitizeOutput(string(out))
	var wrapper struct {
		OK    bool            `json:"ok"`
		Error string          `json:"error"`
		Data  json.RawMessage `json:"data"`
	}
	found := false
	for _, line := range strings.Split(combined, "\n") {
		line = strings.TrimSpace(line)
		idx := strings.Index(line, usageMarker)
		if idx < 0 {
			continue
		}
		if err := json.Unmarshal([]byte(line[idx+len(usageMarker):]), &wrapper); err == nil {
			found = true
		}
	}
	if !found || !wrapper.OK || len(wrapper.Data) == 0 {
		msg := wrapper.Error
		if msg == "" && runErr != nil {
			msg = runErr.Error()
		}
		if msg == "" {
			msg = "ccu-info helper failed"
		}
		return UsageInfo{}, fmt.Errorf("fetch ccu-info: %s", msg)
	}
	return ParseCcuInfoJSON(wrapper.Data, r.now().UTC())
}
