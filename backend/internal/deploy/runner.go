package deploy

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"path"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/xmsthc/colab-gui/backend/internal/sshbus"
	"github.com/xmsthc/colab-gui/backend/internal/templates"
)

const (
	defaultFingerprintCmd = `python3 -c 'import sys, torch; v=f"{sys.version_info.major}{sys.version_info.minor}"; c=torch.version.cuda; print(f"py{v}-cu"+c.replace(".","") if c else f"py{v}-nocuda")' 2>/dev/null || python3 -c 'import sys; print(f"py{sys.version_info.major}{sys.version_info.minor}-nocuda")'`
	snapshotPathMarker    = "__COLAB_SNAPSHOT_PATH__="
)

var fingerprintInvalidRe = regexp.MustCompile(`[^a-zA-Z0-9._-]+`)

func runStream(ctx context.Context, client sshbus.Client, script string, emit func([]byte)) error {
	sess, err := client.NewSession()
	if err != nil {
		return fmt.Errorf("create ssh session: %w", err)
	}
	defer sess.Close()

	stdout, err := sess.StdoutPipe()
	if err != nil {
		return fmt.Errorf("stdout pipe: %w", err)
	}
	stderr, err := sess.StderrPipe()
	if err != nil {
		return fmt.Errorf("stderr pipe: %w", err)
	}

	stopWatch := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			_ = sess.Close()
		case <-stopWatch:
		}
	}()
	defer close(stopWatch)

	if err := sess.Start("bash -lc " + shellQuote(script)); err != nil {
		return fmt.Errorf("start remote script: %w", err)
	}

	var wg sync.WaitGroup
	copyPipe := func(r io.Reader) {
		defer wg.Done()
		if r == nil {
			return
		}
		buf := make([]byte, 4096)
		for {
			n, readErr := r.Read(buf)
			if n > 0 && emit != nil {
				chunk := make([]byte, n)
				copy(chunk, buf[:n])
				emit(chunk)
			}
			if readErr != nil {
				return
			}
		}
	}

	wg.Add(2)
	go copyPipe(stdout)
	go copyPipe(stderr)
	wg.Wait()

	return sess.Wait()
}

func runStreamResilient(ctx context.Context, client sshbus.Client, script string, emit func([]byte)) error {
	var err error
	for attempt := 0; ; attempt++ {
		err = runStream(ctx, client, script, emit)
		if err == nil || ctx.Err() != nil || !isConnectionError(err) || attempt >= len(retryBackoffs) {
			return err
		}
		if emit != nil {
			emit([]byte(fmt.Sprintf("\n[deploy] SSH connection interrupted (%v), retrying in %s (%d/%d)...\n", err, retryBackoffs[attempt], attempt+1, len(retryBackoffs)+1)))
		}
		timer := time.NewTimer(retryBackoffs[attempt])
		select {
		case <-timer.C:
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		}
	}
}

func runCommand(ctx context.Context, client sshbus.Client, cmd string) (string, error) {
	sess, err := client.NewSession()
	if err != nil {
		return "", fmt.Errorf("create ssh session: %w", err)
	}
	defer sess.Close()

	stopWatch := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			_ = sess.Close()
		case <-stopWatch:
		}
	}()
	defer close(stopWatch)

	out, err := sess.CombinedOutput(cmd)
	return string(out), err
}

func buildLinkScript(tpl templates.Template, vars renderVars) (string, error) {
	var b strings.Builder
	b.WriteString("set -euo pipefail\n")

	for _, dir := range tpl.Drive.EnsureDirs {
		rendered, err := renderString(dir, vars)
		if err != nil {
			return "", err
		}
		if strings.TrimSpace(rendered) == "" {
			continue
		}
		fmt.Fprintf(&b, "mkdir -p %s\n", shellQuote(rendered))
	}

	for _, s := range tpl.Drive.Symlinks {
		target, err := renderString(s.Target, vars)
		if err != nil {
			return "", err
		}
		link, err := renderString(s.Link, vars)
		if err != nil {
			return "", err
		}
		fmt.Fprintf(&b, "TARGET=%s\n", shellQuote(target))
		fmt.Fprintf(&b, "LINK=%s\n", shellQuote(link))
		b.WriteString(`mkdir -p "$TARGET"
mkdir -p "$(dirname "$LINK")"
if [ -L "$LINK" ] && [ "$(readlink "$LINK")" = "$TARGET" ]; then
  :
elif [ -d "$LINK" ] && [ ! -L "$LINK" ] && [ -z "$(ls -A "$LINK")" ]; then
  rmdir "$LINK"
  ln -sfn "$TARGET" "$LINK"
elif [ -e "$LINK" ] || [ -L "$LINK" ]; then
  BAK="${LINK}.colab-bak"
  if [ -e "$BAK" ] || [ -L "$BAK" ]; then
    BAK="${BAK}.$(date +%Y%m%d%H%M%S)"
  fi
  mv "$LINK" "$BAK"
  ln -sfn "$TARGET" "$LINK"
else
  ln -sfn "$TARGET" "$LINK"
fi
`)
	}

	for _, f := range tpl.Drive.Files {
		filePath, err := renderString(f.Path, vars)
		if err != nil {
			return "", err
		}
		cleaned := path.Clean(filePath)
		if !strings.HasPrefix(cleaned, "/content/") {
			return "", fmt.Errorf("%w: rendered file path %q must be under /content/", ErrInvalidParams, filePath)
		}
		content, err := renderString(f.Content, vars)
		if err != nil {
			return "", err
		}
		delim := pickHeredocDelimiter(content)
		fmt.Fprintf(&b, "mkdir -p \"$(dirname %s)\"\n", shellQuote(cleaned))
		fmt.Fprintf(&b, "cat <<'%s' > %s\n", delim, shellQuote(cleaned))
		b.WriteString(content)
		if len(content) > 0 && !strings.HasSuffix(content, "\n") {
			b.WriteByte('\n')
		}
		fmt.Fprintf(&b, "%s\n", delim)
	}

	return b.String(), nil
}

