# Colab GUI Workbench Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the v1 Colab GUI desktop workbench (macOS & Linux Niri Wayland) backed by a single Go daemon orchestrating `google-colab-cli`, delivering multi-account isolation, Compute Units telemetry, isolated web-auth Google Drive mounting with system browser cookie import, single-connection multiplexed SSH persistent terminals, VS Code-style port forwarding, sidebar file tree, and a Dockview modular layout—while preserving clean HTTP/WebSocket interfaces for future standalone Web GUI support.

**Architecture:** A local Go 1.24+ backend serves all business logic strictly over HTTP REST + WebSocket/SSE on `127.0.0.1` (authenticated with a per-launch random token). Each Colab session uses `--auth=adc` (`GOOGLE_APPLICATION_CREDENTIALS`) + `--config` for multi-account isolation and maintains a single multiplexed `*ssh.Client` over `colab ssh --proxy-mode` to drive persistent PTY terminals, dynamic TCP port forwards, streaming file transfers, and VM telemetry without hitting Colab's `HTTP 429` SSH session limit. A React + TypeScript (`xterm.js` + `Dockview`) frontend talks solely to the Go API and delegates isolated auth windows / cookie injection through a minimal `PlatformBridge` backed by a thin Electron shell.

**Tech Stack:** Go 1.24+ (stdlib `net/http`, `coder/websocket`, `golang.org/x/crypto/ssh`, `creack/pty`, `gopsutil/v4/net`, `modernc.org/sqlite`), React 19 + TypeScript + Vite + Tailwind CSS + `@xterm/xterm` + `dockview` + Vitest, Electron (TypeScript, Wayland/Niri flags).

**Spec:** `docs/superpowers/specs/2026-12-31-colab-gui-design.md`

## Global Constraints

- **Target platforms (v1):** macOS (arm64/amd64) and Linux desktop (Wayland, specifically Niri compositor); native Wayland flags enabled in Electron; never depend on WebKitGTK or X11-only APIs.
- **Upstream CLI:** Invoke `google-colab-cli` (`>= 0.8.1`) strictly via `--auth=adc --config <account>/sessions.json` with `GOOGLE_APPLICATION_CREDENTIALS=<account>/adc.json`; never touch the OS keyring for `colab` CLI tokens or share `~/.config/colab-cli/sessions.json`.
- **Filesystem permissions:** Config root defaults to `~/.config/colab-gui/` (overridable via `COLAB_GUI_CONFIG_DIR`) with `0700` directories and `0600` credential/session files; OAuth tokens and browser master keys must never be sent to the frontend or persisted outside `adc.json`.
- **OAuth client config:** Extract `colab_cli/oauth_config.json` dynamically at runtime via the `colab` binary's shebang Python interpreter; never hardcode Google OAuth client secrets in this repository.
- **Single multiplexed SSH connection per session:** Never spawn separate `colab ssh` connections for multiple terminals, port forwards, or telemetry probes on the same session (Colab returns `HTTP 429 already-active-session`); Colab rejects `ssh-rsa`, so use `ed25519`/`ecdsa` only (auto-generating `~/.config/colab-gui/ssh/id_ed25519` when absent).
- **Web GUI interface preservation:** All business features must live behind standard HTTP REST + WebSocket/SSE APIs in Go; Electron IPC is strictly limited to `PlatformBridge` (isolated auth window, Colab web window, cookie injection, external Chrome fallback). Preserve `--host` and `--token` CLI flags on the Go server.
- **System browser cookie import boundaries:** Support Chrome, Chromium, Brave, Edge, and Firefox on macOS & Linux; filter strictly to Google/Colab/Drive domains (`.google.com`, `accounts.google.com`, `colab.research.google.com`, `drive.google.com`, `googleusercontent.com`); copy SQLite to a temp snapshot and delete it immediately; never copy full browser User Data directories; Safari is out of scope for v1.
- **Git hygiene:** Create git commits only if the repository is initialized and the user explicitly requests committing during execution.

## Review Focus

- **Expired/dropped Colab runtime during active multiplexing:** If a Colab VM shuts down or its WebSocket SSH bridge drops while terminals, port forwards, and telemetry probes are active, `sshbus` must clean up listeners/sessions without goroutine leaks or hot reconnect loops and report a clear disconnected status. (Pinned by Task 4 `TestBusDisconnectCleansUpWithoutLeak`)
- **Remote paths with spaces, parentheses, Unicode, or `..` traversal:** Dragged uploads or right-click downloads on paths like `/content/drive/MyDrive/my data (1).csv` must quote safely in SSH commands and encode URL segments cleanly without breaking slashes, while rejecting traversal escaping `/content`. (Pinned by Task 5 `TestFilesPathSanitizationAndSpaces`)
- **Locked browser SQLite DB and mixed-domain cookies:** Extracting cookies while Chrome/Firefox is running must snapshot DB + WAL safely without locking the browser, skip non-Google domains and malformed rows without failing the batch, and always delete temp files even on error. (Pinned by Task 6 `TestCookieExtractLockedDBAndDomainFilter`)
- **Local port collisions and dead remote ports during forwarding:** Forwarding a port whose default local port is already occupied must auto-increment when `localPort` is omitted (or return HTTP 409 when explicitly requested), and an unreachable remote port must close the incoming local TCP socket cleanly without killing the listener. (Pinned by Task 4 `TestPortForwardCollisionAndRemoteRefused`)
- **Corrupted or schema-mismatched Dockview `localStorage` state:** Loading invalid or outdated layout JSON from `localStorage` must catch errors and fall back to the default `IDE` preset instead of crashing to a blank screen. (Pinned by Task 7 `TestLayoutCorruptedStorageFallsBackToPreset`)

---

## File Structure Map