func pickHeredocDelimiter(content string) string {
	delim := "COLAB_EOF"
	for i := 0; ; i++ {
		candidate := delim
		if i > 0 {
			candidate = fmt.Sprintf("%s_%d", delim, i)
		}
		found := false
		for _, line := range strings.Split(content, "\n") {
			if line == candidate {
				found = true
				break
			}
		}
		if !found {
			return candidate
		}
	}
}

func probeFingerprint(ctx context.Context, client sshbus.Client, tpl templates.Template, vars renderVars) string {
	cmd := strings.TrimSpace(tpl.Snapshot.FingerprintCmd)
	if cmd == "" {
		cmd = defaultFingerprintCmd
	} else if rendered, err := renderString(cmd, vars); err == nil {
		cmd = rendered
	}
	out, err := runCommand(ctx, client, cmd)
	if err != nil {
		return "unknown"
	}
	return sanitizeFingerprint(out)
}

func sanitizeFingerprint(raw string) string {
	lines := strings.Split(raw, "\n")
	candidate := ""
	for i := len(lines) - 1; i >= 0; i-- {
		trimmed := strings.TrimSpace(lines[i])
		if trimmed != "" {
			candidate = trimmed
			break
		}
	}
	if candidate == "" {
		return "unknown"
	}
	cleaned := fingerprintInvalidRe.ReplaceAllString(candidate, "")
	if cleaned == "" {
		return "unknown"
	}
	return cleaned
}

func findSnapshot(ctx context.Context, client sshbus.Client, archiveDir, prefix, fingerprint string) (snapPath string, format string, found bool, err error) {
	base := path.Join(strings.TrimRight(archiveDir, "/"), prefix+"-"+fingerprint)
	zstPath := base + ".tar.zst"
	gzPath := base + ".tar.gz"
	checkCmd := fmt.Sprintf("if [ -s %s ]; then echo 'zst'; elif [ -s %s ]; then echo 'gz'; else echo 'none'; fi", shellQuote(zstPath), shellQuote(gzPath))
	out, err := runCommand(ctx, client, checkCmd)
	if err != nil {
		return "", "", false, err
	}
	switch strings.TrimSpace(out) {
	case "zst":
		return zstPath, "zst", true, nil
	case "gz":
		return gzPath, "gz", true, nil
	default:
		return "", "", false, nil
	}
}

func buildRestoreSnapshotScript(snapshotPath, format string) string {
	var b strings.Builder
	b.WriteString("set -euo pipefail\n")
	if format == "zst" || strings.HasSuffix(snapshotPath, ".tar.zst") {
		b.WriteString("if ! command -v zstd >/dev/null 2>&1; then (apt-get update -qq && apt-get install -y -qq zstd) >/dev/null 2>&1 || true; fi\n")
		fmt.Fprintf(&b, "zstd -dc %s | tar -xf - -C /\n", shellQuote(snapshotPath))
		return b.String()
	}
	fmt.Fprintf(&b, "gzip -dc %s | tar -xf - -C /\n", shellQuote(snapshotPath))
	return b.String()
}

func buildSaveSnapshotScript(archiveDir, prefix, fingerprint string, paths, excludes []string) (script string, zstTarget string, gzTarget string) {
	base := path.Join(strings.TrimRight(archiveDir, "/"), prefix+"-"+fingerprint)
	zstTarget = base + ".tar.zst"
	gzTarget = base + ".tar.gz"

	relPaths := make([]string, 0, len(paths))
	for _, p := range paths {
		rel := strings.TrimPrefix(path.Clean(p), "/")
		if rel != "" {
			relPaths = append(relPaths, shellQuote(rel))
		}
	}
	excludeFlags := make([]string, 0, len(excludes))
	for _, ex := range excludes {
		if strings.TrimSpace(ex) != "" {
			excludeFlags = append(excludeFlags, "--exclude="+shellQuote(ex))
		}
	}

	randBytes := make([]byte, 4)
	_, _ = rand.Read(randBytes)
	suffix := hex.EncodeToString(randBytes)

	var b strings.Builder
	b.WriteString("set -euo pipefail\n")
	fmt.Fprintf(&b, "mkdir -p %s\n", shellQuote(archiveDir))
	b.WriteString(`COMPRESS_TOOL="gzip"
if command -v zstd >/dev/null 2>&1; then
  COMPRESS_TOOL="zstd"
elif (apt-get update -qq && apt-get install -y -qq zstd) >/dev/null 2>&1 && command -v zstd >/dev/null 2>&1; then
  COMPRESS_TOOL="zstd"
fi
`)
	exclJoined := strings.Join(excludeFlags, " ")
	pathsJoined := strings.Join(relPaths, " ")
	fmt.Fprintf(&b, "if [ \"$COMPRESS_TOOL\" = \"zstd\" ]; then\n")
	fmt.Fprintf(&b, "  TARGET=%s\n", shellQuote(zstTarget))
	fmt.Fprintf(&b, "  TMP=\"${TARGET}.tmp-%s\"\n", suffix)
	b.WriteString("  trap 'rm -f \"$TMP\"' EXIT\n")
	fmt.Fprintf(&b, "  tar -C / %s -cf - %s | zstd -T0 -1 -o \"$TMP\"\n", exclJoined, pathsJoined)
	b.WriteString("else\n")
	fmt.Fprintf(&b, "  TARGET=%s\n", shellQuote(gzTarget))
	fmt.Fprintf(&b, "  TMP=\"${TARGET}.tmp-%s\"\n", suffix)
	b.WriteString("  trap 'rm -f \"$TMP\"' EXIT\n")
	fmt.Fprintf(&b, "  tar -C / %s -czf \"$TMP\" %s\n", exclJoined, pathsJoined)
	b.WriteString("fi\n")
	b.WriteString(`if [ -f "$TARGET" ]; then
  mv -f "$TARGET" "${TARGET}.prev"
fi
mv -f "$TMP" "$TARGET"
trap - EXIT
`)
	fmt.Fprintf(&b, "echo %s\"${TARGET}\"\n", snapshotPathMarker)
	return b.String(), zstTarget, gzTarget
}

func buildServiceStartScript(deployID, workdir, envPreamble, startScript string) string {
	pidFile := fmt.Sprintf("/tmp/colab-app-%s.pid", deployID)
	logFile := fmt.Sprintf("/tmp/colab-app-%s.log", deployID)

	var inner strings.Builder
	inner.WriteString("set -euo pipefail\n")
	if workdir != "" {
		fmt.Fprintf(&inner, "cd %s\n", shellQuote(workdir))
	}
	if envPreamble != "" {
		inner.WriteString(envPreamble)
		inner.WriteByte('\n')
	}
	inner.WriteString(startScript)
	if !strings.HasSuffix(startScript, "\n") {
		inner.WriteByte('\n')
	}

	var b strings.Builder
	b.WriteString("set -euo pipefail\n")
	fmt.Fprintf(&b, "PID_FILE=%s\n", shellQuote(pidFile))
	fmt.Fprintf(&b, "LOG_FILE=%s\n", shellQuote(logFile))
	b.WriteString(": > \"$LOG_FILE\"\nrm -f \"$PID_FILE\" \"${PID_FILE}.rc\"\n")
	if workdir != "" {
		fmt.Fprintf(&b, "cd %s\n", shellQuote(workdir))
	}
	fmt.Fprintf(&b, "nohup setsid bash -lc %s > \"$LOG_FILE\" 2>&1 < /dev/null &\n", shellQuote(inner.String()))
	b.WriteString("APP_PID=$!\n")
	b.WriteString("echo \"$APP_PID\" > \"$PID_FILE\"\n")
	b.WriteString("tail --pid=\"$APP_PID\" -n +1 -f \"$LOG_FILE\" &\n")
	b.WriteString("TAIL_PID=$!\n")
	b.WriteString("APP_RC=0\n")
	b.WriteString("wait \"$APP_PID\" || APP_RC=$?\n")
	b.WriteString("wait \"$TAIL_PID\" || true\n")
	b.WriteString("echo \"$APP_RC\" > \"${PID_FILE}.rc\"\n")
	b.WriteString("exit \"$APP_RC\"\n")
	return b.String()
}