```text
colab-gui/
├── Makefile
├── backend/
│   ├── go.mod
│   ├── cmd/colab-gui-server/main.go
│   └── internal/
│       ├── config/          # store.go (0700/0600 paths, settings, accounts), proxy.go
│       ├── colab/           # oauth.go (dynamic oauth_config + token exchange), runner.go (CLI + usage cache)
│       ├── drivemount/      # manager.go (PTY drivemount, URL intercept, confirm)
│       ├── sshbus/          # keys.go (ed25519), bus.go (1 multiplexed *ssh.Client per session)
│       ├── terminal/        # manager.go (persistent PTY shells, 256KB ring buffer)
│       ├── ports/           # manager.go (dynamic TCP forwarder + detected ports state)
│       ├── files/           # client.go (Contents API listing/delete + SSH stream upload/download)
│       ├── telemetry/       # collector.go (VM CPU/RAM/GPU/Disk/ports probe + gopsutil local net + Colab RTT)
│       ├── browserimport/   # scanner.go (profile discovery), cookies.go (temp snapshot + decrypt + filter)
│       └── server/          # server.go, auth.go, events.go (SSE hub), handlers_*.go
├── frontend/
│   ├── package.json, tsconfig.json, vite.config.ts, index.html
│   └── src/
│       ├── api/             # client.ts, types.ts
│       ├── platform/        # bridge.ts (PlatformBridge: Electron vs future Web fallback)
│       ├── layout/          # presets.ts (IDE / Workbench / Compact + localStorage guard)
│       ├── panels/          # AccountsPanel.tsx, TerminalPanel.tsx, FileTreePanel.tsx, PortsPanel.tsx, TelemetryPanel.tsx
│       ├── modals/          # AddAccountModal.tsx, DriveMountModal.tsx, NewSessionModal.tsx, SettingsModal.tsx
│       └── App.tsx
└── desktop/
    ├── package.json, tsconfig.json
    └── src/
        ├── main.ts          # Electron lifecycle, Wayland/Niri flags, IPC handlers
        ├── preload.ts       # Minimal window.colabDesktop bridge
        ├── backendManager.ts# Spawn/healthcheck/stop local Go backend
        └── authWindow.ts    # Per-account BrowserWindow partition, cookie injection, Chrome fallback
```

---

### Task 1: Backend Core — Config Store, Proxy Builder & Loopback Auth Server

**Files:**
- Create: `backend/go.mod`
- Create: `backend/internal/config/store.go`
- Create: `backend/internal/config/proxy.go`
- Create: `backend/internal/server/auth.go`
- Create: `backend/internal/server/events.go`
- Create: `backend/internal/server/server.go`
- Create: `backend/cmd/colab-gui-server/main.go`
- Test: `backend/internal/config/store_test.go`
- Test: `backend/internal/server/auth_test.go`

**Interfaces:**
- Consumes: none
- Produces:
  - `config.NewStore(rootDir string) (*config.Store, error)`
  - `(*config.Store).LoadSettings() (config.Settings, error)`, `SaveSettings(config.Settings) error`
  - `(*config.Store).ListAccounts() ([]config.Account, error)`, `SaveAccount(config.Account) error`, `DeleteAccount(id string) error`
  - `(*config.Store).AccountDir(id string) string`, `ADCPath(id string) string`, `SessionsPath(id string) string`, `BrowserProfileDir(id string) string`, `SSHKeyDir() string`
  - `config.BuildHTTPClient(proxyOverride string, timeout time.Duration) *http.Client`
  - `config.BuildSubprocessEnv(baseEnv []string, adcPath string, proxyOverride string) []string`
  - `server.NewEventHub() *server.EventHub` with `Publish(evt server.Event)` and `ServeHTTP(w, r)` (SSE)
  - `server.New(cfg server.Options) *server.Server` (enforces `X-Colab-GUI-Token` header or `?token=` query param when token is set; binds `--host` default `127.0.0.1` and `--port` default `18765`, supporting `--port 0` ephemeral port printed as JSON `{"port":...,"token":...}` on stdout)

- [ ] **Step 1: Initialize Go module and write failing config & auth tests**

```go
// backend/internal/config/store_test.go
func TestStorePermissionsAndAccountPaths(t *testing.T) {
    dir := t.TempDir()
    s, err := NewStore(filepath.Join(dir, "colab-gui"))
    require.NoError(t, err)
    require.Equal(t, os.FileMode(0o700), mustMode(t, s.RootDir()))
    acct := Account{ID: "acc1", Email: "alice@example.com"}
    require.NoError(t, s.SaveAccount(acct))
    require.Equal(t, os.FileMode(0o600), mustMode(t, filepath.Join(s.RootDir(), "accounts.json")))
    got, err := s.ListAccounts()
    require.NoError(t, err)
    require.Len(t, got, 1)
    require.Equal(t, "alice@example.com", got[0].Email)
}

func TestBuildSubprocessEnvSetsADCAndProxy(t *testing.T) {
    env := BuildSubprocessEnv([]string{"PATH=/usr/bin"}, "/tmp/acc1/adc.json", "http://127.0.0.1:7890")
    assertEnv(t, env, "GOOGLE_APPLICATION_CREDENTIALS", "/tmp/acc1/adc.json")
    assertEnv(t, env, "HTTP_PROXY", "http://127.0.0.1:7890")
    assertEnv(t, env, "HTTPS_PROXY", "http://127.0.0.1:7890")
}
```

```go
// backend/internal/server/auth_test.go
func TestTokenMiddlewareRejectsMissingAndAcceptsHeaderOrQuery(t *testing.T) {
    h := WithTokenAuth("secret123", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) }))
    // missing -> 401; X-Colab-GUI-Token: secret123 -> 200; ?token=secret123 -> 200; /api/health -> 200
}
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && go test ./internal/config/... ./internal/server/...`
Expected: FAIL (missing packages/symbols)

- [ ] **Step 3: Implement `store.go`, `proxy.go`, `auth.go`, `events.go`, `server.go`, and `main.go`**

Create `backend/go.mod` targeting Go 1.24+. Implement `config.Store` with atomic temp-file writes (`0600`) inside `0700` dirs, `Settings` (`ColabBinaryPath`, `ProxyURL`, `DefaultMountPath`="/content/drive", `AutoForwardPorts`, `AuthBrowserMode`="electron"|"chrome"), and `GET/PUT /api/settings` + `GET /api/health` + `GET /api/events` (SSE). In `main.go`, support `--host` (default `127.0.0.1`), `--port` (default `18765`, `0` for OS-assigned), `--token`, and `--config-dir`, printing a single JSON readiness line `{"status":"ready","host":...,"port":...}` to stdout once listening.

- [ ] **Step 4: Run tests and verify pass**

Run: `cd backend && go test -v ./internal/config/... ./internal/server/...`
Expected: PASS

---

### Task 2: Backend Multi-Account OAuth, Colab CLI Runner & Compute Units Cache

**Files:**
- Create: `backend/internal/colab/oauth.go`
- Create: `backend/internal/colab/runner.go`
- Create: `backend/internal/colab/usage.go`
- Create: `backend/internal/server/handlers_accounts.go`
- Create: `backend/internal/server/handlers_sessions.go`
- Modify: `backend/internal/server/server.go` (wire routes)
- Test: `backend/internal/colab/oauth_test.go`
- Test: `backend/internal/colab/runner_test.go`

**Interfaces:**
- Consumes: `config.Store`, `config.BuildHTTPClient`, `config.BuildSubprocessEnv`
- Produces:
  - `colab.NewOAuthManager(store *config.Store, colabBin string) *colab.OAuthManager`
    - `StartAuth() (draftID string, authURL string, err error)`
    - `CompleteAuth(ctx context.Context, draftID, code string) (config.Account, error)`
  - `colab.NewRunner(store *config.Store) *colab.Runner`
    - `ColabBinary() (string, error)`
    - `CommandArgs(accountID string, subcmd ...string) (bin string, args []string, env []string, err error)`
    - `ListSessions(ctx context.Context, accountID string) ([]colab.SessionInfo, error)`
    - `CreateSession(ctx context.Context, accountID string, req colab.CreateSessionReq) (colab.SessionInfo, error)`
    - `StopSession(ctx context.Context, accountID, sessionName string) error`
    - `RestartKernel(ctx context.Context, accountID, sessionName string) error`
    - `SessionWebURL(ctx context.Context, accountID, sessionName string) (string, error)`
    - `GetUsage(ctx context.Context, accountID string, forceRefresh bool) (colab.UsageInfo, error)` (`PaidComputeUnitsBalance`, `ConsumptionRateHourly`, `AssignmentsCount`, `EstimatedHoursRemaining`, `FetchedAt`)

- [ ] **Step 1: Write failing unit tests for OAuth extraction/exchange, CLI arg isolation & usage parsing**

```go
// backend/internal/colab/oauth_test.go
func TestExtractOAuthConfigFromShebangAndExchangeCode(t *testing.T) {
    // Fake colab script with #!/usr/bin/env python3 (or mock helper) + httptest token & userinfo server
    // Verify StartAuth uses PUBLIC_SCOPES & redirect_uri=https://sdk.cloud.google.com/applicationdefaultauthcode.html
    // Verify CompleteAuth writes adc.json (0600) with type="authorized_user", quota_project_id="colab-cli", and registers email/avatar
}

// backend/internal/colab/runner_test.go
func TestRunnerUsesIsolatedADCAndConfigFlags(t *testing.T) {
    // Verify CommandArgs produces: ["--auth=adc", "--config", "<acct>/sessions.json", "new", "-s", "train", "--gpu", "A100", "--high-mem"]
    // Verify env contains GOOGLE_APPLICATION_CREDENTIALS=<acct>/adc.json
}

func TestParseUsageOutputAnd60sCacheInvalidation(t *testing.T) {
    // Input: "Current balance: 120.50 compute units\nUsage rate: 2.50/hr\nActive assignments: 1\n"
    // Assert PaidComputeUnitsBalance==120.5, ConsumptionRateHourly==2.5, AssignmentsCount==1, EstimatedHoursRemaining==48.2
    // Assert second call within 60s hits cache; forceRefresh=true or InvalidateUsage(accountID) refetches
}
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && go test ./internal/colab/...`
Expected: FAIL

- [ ] **Step 3: Implement `oauth.go`, `runner.go`, `usage.go`, and account/session HTTP handlers**

- `oauth.go`: Read line 1 shebang of resolved `colab` executable (falling back to `python3` on PATH if needed) and execute `-c "from importlib import resources; print(resources.files('colab_cli').joinpath('oauth_config.json').read_text())"` once (cached in memory). Never hardcode client secrets. Exchange code against `token_uri` and fetch `https://www.googleapis.com/oauth2/v2/userinfo` using `config.BuildHTTPClient`.
- `runner.go`: Parse local `<acct>/sessions.json` combined with `colab sessions`/`status` output; invalidate cached usage for `accountID` immediately after `CreateSession` and `StopSession`.
- `usage.go`: Parse `colab usage` output, compute `EstimatedHoursRemaining = balance / rate` when `rate > 0`, cache 60s per account.
- Wire REST endpoints:
  - `GET /api/accounts`, `DELETE /api/accounts/{id}`
  - `POST /api/accounts/auth/start`, `POST /api/accounts/auth/complete`
  - `GET /api/accounts/{id}/usage` (supports `?refresh=1`)
  - `GET /api/accounts/{id}/sessions`, `POST /api/accounts/{id}/sessions`, `DELETE /api/accounts/{id}/sessions/{name}`, `POST /api/accounts/{id}/sessions/{name}/restart`, `GET /api/accounts/{id}/sessions/{name}/url`

- [ ] **Step 4: Run tests to verify pass**

Run: `cd backend && go test -v ./internal/colab/... ./internal/server/...`
Expected: PASS

---

### Task 3: Backend Interactive Drive Mount Manager (PTY + URL Interception)

**Files:**
- Create: `backend/internal/drivemount/manager.go`
- Create: `backend/internal/server/handlers_mounts.go`
- Modify: `backend/internal/server/server.go`
- Test: `backend/internal/drivemount/manager_test.go`

**Interfaces:**
- Consumes: `colab.Runner`, `config.Store`, `server.EventHub`
- Produces:
  - `drivemount.NewManager(runner *colab.Runner, store *config.Store, hub *server.EventHub) *drivemount.Manager`
  - `(*drivemount.Manager).StartMount(ctx context.Context, accountID, sessionName, mountPath string) (jobID string, err error)`
  - `(*drivemount.Manager).Confirm(jobID string) error`
  - `(*drivemount.Manager).Cancel(jobID string) error`
  - Events published to `EventHub`: `drive_auth_required { mountJobId, accountId, sessionName, email, authUrl }`, `drive_mount_log { mountJobId, line }`, `drive_mounted { mountJobId, accountId, sessionName, mountPath }`, `drive_mount_failed { mountJobId, error }`

- [ ] **Step 1: Write failing tests with a fake PTY `colab drivemount` script**

```go
// backend/internal/drivemount/manager_test.go
func TestDriveMountInterceptsAuthURLAndResumesOnConfirm(t *testing.T) {
    // Fake colab script emits "[colab] REQUIRED: Google Drive Authorization needed.\nPlease visit:\n\nhttps://accounts.google.com/o/oauth2/auth?test=1\nPress Enter after you have granted access... "
    // Reads a line from stdin/tty, then prints "Mounted at /content/drive" and exits 0.
    // Assert drive_auth_required event arrives with exact authUrl & account email;
    // Call Confirm(jobID); assert drive_mounted event arrives within 2s.
}

func TestDriveMountAlreadyAuthorizedCompletesWithoutPrompt(t *testing.T) {
    // Fake colab script immediately prints "Mounted at /content/drive" and exits 0 -> drive_mounted event.
}
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && go test ./internal/drivemount/...`
Expected: FAIL