func buildResumeServiceScript(deployID string, offset int64) string {
	pidFile := fmt.Sprintf("/tmp/colab-app-%s.pid", deployID)
	logFile := fmt.Sprintf("/tmp/colab-app-%s.log", deployID)
	if offset < 0 {
		offset = 0
	}

	var b strings.Builder
	b.WriteString("set -euo pipefail\n")
	fmt.Fprintf(&b, "PID_FILE=%s\n", shellQuote(pidFile))
	fmt.Fprintf(&b, "LOG_FILE=%s\n", shellQuote(logFile))
	b.WriteString(`RC_FILE="${PID_FILE}.rc"
if [ -f "$RC_FILE" ]; then
  exit "$(cat "$RC_FILE")"
fi
if [ ! -f "$PID_FILE" ]; then
  echo "service pid file missing" >&2
  exit 1
fi
APP_PID="$(cat "$PID_FILE")"
if ! kill -0 "$APP_PID" 2>/dev/null; then
  if [ -f "$RC_FILE" ]; then
    exit "$(cat "$RC_FILE")"
  fi
  echo "service process exited while reconnecting" >&2
  exit 1
fi
`)
	fmt.Fprintf(&b, "tail --pid=\"$APP_PID\" -c +%d -f \"$LOG_FILE\"\n", offset+1)
	return b.String()
}

func buildTaskStartScript(workdir, envPreamble, startScript string) string {
	var b strings.Builder
	b.WriteString("set -euo pipefail\n")
	if workdir != "" {
		fmt.Fprintf(&b, "cd %s\n", shellQuote(workdir))
	}
	if envPreamble != "" {
		b.WriteString(envPreamble)
		b.WriteByte('\n')
	}
	b.WriteString(startScript)
	if !strings.HasSuffix(startScript, "\n") {
		b.WriteByte('\n')
	}
	return b.String()
}

func runHealthcheck(ctx context.Context, client sshbus.Client, hc templates.HealthcheckConfig, vars renderVars) error {
	if hc.Type == "" || hc.Type == "none" {
		return nil
	}
	timeoutSec := hc.TimeoutSec
	if timeoutSec <= 0 {
		timeoutSec = 180
	}
	intervalSec := hc.IntervalSec
	if intervalSec <= 0 {
		intervalSec = 2
	}

	var probeCmd string
	switch hc.Type {
	case "http":
		renderedURL, err := renderString(hc.URL, vars)
		if err != nil {
			return err
		}
		probeCmd = fmt.Sprintf("curl -fsS --max-time 3 %s >/dev/null", shellQuote(renderedURL))
	case "tcp":
		probeCmd = fmt.Sprintf("python3 -c \"import socket; s=socket.create_connection(('127.0.0.1', %d), 3); s.close()\"", hc.Port)
	default:
		return fmt.Errorf("unsupported healthcheck type %q", hc.Type)
	}

	hctx, cancel := context.WithTimeout(ctx, time.Duration(timeoutSec)*time.Second)
	defer cancel()

	interval := time.Duration(intervalSec) * time.Second
	for {
		if _, err := runCommand(hctx, client, probeCmd); err == nil {
			return nil
		}
		timer := time.NewTimer(interval)
		select {
		case <-hctx.Done():
			timer.Stop()
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return fmt.Errorf("healthcheck timed out after %ds", timeoutSec)
		case <-timer.C:
		}
	}
}

func stopRemoteService(ctx context.Context, client sshbus.Client, deployID string, tpl templates.Template, envPreamble string, vars renderVars) error {
	var script string
	if strings.TrimSpace(tpl.Lifecycle.StopScript) != "" {
		renderedStop, err := renderString(tpl.Lifecycle.StopScript, vars)
		if err != nil {
			return err
		}
		var b strings.Builder
		b.WriteString("set -euo pipefail\n")
		if envPreamble != "" {
			b.WriteString(envPreamble)
			b.WriteByte('\n')
		}
		b.WriteString(renderedStop)
		script = "bash -lc " + shellQuote(b.String())
	} else {
		pidFile := fmt.Sprintf("/tmp/colab-app-%s.pid", deployID)
		script = fmt.Sprintf(`PID_FILE=%s
if [ -f "$PID_FILE" ]; then
  PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    kill -TERM -- "-$PID" 2>/dev/null || kill -TERM "$PID" 2>/dev/null || true
    for _ in 1 2 3 4 5; do
      if ! kill -0 "$PID" 2>/dev/null; then
        break
      fi
      sleep 1
    done
    if kill -0 "$PID" 2>/dev/null; then
      kill -KILL -- "-$PID" 2>/dev/null || kill -KILL "$PID" 2>/dev/null || true
    fi
  fi
  rm -f "$PID_FILE"
fi`, shellQuote(pidFile))
	}
	_, err := runCommand(ctx, client, script)
	return err
}