- [ ] **Step 3: Implement `drivemount/manager.go` and `handlers_mounts.go`**

Use `github.com/creack/pty` to spawn `colab --auth=adc --config <sessions.json> drivemount -s <session> <mountPath>` (default `/content/drive`). Scan PTY output line-by-line (handling `\r` and partial prompts) with regex `https://[^\s]+` after detecting `Google Drive Authorization needed` or `Please visit:`. Enforce a 10-minute job timeout matching `colab_cli`'s `INTERACTIVE_AUTOMATION_TIMEOUT_SEC = 600`. On `Confirm(jobID)`, write `"\n"` to the PTY master fd. Wire `POST /api/accounts/{id}/sessions/{name}/drivemount`, `POST /api/mounts/{jobId}/confirm`, and `DELETE /api/mounts/{jobId}`.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd backend && go test -v ./internal/drivemount/...`
Expected: PASS

---

### Task 4: Backend Multiplexed SSH Bus, Persistent Reattachable Terminals & Port Forwarding

**Files:**
- Create: `backend/internal/sshbus/keys.go`
- Create: `backend/internal/sshbus/bus.go`
- Create: `backend/internal/terminal/ringbuf.go`
- Create: `backend/internal/terminal/manager.go`
- Create: `backend/internal/ports/manager.go`
- Create: `backend/internal/server/handlers_terminals.go`
- Create: `backend/internal/server/handlers_ports.go`
- Modify: `backend/internal/server/server.go`
- Test: `backend/internal/sshbus/bus_test.go`
- Test: `backend/internal/terminal/manager_test.go`
- Test: `backend/internal/ports/manager_test.go`

**Interfaces:**
- Consumes: `colab.Runner`, `config.Store`, `server.EventHub`
- Produces:
  - `sshbus.EnsureSSHKey(keyDir string) (privPath, pubPath string, signer ssh.Signer, err error)` (prefers `~/.ssh/id_ed25519`, `~/.ssh/id_ecdsa`; auto-generates `ed25519` at `<keyDir>/id_ed25519` `0600` if absent; never uses RSA)
  - `sshbus.NewBus(runner *colab.Runner, store *config.Store) *sshbus.Bus`
    - `GetClient(ctx context.Context, accountID, sessionName string) (sshbus.Client, error)` (interface wrapping `NewSession()`, `Dial(n, addr)`, `Close()`, `Done() <-chan struct{}` for clean unit testing with in-process `golang.org/x/crypto/ssh` test server)
    - `CloseSession(accountID, sessionName string) error`
  - `terminal.NewManager(bus *sshbus.Bus) *terminal.Manager`
    - `Create(ctx context.Context, accountID, sessionName string, cols, rows int) (terminal.Info, error)`
    - `List() []terminal.Info`
    - `Attach(terminalID string) (replay []byte, out <-chan []byte, writeFn func([]byte) error, resizeFn func(cols, rows int) error, detach func(), err error)`
    - `Terminate(terminalID string) error`
  - `ports.NewManager(bus *sshbus.Bus, hub *server.EventHub) *ports.Manager`
    - `UpdateDetected(accountID, sessionName string, detected []ports.DetectedPort)` (triggers auto-forward if `Settings.AutoForwardPorts` is enabled)
    - `List(accountID, sessionName string) ports.SessionPorts`
    - `Forward(ctx context.Context, accountID, sessionName string, req ports.ForwardReq) (ports.ForwardRule, error)`
    - `Unforward(forwardID string) error`
    - `CleanupSession(accountID, sessionName string)`

- [ ] **Step 1: Write failing tests covering SSH multiplexing, disconnect cleanup, 256KB ring buffer reattach, and port forward collision/refused cases**

```go
// backend/internal/sshbus/bus_test.go
func TestBusReusesSingleClientPerSession(t *testing.T) { /* 2 concurrent GetClient calls yield same Client; only 1 dialer invocation */ }
func TestBusDisconnectCleansUpWithoutLeak(t *testing.T) {
    // Review Focus #1: close underlying transport mid-flight -> Done() closes, cached entry evicted, subsequent GetClient dials fresh without hanging or leaking goroutines
}

// backend/internal/terminal/manager_test.go
func TestTerminalRingBufferReplays256KBOnReattach(t *testing.T) {
    // Write 300KB of output, detach WS client (must NOT kill SSH session), reattach -> replay is exact last 256*1024 bytes and live I/O continues; Terminate kills session
}

// backend/internal/ports/manager_test.go
func TestPortForwardProxiesTrafficDynamically(t *testing.T) { /* echo server behind mock ssh Dial -> local TCP client echoes payload */ }
func TestPortForwardCollisionAndRemoteRefused(t *testing.T) {
    // Review Focus #4: bind a port beforehand -> Forward(remotePort=occupied, localPort=0) auto-increments to occupied+1;
    // Forward(remotePort=8000, localPort=occupied) returns ErrPortInUse (HTTP 409);
    // Remote Dial error closes local client conn cleanly while listener stays alive for subsequent connections.
}
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && go test ./internal/sshbus/... ./internal/terminal/... ./internal/ports/...`
Expected: FAIL

- [ ] **Step 3: Implement `keys.go`, `bus.go`, `ringbuf.go`, `terminal/manager.go`, `ports/manager.go`, and HTTP/WS handlers**

- `bus.go`: Wrap `colab --auth=adc --config <sessions.json> ssh --proxy-mode -s <session> --identity <privPath>` stdout/stdin into a `net.Conn` adapter, run `ssh.NewClientConn` (`User: "root"`, `ssh.PublicKeys(signer)`, `HostKeyCallback: ssh.InsecureIgnoreHostKey()` matching `colab ssh`), send periodic `keepalive@openssh.com` requests every 20s, evict client on transport close, and notify `ports.CleanupSession` on fatal disconnect.
- `terminal/manager.go`: Start each terminal on `sshClient.NewSession()` -> `RequestPty("xterm-256color", rows, cols, ...)` -> `Start("cd /content 2>/dev/null; exec ${SHELL:-/bin/bash} -l")`. Store output in a thread-safe 256 KB circular buffer (`262144` bytes). WS handler (`coder/websocket`) sends binary frames for PTY bytes and parses text JSON `{"type":"resize","cols":N,"rows":M}`.
- `ports/manager.go`: Listen on `<bindAddr>:<localPort>` (default `127.0.0.1`), dial `127.0.0.1:<remotePort>` over `sshClient.Dial`, `io.Copy` both ways.
- Wire endpoints:
  - `POST /api/terminals`, `GET /api/terminals`, `DELETE /api/terminals/{terminalId}`, `WS /api/ws/terminals/{terminalId}`
  - `GET /api/accounts/{id}/sessions/{name}/ports`, `POST /api/accounts/{id}/sessions/{name}/ports/forward`, `DELETE /api/accounts/{id}/sessions/{name}/ports/{forwardId}`

- [ ] **Step 4: Run tests to verify pass**

Run: `cd backend && go test -race -v ./internal/sshbus/... ./internal/terminal/... ./internal/ports/...`
Expected: PASS (with `-race` clean)

---

### Task 5: Backend Remote File Tree & Unified Telemetry Collector

**Files:**
- Create: `backend/internal/files/client.go`
- Create: `backend/internal/telemetry/collector.go`
- Create: `backend/internal/server/handlers_files.go`
- Create: `backend/internal/server/handlers_telemetry.go`
- Modify: `backend/internal/server/server.go`
- Test: `backend/internal/files/client_test.go`
- Test: `backend/internal/telemetry/collector_test.go`

**Interfaces:**
- Consumes: `config.Store`, `colab.Runner`, `sshbus.Bus`, `ports.Manager`
- Produces:
  - `files.NewService(store *config.Store, bus *sshbus.Bus) *files.Service`
    - `ListDir(ctx context.Context, accountID, sessionName, remotePath string) ([]files.Entry, error)`
    - `UploadStream(ctx context.Context, accountID, sessionName, remoteDir, filename string, r io.Reader) error`
    - `DownloadStream(ctx context.Context, accountID, sessionName, remotePath string, w io.Writer) (filename string, err error)`
    - `Delete(ctx context.Context, accountID, sessionName, remotePath string) error`
  - `telemetry.NewCollector(store *config.Store, runner *colab.Runner, bus *sshbus.Bus, portsMgr *ports.Manager) *telemetry.Collector`
    - `Snapshot(ctx context.Context, accountID, sessionName string) telemetry.Snapshot` (`VM: {CPU, MemUsed, MemTotal, GPUName, GPUUtil, GPUMemUsedMB, GPUMemTotalMB, DiskUsed, DiskTotal}`, `LocalNet: {TxBytesPerSec, RxBytesPerSec, Online, LatencyMs, ProxyActive}`, `Usage: colab.UsageInfo`, `DetectedPorts: []ports.DetectedPort`)

- [ ] **Step 1: Write failing tests for file path sanitization/streaming and VM+network+ports telemetry parsing**

```go
// backend/internal/files/client_test.go
func TestFilesPathSanitizationAndSpaces(t *testing.T) {
    // Review Focus #2:
    // Reject "../../etc/passwd" -> ErrInvalidPath (HTTP 400)
    // ListDir("/content/drive/MyDrive/my dir (1)") calls GET /api/contents/content/drive/MyDrive/my%20dir%20%281%29?authuser=0&colab-runtime-proxy-token=<tok>
    // UploadStream & DownloadStream round-trip binary bytes with filename "model (v2).bin" safely over mock sshbus exec without corrupting shell quoting
}

// backend/internal/telemetry/collector_test.go
func TestParseVMProbeWithGPUAndListeningPorts(t *testing.T) {
    // Feed realistic /proc/stat + /proc/meminfo + df + nvidia-smi + ss -tlnp output
    // Assert CPU%, RAM, Disk, GPU metrics parsed accurately; system port 22 & jupyter internal port filtered out while 7860 (python) and 6006 (tensorboard) are surfaced
}
func TestParseVMProbeCPURuntimeGracefulGPUFallback(t *testing.T) {
    // nvidia-smi absent -> GPUName="", GPUAvailable=false, no error
}
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && go test ./internal/files/... ./internal/telemetry/...`
Expected: FAIL

- [ ] **Step 3: Implement `files/client.go`, `telemetry/collector.go`, and handlers**

- `files/client.go`: Validate paths via `path.Clean` ensuring prefix `/content` (reject traversal). For `ListDir` & `Delete`, read `<acct>/sessions.json` (`url`, `token`) and call Jupyter Contents API with `?authuser=0&colab-runtime-proxy-token=<token>` (matching `colab_cli/contents.py`). For `UploadStream` / `DownloadStream`, stream directly over `sshbus` (`sh -c 'cat > "$1"' _ <remotePath>` and `sh -c 'cat "$1"' _ <remotePath>`) with O(1) memory, falling back to Contents API base64 if SSH is unavailable.
- `telemetry/collector.go`: Run a single lightweight shell probe over `sshbus` every 2–3s returning delimited sections for CPU, RAM, Disk, `nvidia-smi` (if present), and `ss -tlnp` (fallback `/proc/net/tcp`). Feed discovered user ports into `portsMgr.UpdateDetected(...)`. Sample local NIC counters via `gopsutil/v4/net.IOCounters(false)` and probe `HEAD https://colab.research.google.com` every 10s via `config.BuildHTTPClient` for `Online`/`LatencyMs`/`ProxyActive`.
- Wire endpoints:
  - `GET /api/accounts/{id}/sessions/{name}/files?path=/content`
  - `POST /api/accounts/{id}/sessions/{name}/files/upload?path=/content` (multipart stream)
  - `GET /api/accounts/{id}/sessions/{name}/files/download?path=...`
  - `DELETE /api/accounts/{id}/sessions/{name}/files?path=...`
  - `WS /api/ws/telemetry?accountId=...&session=...`

- [ ] **Step 4: Run tests to verify pass**

Run: `cd backend && go test -v ./internal/files/... ./internal/telemetry/...`
Expected: PASS

---

### Task 6: Backend System Browser Profile Scanner & Google-Domain Cookie Extractor

**Files:**
- Create: `backend/internal/browserimport/scanner.go`
- Create: `backend/internal/browserimport/cookies.go`
- Create: `backend/internal/browserimport/decrypt_darwin.go`
- Create: `backend/internal/browserimport/decrypt_linux.go`
- Create: `backend/internal/server/handlers_browser_import.go`
- Modify: `backend/internal/server/server.go`
- Test: `backend/internal/browserimport/cookies_test.go`

**Interfaces:**
- Consumes: `modernc.org/sqlite` (pure Go, zero CGO)
- Produces:
  - `browserimport.ScanProfiles() ([]browserimport.BrowserProfile, error)` (`ID`, `Browser` ("chrome"|"chromium"|"brave"|"edge"|"firefox"), `ProfileName`, `EmailHint`, `CookieDBPath`)
  - `browserimport.ExtractGoogleCookies(profile browserimport.BrowserProfile) ([]browserimport.Cookie, error)` (`URL`, `Name`, `Value`, `Domain`, `Path`, `Secure`, `HttpOnly`, `SameSite`, `ExpirationDate`)

- [ ] **Step 1: Write failing tests for Chromium `Local State` profile scanning, locked SQLite snapshot cleanup, AES-CBC decryption, and strict Google domain allowlist**

```go
// backend/internal/browserimport/cookies_test.go
func TestScanChromiumLocalStateExtractsProfileEmailHint(t *testing.T) {
    // Temp dir with fake Local State info_cache + Default/Cookies & Profile 1/Cookies -> returns both with display name & email hint
}

func TestCookieExtractLockedDBAndDomainFilter(t *testing.T) {
    // Review Focus #3:
    // Create real SQLite cookie DB with:
    //   1) .google.com encrypted v10 cookie (AES-128-CBC PBKDF2 with test password)
    //   2) accounts.google.com cookie
    //   3) bank.example.com cookie (MUST BE FILTERED OUT)
    //   4) malformed encrypted_value row (MUST BE SKIPPED, not fail batch)
    // Hold an open write transaction lock while calling ExtractGoogleCookies with injected key provider
    // Assert only Google-domain valid cookies returned AND temp snapshot file is removed afterward.
}
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && go test ./internal/browserimport/...`
Expected: FAIL

- [ ] **Step 3: Implement `scanner.go`, `cookies.go`, OS-specific key providers, and REST handlers**

- `scanner.go`: Discover standard macOS (`~/Library/Application Support/...`) and Linux (`~/.config/...`, `~/.mozilla/firefox/...`) paths for Chrome, Chromium, Brave, Edge, and Firefox (explicitly excluding Safari). Parse Chromium `Local State` `profile.info_cache` for human-readable profile name and `user_name` email hint.
- `cookies.go`: Copy `Cookies`/`cookies.sqlite` (and `-wal`/`-shm` if present) into `os.MkdirTemp`, `defer os.RemoveAll(tmpDir)`. Filter SQL query strictly to allowlisted domains (`host_key`/`host` matching `.google.com`, `google.com`, `accounts.google.com`, `colab.research.google.com`, `drive.google.com`, `.googleusercontent.com`). Decrypt Chromium `v10`/`v11` values using PBKDF2-HMAC-SHA1 + AES-128-CBC (salt `saltysalt`, 1003 iterations on macOS, 1 iteration on Linux, IV 16 spaces, stripping Chromium's 32-byte host-hash prefix when DB version `>= 24`). Never persist the retrieved keyring secret.
- `decrypt_darwin.go`: Invoke `security find-generic-password -w -s "<Browser> Safe Storage"` (standard macOS Keychain consent prompt).
- `decrypt_linux.go`: Try `secret-tool lookup application <browser>` (standard GNOME Keyring/KWallet), falling back to `"peanuts"`.
- Wire endpoints:
  - `GET /api/browser-import/profiles`
  - `POST /api/browser-import/extract` (`{ profileId }`) -> returns Google-domain cookies array (only over token-authenticated loopback API for Electron main process injection).

- [ ] **Step 4: Run tests to verify pass**

Run: `cd backend && go test -v ./internal/browserimport/...`
Expected: PASS

---

### Task 7: Frontend Foundation — Vite + React + Tailwind + API Client + `PlatformBridge` + Dockview Presets

**Files:**
- Create: `frontend/package.json`
- Create: `frontend/tsconfig.json`
- Create: `frontend/vite.config.ts`
- Create: `frontend/index.html`
- Create: `frontend/src/main.tsx`
- Create: `frontend/src/index.css`
- Create: `frontend/src/api/types.ts`
- Create: `frontend/src/api/client.ts`
- Create: `frontend/src/platform/bridge.ts`
- Create: `frontend/src/layout/presets.ts`
- Create: `frontend/src/App.tsx`
- Test: `frontend/src/layout/presets.test.ts`
- Test: `frontend/src/api/client.test.ts`

**Interfaces:**
- Consumes: Backend REST/WS/SSE contract from Tasks 1–6
- Produces:
  - `apiClient` (`src/api/client.ts`): typed methods for every backend endpoint + WS URL builder with token + SSE subscriber
  - `getPlatformBridge()` (`src/platform/bridge.ts`): `{ isDesktop: boolean; openAuthWindow(opts): Promise<AuthWindowResult>; openColabWeb(accountId, url): Promise<void>; injectBrowserCookies(accountId, cookies): Promise<{ imported: number }>; openExternalUrl(url): Promise<void> }`
  - `applyPreset(api: DockviewApi, preset: 'ide' | 'workbench' | 'compact')`, `loadSavedLayout(api: DockviewApi, storage: Storage)`, `saveLayout(api: DockviewApi, storage: Storage)`

- [ ] **Step 1: Scaffold `frontend/package.json` and write failing layout & API client tests**

```ts
// frontend/src/layout/presets.test.ts
test('TestLayoutCorruptedStorageFallsBackToPreset', () => {
  // Review Focus #5: localStorage contains "{broken json" -> loadSavedLayout catches error and applies 'ide' preset without throwing
});
test('applyPreset registers all 5 panel types for ide, workbench, and compact', () => {
  // Assert accounts, terminal, files, ports, telemetry panels are added in each preset
});
```

```ts
// frontend/src/api/client.test.ts
test('ApiClient attaches X-Colab-GUI-Token header and WS query token', () => {
  // Assert fetch called with X-Colab-GUI-Token and buildWsUrl appends ?token=...
});
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && pnpm install && pnpm test -- --run`
Expected: FAIL (missing modules)

- [ ] **Step 3: Implement `types.ts`, `client.ts`, `bridge.ts`, `presets.ts`, and `App.tsx` Dockview workbench shell**

Implement dark developer theme tokens in `index.css`, top toolbar in `App.tsx` with preset switcher (`IDE` / `Workbench` / `Compact`), "Panels" menu to restore any closed panel, Settings button, and Dockview container wiring the 5 panel component slots (stubbing panels cleanly until Tasks 8–10 replace them). Save layout changes on `onDidLayoutChange` (debounced 300ms) into `localStorage['colab-gui:layout:v1']`.

- [ ] **Step 4: Run tests and typecheck**

Run: `cd frontend && pnpm test -- --run && pnpm exec tsc --noEmit`
Expected: PASS

---

### Task 8: Frontend Accounts, Sessions, Compute Units & Auth / Drive Mount Modals

**Files:**
- Create: `frontend/src/panels/AccountsPanel.tsx`
- Create: `frontend/src/modals/AddAccountModal.tsx`
- Create: `frontend/src/modals/DriveMountModal.tsx`
- Create: `frontend/src/modals/NewSessionModal.tsx`
- Create: `frontend/src/modals/SettingsModal.tsx`
- Modify: `frontend/src/App.tsx` (wire `AccountsPanel` & modals + SSE `drive_auth_required`/`drive_mounted` events)
- Test: `frontend/src/panels/AccountsPanel.test.tsx`

**Interfaces:**
- Consumes: `apiClient`, `getPlatformBridge`
- Produces:
  - `AccountsPanel` component (displays accounts with Compute Units balance, `CU/hr`, active assignments, estimated remaining hours when `rate > 0`, per-account session list, New Session / Stop / Restart / Open Web Colab / Mount Drive / Open Terminal triggers)
  - `AddAccountModal` (supports optional "Import from System Browser" profile selector -> extracts Google cookies & injects into Electron partition before starting OAuth, plus standard OAuth flow)
  - `DriveMountModal` (handles `drive_auth_required` event -> launches isolated partition window or Chrome fallback, triggers `POST /api/mounts/:jobId/confirm`)

- [ ] **Step 1: Write failing component tests for Compute Units display & session/account actions**

```tsx
// frontend/src/panels/AccountsPanel.test.tsx
test('renders account Compute Units balance, burn rate, and estimated remaining hours', () => {
  // Mock account with balance=50.0, rate=2.0, assignments=1 -> renders "50.00 CU", "2.00/hr", "~25.0h"
  // Mock account with rate=0 -> renders "0.00/hr" without Infinity/NaN
});
test('clicking Mount Drive triggers drivemount API and opens DriveMountModal on auth event', () => { ... });
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && pnpm test -- --run src/panels/AccountsPanel.test.tsx`
Expected: FAIL

- [ ] **Step 3: Implement `AccountsPanel.tsx` and the 4 modals**

Wire `AccountsPanel` into Dockview and subscribe to SSE `drive_auth_required` / `drive_mounted` / `drive_mount_failed`. In `NewSessionModal`, expose CPU, GPU (`T4`, `L4`, `G4`, `A100`, `H100`), TPU (`V5E1`, `V6E1`), and `High-RAM` toggle. In `AddAccountModal`, include the system browser profile dropdown (`GET /api/browser-import/profiles` -> `POST /api/browser-import/extract` -> `bridge.injectBrowserCookies`) so users can pre-warm Google login before clicking Authorize.

- [ ] **Step 4: Run tests and typecheck**

Run: `cd frontend && pnpm test -- --run && pnpm exec tsc --noEmit`
Expected: PASS

---

### Task 9: Frontend Persistent Interactive SSH Terminal Panel (`xterm.js`)

**Files:**
- Create: `frontend/src/panels/TerminalPanel.tsx`
- Modify: `frontend/src/App.tsx` (auto-reattach existing `GET /api/terminals` panels on startup/reload)
- Test: `frontend/src/panels/TerminalPanel.test.tsx`

**Interfaces:**
- Consumes: `apiClient`, `@xterm/xterm`, `@xterm/addon-fit`, `@xterm/addon-web-links`
- Produces: `TerminalPanel` (Dockview panel bound to `terminalId`, `accountId`, `sessionName`)

- [ ] **Step 1: Write failing tests for terminal WS lifecycle (detach vs terminate, resize frame, reconnect)**

```tsx
// frontend/src/panels/TerminalPanel.test.tsx
test('unmounting TerminalPanel closes WebSocket without calling DELETE /api/terminals/:id', () => {
  // Ensures page reload / layout hide keeps backend PTY alive
});
test('clicking Terminate Terminal calls DELETE /api/terminals/:id', () => { ... });
test('sends JSON resize frame when panel dimensions change', () => { ... });
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && pnpm test -- --run src/panels/TerminalPanel.test.tsx`
Expected: FAIL

- [ ] **Step 3: Implement `TerminalPanel.tsx` and startup terminal reattach in `App.tsx`**

Mount `Terminal` with `FitAddon` + `WebLinksAddon`, connect `WebSocket` (`binaryType = 'arraybuffer'`) to `/api/ws/terminals/${terminalId}`, write incoming binary frames straight to `xterm.write(new Uint8Array(data))`, forward `xterm.onData` as binary/text frames, observe container & Dockview resize to send `{"type":"resize","cols":...,"rows":...}`, show subtle status indicator (`Connected` / `Reconnecting...` / `Exited`) and explicit `Terminate` action distinct from panel close/hide. On `App.tsx` mount, fetch `GET /api/terminals` and ensure every surviving backend terminal has an attached Dockview panel.

- [ ] **Step 4: Run tests and typecheck**

Run: `cd frontend && pnpm test -- --run && pnpm exec tsc --noEmit`
Expected: PASS

---

### Task 10: Frontend Sidebar File Tree, VS Code-Style Ports Panel & Live Telemetry Panel

**Files:**
- Create: `frontend/src/panels/FileTreePanel.tsx`
- Create: `frontend/src/panels/PortsPanel.tsx`
- Create: `frontend/src/panels/TelemetryPanel.tsx`
- Modify: `frontend/src/App.tsx` (wire all 3 panels + auto-refresh `/content/drive` on `drive_mounted` SSE)
- Test: `frontend/src/panels/FileTreePanel.test.tsx`
- Test: `frontend/src/panels/PortsPanel.test.tsx`
- Test: `frontend/src/panels/TelemetryPanel.test.tsx`

**Interfaces:**
- Consumes: `apiClient`, `getPlatformBridge`
- Produces: `FileTreePanel`, `PortsPanel`, `TelemetryPanel`

- [ ] **Step 1: Write failing tests for file drag-upload/context-menu download, port forwarding actions & telemetry rendering**

```tsx
// frontend/src/panels/FileTreePanel.test.tsx
test('dropping a file onto a folder calls upload API for that folder and refreshes', () => { ... });
test('right-clicking a file opens context menu with Download, Copy Path, and Delete', () => { ... });

// frontend/src/panels/PortsPanel.test.tsx
test('renders auto-detected ports with one-click Forward and active forwards with Open/Copy/Stop', () => { ... });

// frontend/src/panels/TelemetryPanel.test.tsx
test('renders VM CPU/GPU/Disk, Compute Units, and Local Network RTT/rates, handling CPU-only N/A GPU', () => { ... });
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && pnpm test -- --run src/panels/FileTreePanel.test.tsx src/panels/PortsPanel.test.tsx src/panels/TelemetryPanel.test.tsx`
Expected: FAIL

- [ ] **Step 3: Implement `FileTreePanel.tsx`, `PortsPanel.tsx`, and `TelemetryPanel.tsx`**

- `FileTreePanel`: Lazy-load `/content` children on expand, visual dropzone highlight on drag-over any folder or root, multi-file upload with per-file progress bar, right-click menu (`Download`, `Copy Path`, `Delete`, `Refresh`), auto-refresh root when `drive_mounted` event arrives.
- `PortsPanel`: Two clear sections—**Active Forwards** (local URL, bind `127.0.0.1` / `0.0.0.0` badge, Open in Browser, Copy URL, Stop) and **Detected Remote Ports** (port, process name, one-click Forward)—plus inline `+ Forward Port` form (remote port, optional local port, bind address selector).
- `TelemetryPanel`: Subscribe to `WS /api/ws/telemetry`, render compact progress bars for CPU %, RAM, GPU % + VRAM + model (or `N/A` on CPU/TPU), Disk used/total, active account Compute Units balance + `CU/hr` + est. remaining hours, and Local Network `↑`/`↓` throughput + Colab online status & RTT (ms) + proxy indicator.

- [ ] **Step 4: Run full frontend test suite and production build**

Run: `cd frontend && pnpm test -- --run && pnpm build`
Expected: All tests PASS and `frontend/dist/` builds cleanly

---

### Task 11: Electron Desktop Shell (macOS & Linux Niri Wayland + Isolated Partitions + Chrome Fallback)

**Files:**
- Create: `desktop/package.json`
- Create: `desktop/tsconfig.json`
- Create: `desktop/src/backendManager.ts`
- Create: `desktop/src/authWindow.ts`
- Create: `desktop/src/preload.ts`
- Create: `desktop/src/main.ts`
- Test: `desktop/src/authWindow.test.ts`

**Interfaces:**
- Consumes: Compiled Go binary (`backend/bin/colab-gui-server`), built `frontend/dist/` (or Vite dev server in dev mode)
- Produces:
  - `window.colabDesktop` (exact match for `frontend/src/platform/bridge.ts` `PlatformBridge`)
  - Per-account isolated `BrowserWindow` (`session.fromPartition("persist:account-" + accountId)`) with cleaned Chrome User-Agent, proxy sync (`sess.setProxy`), automatic OAuth code extraction on `sdk.cloud.google.com/applicationdefaultauthcode.html`, and cookie injection (`sess.cookies.set`)
  - External isolated Chrome/Chromium launcher (`--user-data-dir=<browserProfileDir> --app=<url>`) as one-click or settings-configured fallback if Google blocks embedded Electron login or requires hardware Passkeys

- [ ] **Step 1: Scaffold `desktop/package.json` and write failing unit tests for UA sanitization, Chrome binary discovery & auth URL allowlist**

```ts
// desktop/src/authWindow.test.ts
test('sanitizeChromeUserAgent removes Electron and app name tokens', () => {
  const ua = 'Mozilla/5.0 ... Chrome/134.0.0.0 Electron/35.0.0 Safari/537.36';
  expect(sanitizeChromeUserAgent(ua)).not.toContain('Electron/');
  expect(sanitizeChromeUserAgent(ua)).toContain('Chrome/134.0.0.0');
});
test('buildExternalChromeArgs includes --user-data-dir and --app', () => { ... });
test('isAllowedAuthUrl permits https Google/Colab hosts and rejects file:// or javascript:', () => { ... });
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd desktop && pnpm install && pnpm test -- --run`
Expected: FAIL

- [ ] **Step 3: Implement `backendManager.ts`, `authWindow.ts`, `preload.ts`, and `main.ts`**

- `main.ts`: On Linux, apply Wayland/Niri switches before `app.whenReady()` (`app.commandLine.appendSwitch('ozone-platform-hint', 'auto')` and `enable-features=UseOzonePlatform,WaylandWindowDecorations`). Spawn Go backend via `backendManager.ts` on `127.0.0.1` port `0` with a 32-byte crypto random token, pass `{ apiBaseUrl, token }` securely to renderer via `preload.ts`, and send `SIGTERM` (with 3s fallback `SIGKILL`) to the Go child process on `before-quit`.
- `authWindow.ts`: Enforce strict HTTPS allowlist on IPC `openAuthWindow` / `openColabWeb`; configure `session.fromPartition("persist:account-" + accountId)` with sanitized Chrome UA and active proxy settings; on `applicationdefaultauthcode.html`, read the displayed authorization code cleanly when available and return it to renderer while also allowing manual copy fallback; implement `injectBrowserCookies(accountId, cookies)` via `sess.cookies.set`; implement `openExternalChrome(profileDir, url, proxyUrl)` discovering Chrome/Chromium/Brave on macOS & Linux.

- [ ] **Step 4: Run tests and TypeScript compile**

Run: `cd desktop && pnpm test -- --run && pnpm build`
Expected: PASS

---

### Task 12: Unified Build Automation, Live Electron Google Sign-In Verification & End-to-End Smoke Check

**Files:**
- Create: `Makefile`
- Create: `README.md` (concise local dev, build, Linux Niri launch, and troubleshooting notes)

**Interfaces:**
- Consumes: `backend/`, `frontend/`, `desktop/`
- Produces: Single-command `make test`, `make build`, `make dev` targets

- [ ] **Step 1: Create root `Makefile` and `README.md`**

Targets:
- `make test`: runs `cd backend && go test -race ./...`, `cd frontend && pnpm test -- --run`, `cd desktop && pnpm test -- --run`.
- `make build`: compiles `backend/bin/colab-gui-server`, builds `frontend/dist/`, compiles `desktop/dist/`.
- `make dev`: runs Go backend, Vite dev server, and Electron pointing to dev frontend.

- [ ] **Step 2: Run complete automated test & build verification**

Run: `make test && make build`
Expected: Zero Go test/race failures, zero Frontend Vitest/tsc failures, zero Desktop test/tsc failures, all build artifacts generated cleanly.

- [ ] **Step 3: Perform live desktop verification checklist (first real-environment gate)**

Launch the built desktop app on the local macOS host (`make dev`) and verify:
1. Electron opens cleanly, spawns Go backend on `127.0.0.1`, healthcheck passes, and Dockview renders all 5 panels + 3 layout presets.
2. System browser profile scanner lists installed local browser profiles; Google-domain cookie import injects cleanly into an account's Electron partition.
3. Opening Google sign-in inside the Electron partition window either succeeds natively or cleanly triggers the isolated external Chrome/Chromium fallback (record observed behavior for the user).
4. Creating a Colab session, opening 2 simultaneous persistent SSH terminals + forwarding a test port + mounting Drive + checking VM/local telemetry + Compute Units balance all work over the single multiplexed SSH connection without `HTTP 429`.
