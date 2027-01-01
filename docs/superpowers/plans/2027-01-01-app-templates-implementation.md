# App Templates Quick-Deploy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add declarative JSON app-template quick deployment to `colab-gui`—with built-in reference `comfyui` template, Drive cold/hot storage & `.tar.zst` snapshot restore/save, interactive Drive mount handoff, real-time read-only xterm deployment log panel in the terminal area, auto port forwarding, and full MCP tooling for AI Agents.

**Architecture:** Two new Go backend packages (`internal/templates` for JSON storage, validation, builtin seeding, and self-describing schema; `internal/deploy` for the per-session deployment state machine, 256 KB secret-redacting ring buffer, SSH command runner over `sshbus.Bus`, Drive mount coordination, and port-forward lifecycle) expose HTTP REST, WebSocket log streaming, SSE `deployment_updated` events, and 10 new `colab_*` MCP tools. The React frontend extends `NewSessionModal` with a blank-vs-template creation toggle and dynamic parameter form, and registers a read-only `@xterm/xterm` `DeployLogPanel` docked inside the center terminal group alongside SSH terminals without modifying the fixed 5-panel layout.

**Tech Stack:** Go 1.24+ (stdlib `encoding/json`, `net/http`, `coder/websocket`, `golang.org/x/crypto/ssh`), React 19 + TypeScript + Vite + Tailwind CSS v4 + `@xterm/xterm` + `dockview` + Vitest.

**Spec:** `docs/superpowers/specs/2027-01-01-app-templates-design.md`

## Global Constraints

- **Zero new Go dependencies:** Use Go stdlib `encoding/json` for template files in `~/.config/colab-gui/templates/<id>.json` (`0700` dir, `0600` files via `config.WriteFilePrivate`).
- **Single multiplexed SSH connection:** All deployment commands, snapshot tar/untar streams, healthchecks, and log tailing must reuse `sshbus.Bus.GetClient`; never spawn a separate `colab ssh` process.
- **Unified declarative engine:** The built-in `comfyui` template must execute through the exact same declarative runner as user/Agent templates—zero special-case branches.
- **Builtin template protection:** Auto-seed `comfyui.json` only when missing on startup (never overwrite an existing file); reject `DELETE` on `builtin: true` templates with `400 Bad Request`.
- **Secret hygiene:** `type: "secret"` params must not have non-empty defaults, must be rejected in `{{param.<KEY>}}` placeholder interpolation, must be redacted (`***` for length `>= 4`) in log streams/ring buffers, and must never appear in `GET /api/deployments`, SSE, or disk files.
- **Runtime state boundary:** Deployment records live in memory only (256 KB ring buffer survives frontend reloads; no cross-restart disk persistence). Same `(accountId, sessionName)` allows at most one active deployment (including `running`), returning `409 Conflict` unless `replaceExisting: true`.
- **Drive cold/hot & path safety:** `snapshot.paths` must be under `/content` and never `/content` itself or `/content/drive*`; `drive.files[].path` must be under `/content`.
- **Git hygiene:** Do not commit unless explicitly requested by the user.

## Review Focus

- **Secret leakage through placeholder interpolation, runtime logs, or deployment API payloads:** A template referencing `{{param.HF_TOKEN}}` or setting a default on a `secret` param must fail validation; runtime output containing the secret value must be redacted to `***` in ring buffer/WS/MCP logs, and status endpoints must omit all secret values. *(Pinned by Task 1 `TestValidateRejectsSecretInterpolationAndDefault` & Task 2 `TestManagerRedactsSecretsInLogsAndStatus`)*
- **Drive mount canceled or failed while deployment is `awaiting_drive`:** If the user cancels `DriveMountModal` or OAuth fails, the deployment must immediately transition to `canceled`/`failed`, release the per-session concurrency lock, and never hang waiting for a mount event. *(Pinned by Task 2 `TestManagerDriveMountCancelReleasesLock`)*
- **First-install `saving_snapshot` failure or `forwarding_ports` collision after healthy startup:** A Drive quota/FUSE error during `saving_snapshot` must warn and continue to `linking`/`starting`; a `ports.ErrPortInUse` error during `forwarding_ports` after `healthcheck` passes must record `warnings[]`/`portErrors[]` and transition to `running` without killing the service. *(Pinned by Task 2 `TestManagerDegradesOnSnapshotAndPortForwardErrors`)*
- **Crashed remote `service` process & owned-vs-reused port cleanup:** When a running `service` exits unexpectedly, the PID watcher must transition `running` → `failed`, release the per-session lock, and call `Unforward` only on forward rules newly created by that deployment (leaving pre-existing reused rules untouched). *(Pinned by Task 2 `TestManagerServiceCrashReleasesLockAndCleansOwnedPorts`)*
- **Rapid redeploy (`replaceExisting: true`) & `NewSessionModal` session-creation failure:** Redeploying on a running session must stop the prior deployment cleanly before starting the replacement without racing into `409 Conflict`; if `createSession` fails in `NewSessionModal`, the modal must stay open showing the error rather than opening an orphan log tab. *(Pinned by Task 2 `TestManagerReplaceExistingStopsPrevious` & Task 6 `TestNewSessionModalKeepsOpenOnCreateError`)*

---

## File Structure Map

```text
backend/internal/
├── config/store.go                    # Modify: create templates/ (0700) & add TemplatesDir()
├── templates/                         # Create: declarative JSON template store & schema
│   ├── types.go                       # Template structs & sentinel errors
│   ├── builtin.go                     # Built-in comfyui reference template definition
│   ├── schema.go                      # Self-describing SchemaSpec() for API/MCP
│   ├── store.go                       # Load/Save/List/Get/Upsert/Delete/Validate
│   └── store_test.go                  # Unit tests
├── deploy/                            # Create: deployment orchestrator
│   ├── types.go                       # Deployment structs, statuses, errors, interfaces
│   ├── render.go                      # Placeholder interpolation & shell env export
│   ├── redact.go                      # Secret redactor wrapping 256 KB ring buffer & WS fan-out
│   ├── runner.go                      # Remote SSH helpers (drive link, snapshot zstd/gzip, service/task, healthcheck)
│   ├── manager.go                     # State machine, lock, Drive events, PID watcher, ports ownership
│   └── manager_test.go                # Unit tests with fake SSH/mount/ports
└── server/
    ├── handlers_templates.go          # Create: 11 REST/WS routes for templates & deployments
    ├── handlers_templates_test.go     # Create: HTTP & WS tests
    ├── server.go                      # Modify: wire templates.Store, deploy.Manager, hooks & routes
    ├── mcp.go                         # Modify: mention template tools in initialize instructions
    ├── mcp_tools.go                   # Modify: add 10 colab_* tools & hook colab_stop_session
    └── mcp_test.go                    # Modify: tests for all 10 new MCP tools

frontend/src/
├── api/
│   ├── types.ts                       # Modify: template & deployment types
│   ├── client.ts                      # Modify: template/deploy REST methods + deployment_updated SSE
│   └── client.test.ts                 # Modify: client tests
├── demo/
│   ├── mockStore.tsx                  # Modify: store state/actions, createSession -> Promise<SessionInfo | null>, Demo mock flow
│   └── mockStore.test.tsx             # Modify: mock deployment & createSession tests
├── modals/
│   ├── NewSessionModal.tsx            # Modify: blank/template toggle, dynamic params, keep-open on create error
│   └── NewSessionModal.test.tsx       # Create: modal tests
├── panels/
│   ├── DeployLogPanel.tsx             # Create: read-only xterm WS log panel + status/URL/action bar
│   ├── DeployLogPanel.test.tsx        # Create: panel tests
│   └── AccountsPanel.tsx              # Modify: lightweight deployment badge on session cards to reopen log tab
└── App.tsx                            # Modify: register deploy-log component, within-group opener, wire callbacks
```

---

### Task 1: Config `TemplatesDir` & `backend/internal/templates` Package

**Files:**
- Modify: `backend/internal/config/store.go`
- Create: `backend/internal/templates/types.go`
- Create: `backend/internal/templates/builtin.go`
- Create: `backend/internal/templates/schema.go`
- Create: `backend/internal/templates/store.go`
- Test: `backend/internal/templates/store_test.go`

**Interfaces:**
- Consumes: `config.WriteFilePrivate(path string, data []byte) error`
- Produces:
  - `(*config.Store).TemplatesDir() string` (ensured `0700` in `config.NewStore`)
  - `templates.ErrNotFound`, `templates.ErrBuiltinTemplate`, `templates.ErrInvalidTemplate`
  - Structs: `Template`, `RuntimeConfig`, `TemplateParam`, `DriveConfig`, `SymlinkSpec`, `RenderedFileSpec`, `SnapshotConfig`, `LifecycleConfig`, `PortSpec`, `HealthcheckConfig` (matching spec Section 3.2 JSON tags verbatim)
  - `templates.NewStore(dir string) (*templates.Store, error)`
  - `(*templates.Store).List() ([]Template, error)`
  - `(*templates.Store).Get(id string) (Template, error)`
  - `(*templates.Store).Upsert(t Template) (Template, error)`
  - `(*templates.Store).Delete(id string) error`
  - `templates.Validate(t *Template) error`
  - `templates.SchemaSpec() map[string]any`

- [ ] **Step 1: Write failing tests in `backend/internal/templates/store_test.go`**

```go
func TestStoreSeedsBuiltinComfyUIWithoutOverwriting(t *testing.T) {
    // NewStore(dir) creates comfyui.json with mode 0600, schemaVersion=1, builtin=true, accelerator=L4, port=8188.
    // Modify comfyui.json name via Upsert -> re-instantiate NewStore(dir) -> assert custom name preserved (not overwritten).
}

func TestStoreCRUDAndRejectDeleteBuiltin(t *testing.T) {
    // Upsert custom template "ai-toolkit" -> List returns ["ai-toolkit", "comfyui"] (or sorted) -> Get matches.
    // Delete("ai-toolkit") succeeds -> Get returns ErrNotFound.
    // Delete("comfyui") returns errors.Is(err, ErrBuiltinTemplate).
}

func TestValidateRejectsInvalidIDsAndPaths(t *testing.T) {
    // Reject IDs: "../evil", "UPPER", "", length > 64.
    // Reject snapshot.paths: "/content", "/content/drive", "/content/drive/MyDrive/x", "/tmp/foo".
    // Reject drive.files[].path outside "/content" (e.g. "/etc/passwd").
    // Reject ports outside 1..65535 and param keys not matching ^[A-Z][A-Z0-9_]{0,63}$.
}

func TestValidateRejectsSecretInterpolationAndDefault(t *testing.T) {
    // Param {Key:"HF_TOKEN", Type:"secret", Default:"hf_123"} -> ErrInvalidTemplate.
    // Param {Key:"HF_TOKEN", Type:"secret"} referenced as "{{param.HF_TOKEN}}" in drive.files[].content, env, snapshot.archiveDir, or lifecycle.startScript -> ErrInvalidTemplate.
}

func TestSchemaSpecContainsCoreSections(t *testing.T) {
    // SchemaSpec() returns non-empty map containing keys: schemaVersion, fields, placeholders, runModes, snapshotRules, secretRules, examples.
}
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && go test ./internal/templates/...`
Expected: FAIL (package does not exist)

- [ ] **Step 3: Implement `TemplatesDir` and `backend/internal/templates`**

1. In `backend/internal/config/store.go`, include `"templates"` in the subdir loop of `NewStore` (`0700`) and add `func (s *Store) TemplatesDir() string { return filepath.Join(s.root, "templates") }`.
2. In `types.go`, define all structs matching spec Section 3.2 with exact JSON tags (`schemaVersion`, `id`, `name`, `description`, `category`, `builtin`, `runtime`, `params`, `env`, `drive`, `snapshot`, `lifecycle`, `ports`, `healthcheck`). Define sentinel errors `ErrNotFound`, `ErrBuiltinTemplate`, `ErrInvalidTemplate`.
3. In `builtin.go`, define `builtinComfyUI() Template` matching spec Section 3.4 verbatim (`schemaVersion: 1`, `id: "comfyui"`, `builtin: true`, `accelerator: "L4"`, `requireDrive: true`, `INSTALL_MANAGER`/`EXTRA_ARGS`/`HF_TOKEN`, `extra_model_paths.yaml`, `output`/`input`/`user` symlinks, `snapshot` for `/content/ComfyUI` & `/content/.venvs/comfyui`, `uv venv --system-site-packages`, port `8188`, http healthcheck `/system_stats`).
4. In `schema.go`, implement `SchemaSpec() map[string]any` returning complete field descriptions, valid enums, placeholder list (`{{mountPath}}`, `{{driveRoot}}`, `{{sessionName}}`, `{{accountId}}`, `{{templateId}}`, `{{param.<KEY>}}`), `service` vs `task` semantics, snapshot rules, secret restrictions, and minimal reference example.
5. In `store.go`, implement `NewStore(dir)` (`0700` dir, seeds `comfyui.json` via `config.WriteFilePrivate` only when missing), `Validate(t *Template)` (defaults `schemaVersion=1`? No—require `1`; default `category="other"`, `runtime.accelerator="T4"`, `lifecycle.workdir="/content"`, `lifecycle.runMode="service"`, `snapshot.archivePrefix="env"`, `ports[].bindAddress="127.0.0.1"`, `ports[].protocol="http"`, `healthcheck.type="none"`, `timeoutSec=180`, `intervalSec=2`; enforce ID regex `^[a-z0-9][a-z0-9_-]{0,63}$`, param key regex `^[A-Z][A-Z0-9_]{0,63}$`, no non-empty secret default, no `{{param.<SECRET>}}` anywhere in template strings, `/content` boundary checks for `snapshot.paths` and `drive.files[].path`), `List`, `Get`, `Upsert` (preserving `builtin: true` if existing template is builtin, rejecting `Upsert` renaming a non-builtin onto invalid ID), and `Delete` (rejecting `builtin: true` with `ErrBuiltinTemplate`).

- [ ] **Step 4: Run tests to verify pass**

Run: `cd backend && go test -race -v ./internal/config/... ./internal/templates/...`
Expected: PASS

---

### Task 2: `backend/internal/deploy` Core — Orchestrator, Redacting Ring Buffer, Snapshot & Lifecycle

**Files:**
- Create: `backend/internal/deploy/types.go`
- Create: `backend/internal/deploy/render.go`
- Create: `backend/internal/deploy/redact.go`
- Create: `backend/internal/deploy/runner.go`
- Create: `backend/internal/deploy/manager.go`
- Test: `backend/internal/deploy/manager_test.go`

**Interfaces:**
- Consumes:
  - `*templates.Store` (`Get(id string) (templates.Template, error)`)
  - `SSHProvider`: `GetClient(ctx context.Context, accountID, sessionName string) (sshbus.Client, error)`
  - `MountController`: `StartMount(ctx context.Context, accountID, sessionName, mountPath string) (string, error)`
  - `PortController`: `List(accountID, sessionName string) ports.SessionPorts`, `Forward(ctx context.Context, accountID, sessionName string, req ports.ForwardReq) (ports.ForwardRule, error)`, `Unforward(forwardID string) error`
  - `terminal.NewRingBuffer(terminal.DefaultRingBufferSize)`
- Produces:
  - Sentinel errors: `ErrNotFound`, `ErrSessionBusy`, `ErrSnapshotBusy`, `ErrInvalidParams`
  - Structs: `DeployReq` (`TemplateID string`, `Params map[string]any`, `SkipSnapshot bool`, `ReplaceExisting bool`), `ForwardedPort` (`ID`, `RemotePort`, `LocalPort`, `BindAddress`, `Label`, `Protocol`, `LocalURL`, `Owned`), `PortError` (`RemotePort`, `Label`, `Error`), `Deployment` (`DeployID`, `AccountID`, `SessionName`, `TemplateID`, `TemplateName`, `RunMode`, `Phase`, `Status`, `Error`, `Warnings []string`, `PortErrors []PortError`, `SnapshotEnabled bool`, `SnapshotUsed bool`, `SnapshotFingerprint string`, `SnapshotPath string`, `MountJobID string`, `ForwardedPorts []ForwardedPort`, `Params map[string]any` — non-secret only, `UpdatedAt string`)
  - `deploy.NewManager(tpls *templates.Store, ssh SSHProvider, mounts MountController, ports PortController, publish func(eventType string, data any)) *deploy.Manager`
  - Methods:
    - `Start(ctx context.Context, accountID, sessionName string, req DeployReq) (Deployment, error)`
    - `List(accountID, sessionName string) []Deployment`
    - `Get(deployID string) (Deployment, bool)`
    - `ReadLogs(deployID string, offset uint64) ([]byte, uint64, string, error)`
    - `Attach(deployID string) ([]byte, <-chan []byte, func(), error)`
    - `Cancel(ctx context.Context, deployID string) error`
    - `SaveSnapshot(ctx context.Context, deployID string) (Deployment, error)`
    - `HandleDriveEvent(eventType string, data map[string]string)`
    - `HandleSessionDisconnect(accountID, sessionName string)`
    - `CleanupSession(accountID, sessionName string)`

- [ ] **Step 1: Write failing unit tests in `backend/internal/deploy/manager_test.go`**

Build minimal in-file fakes for `SSHProvider`/`sshbus.Client`/`sshbus.Session`, `MountController`, and `PortController` that record executed shell commands and simulate stdout/exit codes. Cover:

```go
func TestManagerFullServiceLifecycleWithSnapshotRestoreAndPorts(t *testing.T) {
    // Template requires Drive (mount immediately emits drive_mounted), snapshot exists (skip installScript),
    // healthcheck succeeds, port 8188 forwarded with ReuseExisting=true -> phase/status reaches "running",
    // snapshotUsed=true, forwardedPorts contains LocalURL "http://127.0.0.1:8188", SSE "deployment_updated" published.
}

func TestManagerFirstInstallAutoSavesSnapshot(t *testing.T) {
    // No existing snapshot -> runs installScript -> runs atomic save (.tmp- -> .prev -> mv) -> linking -> start.
    // Verifies tar uses "-C /" with leading "/" stripped.
}

func TestManagerTaskModeCompletesAndFailsOnExitCode(t *testing.T) {
    // runMode="task" with declared port 6006 forwards port during starting phase, exits 0 -> "completed".
    // Exit 1 -> "failed" with error.
}

func TestManagerRedactsSecretsInLogsAndStatus(t *testing.T) {
    // Pass HF_TOKEN="hf_supersecret_value". Remote stdout echoes the secret.
    // Assert Get/List/SSE do NOT contain "HF_TOKEN" value or "hf_supersecret_value".
    // Assert ReadLogs/Attach contain "***" and NOT "hf_supersecret_value".
}

func TestManagerDriveMountCancelReleasesLock(t *testing.T) {
    // Start enters "awaiting_drive". HandleDriveEvent("drive_mount_failed", {mountJobId:..., error:"canceled"}) or cancel.
    // Deployment transitions to "failed"/"canceled"; subsequent Start on same session succeeds without ErrSessionBusy.
}

func TestManagerDegradesOnSnapshotAndPortForwardErrors(t *testing.T) {
    // First-install snapshot save fails -> warning recorded in warnings[], deployment STILL proceeds to "running".
    // Port forward returns ports.ErrPortInUse -> warning + portErrors[] recorded, deployment stays "running" (remote service NOT killed).
}

func TestManagerServiceCrashReleasesLockAndCleansOwnedPorts(t *testing.T) {
    // Pre-existing forward on port 6006 (reused) + newly created forward on port 8188 (owned).
    // Remote PID watcher exits non-zero -> deployment moves "running" -> "failed", lock released,
    // Unforward called ONLY for 8188's forward ID, NOT 6006's.
}

func TestManagerReplaceExistingStopsPrevious(t *testing.T) {
    // First deploy is "running". Second Start with ReplaceExisting=false -> ErrSessionBusy.
    // Second Start with ReplaceExisting=true stops first, cleans its owned port, and starts second cleanly.
}

func TestManagerSaveSnapshotRejectsConcurrentBusy(t *testing.T) {
    // While phase is "installing" or "saving_snapshot", SaveSnapshot returns ErrSnapshotBusy.
}
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && go test ./internal/deploy/...`
Expected: FAIL (package does not exist)

- [ ] **Step 3: Implement `types.go`, `render.go`, `redact.go`, `runner.go`, and `manager.go`**

Key implementation rules:
- `render.go`: Resolve params (apply defaults, validate required & types, keep `secretValues` separate from `publicParams`); render `{{mountPath}}`, `{{driveRoot}}` (`mountPath + "/MyDrive"`), `{{sessionName}}`, `{{accountId}}`, `{{templateId}}`, and non-secret `{{param.<KEY>}}`; generate `export KEY='...'` shell preamble using single-quote escaping (`'` → `'"'"'`).
- `redact.go`: `secretRedactor` holds non-empty secret strings (len `>= 4`) and replaces occurrences with `***` before writing to `terminal.RingBuffer` and broadcasting to WS subscribers. Clear secret map in memory when deployment hits terminal state.
- `runner.go`:
  - `runStream(ctx, client, script, emit)` executes over `client.NewSession()`, streaming stdout+stderr to `emit`.
  - `buildLinkScript(tpl, vars)`: `mkdir -p` for `ensureDirs`; safe symlink script (`ln -sfn` after skipping identical link, removing empty dir, or moving existing file/non-empty dir to `<link>.colab-bak` with timestamp fallback); write `drive.files[]` via single-quoted heredoc.
  - `probeFingerprint(ctx, client, tpl)` sanitizes output to `[a-zA-Z0-9._-]` (fallback `unknown`).
  - `findSnapshot` checks `<archiveDir>/<prefix>-<fp>.tar.zst` then `.tar.gz`.
  - `buildRestoreSnapshotScript` extracts via `zstd -dc | tar -xf - -C /` (or `gzip -dc`).
  - `buildSaveSnapshotScript` probes `zstd` (optional `apt-get install -y -qq zstd`, silent fallback to `gzip`), packs `-C /` with relative paths (leading `/` stripped) and `--exclude` flags into `<target>.tmp-<rand>`, verifies exit 0, moves existing `<target>` to `<target>.prev`, moves tmp to `<target>`, cleans tmp on failure.
  - `buildServiceStartScript(deployID, tpl, envPreamble)` launches via `nohup setsid bash -lc ... > /tmp/colab-app-<id>.log 2>&1 < /dev/null & echo $! > /tmp/colab-app-<id>.pid` and then follows with `tail --pid=$PID -n +1 -f /tmp/colab-app-<id>.log` (returning exit status when PID dies).
  - `runHealthcheck(ctx, client, hc)` polls `curl -fsS --max-time 3 <url>` (`http`) or TCP probe (`tcp`) every `intervalSec` until `timeoutSec`.
  - `stopRemoteService(ctx, client, deployID, tpl)` runs `stopScript` if set, otherwise sends `SIGTERM` to process group of PID in `/tmp/colab-app-<id>.pid`, waits up to 5s, then `SIGKILL`.
- `manager.go`:
  - Active statuses hold per-session lock (`accountId::sessionName`); terminal statuses are `completed`, `failed`, `canceled`, `stopped`.
  - Wait channel map keyed by `mountJobId` coordinates `HandleDriveEvent("drive_mounted" | "drive_mount_failed", data)` (and cancels cleanly if `ctx.Done()`).
  - Snapshot before calling `ports.Forward(..., ReuseExisting: true)` by checking `ports.List` rule IDs (or matching existing rule IDs) to mark newly created rules `Owned: true`; call `ports.Unforward` on owned IDs when canceling, stopping, or exiting `running`.
  - `SaveSnapshot` sets snapshot-busy guard (returns `ErrSnapshotBusy` if `installing`/`restoring_snapshot`/`saving_snapshot`), appends logs to existing ring buffer + WS subscribers, and updates `SnapshotPath`/`SnapshotFingerprint`.
  - `HandleSessionDisconnect` & `CleanupSession` cancel active deployments, unforward owned ports, and mark active/running deployments `failed`/`stopped`.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd backend && go test -race -v ./internal/deploy/...`
Expected: PASS

---

### Task 3: Backend HTTP REST, WebSocket Log Stream, SSE & Lifecycle Wiring

**Files:**
- Create: `backend/internal/server/handlers_templates.go`
- Modify: `backend/internal/server/server.go`
- Test: `backend/internal/server/handlers_templates_test.go`

**Interfaces:**
- Consumes: `*templates.Store`, `*deploy.Manager`
- Produces:
  - Server fields `templates *templates.Store`, `deploys *deploy.Manager`
  - 11 authenticated HTTP/WS routes (under `WithTokenAuth`):
    - `GET /api/templates/schema`
    - `GET /api/templates`
    - `GET /api/templates/{id}`
    - `PUT /api/templates/{id}` (path `{id}` must match body `id` if body specifies one; otherwise set from path)
    - `DELETE /api/templates/{id}` (`ErrBuiltinTemplate` → `400`, `ErrNotFound` → `404`)
    - `GET /api/deployments` (`?accountId=&sessionName=`)
    - `POST /api/accounts/{id}/sessions/{name}/deploy` (`202 Accepted`; `ErrSessionBusy` → `409`; `ErrInvalidParams` / `ErrInvalidTemplate` → `400`; `ErrNotFound` → `404`)
    - `GET /api/deployments/{deployId}` (optional `?logOffset=&maxLogBytes=` returns `logs`, `nextLogOffset`, `logTruncated`)
    - `POST /api/deployments/{deployId}/cancel`
    - `POST /api/deployments/{deployId}/snapshot` (`ErrSnapshotBusy` → `409`)
    - `GET /api/ws/deployments/{deployId}` (binary/text frames: replays 256 KB ring buffer, then streams live chunks; closes cleanly on detach without canceling remote deployment)

- [ ] **Step 1: Write failing tests in `backend/internal/server/handlers_templates_test.go`**

```go
func TestTemplateHTTPRoutesAndBuiltinDeleteGuard(t *testing.T) {
    // GET /api/templates/schema -> 200 with schemaVersion=1.
    // GET /api/templates -> contains comfyui.
    // PUT /api/templates/custom-app -> 200; GET -> 200; DELETE -> 200.
    // DELETE /api/templates/comfyui -> 400 Bad Request.
}

func TestDeployHTTPRoutesAndConflictMapping(t *testing.T) {
    // POST /api/accounts/a1/sessions/s1/deploy -> 202 Accepted with deployId.
    // Duplicate POST without replaceExisting -> 409 Conflict.
    // GET /api/deployments/{id}?logOffset=0 -> returns deployment + logs + nextLogOffset.
    // POST /api/deployments/{id}/cancel -> 200 ok.
}

func TestDeploymentWebSocketReplaysAndStreamsLogs(t *testing.T) {
    // Dial ws://.../api/ws/deployments/{id}?token=... -> receives buffered replay frames + live chunks.
    // Closing WS does NOT cancel deployment.
}
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && go test -run 'TestTemplateHTTP|TestDeployHTTP|TestDeploymentWebSocket' ./internal/server/...`
Expected: FAIL (missing routes/handlers)

- [ ] **Step 3: Implement `handlers_templates.go` and wire `server.go`**

In `server.New(opts)`:
1. Create `tplStore, err := templates.NewStore(opts.Store.TemplatesDir())` (if `err != nil`, log to stderr and fall back gracefully—Wait: check `server.New` signature returns `*Server`, so log or panic? Best: keep `New` signature unchanged, log error to stderr and proceed with nil-guarded error check or fail loudly; specifically `NewStore` only creates a dir inside already-created `opts.Store.RootDir()` so log to stderr if unexpected).
2. Create `deploys := deploy.NewManager(tplStore, bus, mounts, portsMgr, func(evtType string, data any) { hub.Publish(Event{Type: evtType, Data: data}) })`.
3. In the `drivemount.NewManager` publish callback, forward `e.Data` (when `map[string]string`) to `deploys.HandleDriveEvent(e.Type, m)` and publish to `hub`.
4. In `bus.OnDisconnect`, call `deploys.HandleSessionDisconnect(accountID, sessionName)`.
5. In `handleStopSession`, call `deploys.CleanupSession(id, name)` before closing SSH.
6. Register all 11 routes in `s.routes()` and implement handlers in `handlers_templates.go` matching existing error/WS patterns (`writeJSON`, `writeError`, `websocket.Accept`).

- [ ] **Step 4: Run tests to verify pass**

Run: `cd backend && go test -race -v ./internal/server/...`
Expected: PASS

---

### Task 4: Backend MCP Tools for Templates & Deployments

**Files:**
- Modify: `backend/internal/server/mcp_tools.go`
- Modify: `backend/internal/server/mcp.go`
- Modify: `backend/internal/server/mcp_test.go`

**Interfaces:**
- Consumes: `s.templates`, `s.deploys`
- Produces: 10 new MCP tools:
  - `colab_get_template_schema` (`readOnly`)
  - `colab_list_templates` (`readOnly`)
  - `colab_get_template` (`readOnly`, `templateId`)
  - `colab_upsert_template` (`write`, `template`)
  - `colab_delete_template` (`destructive`, `templateId`, `confirm: true`)
  - `colab_deploy_template` (`write`, `accountId`, `sessionName`, `templateId`, `params?`, `skipSnapshot?`, `replaceExisting?`)
  - `colab_list_deployments` (`readOnly`, `accountId?`, `sessionName?`)
  - `colab_get_deployment` (`readOnly`, `deployId`, `logOffset?`, `maxLogBytes?`)
  - `colab_stop_deployment` (`write`, `deployId`)
  - `colab_save_deployment_snapshot` (`write`, `deployId`)
  - Hook `colab_stop_session` to call `s.deploys.CleanupSession(acc, name)` before stopping SSH.

- [ ] **Step 1: Add failing tests to `backend/internal/server/mcp_test.go`**

```go
func TestMCPTemplateToolsCRUDAndSchema(t *testing.T) {
    // tools/list includes all 10 new tool names.
    // colab_get_template_schema returns schemaVersion=1.
    // colab_list_templates includes comfyui; colab_get_template("comfyui") succeeds.
    // colab_upsert_template creates "ai-toolkit" -> colab_delete_template without confirm=true fails -> with confirm=true succeeds.
    // colab_delete_template("comfyui", confirm=true) returns isError=true.
}

func TestMCPDeployToolsLifecycleAndIncrementalLogs(t *testing.T) {
    // Inject fake sshbus dialer; colab_deploy_template returns deployId.
    // colab_list_deployments includes deployId.
    // colab_get_deployment with logOffset & maxLogBytes returns output, nextOffset, truncated.
    // colab_save_deployment_snapshot succeeds when not busy; colab_stop_deployment stops it.
}
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend && go test -run 'TestMCPTemplate|TestMCPDeploy' ./internal/server/...`
Expected: FAIL (tools missing)

- [ ] **Step 3: Implement the 10 MCP tools in `mcp_tools.go` and update `initialize` instructions in `mcp.go`**

For `colab_upsert_template`, marshal `args["template"]` to JSON and unmarshal into `templates.Template`, then call `s.templates.Upsert(tpl)`. For `colab_get_deployment`, clamp `maxLogBytes` (default `65536`, max `262144`) matching `colab_terminal_read`. In `colab_stop_session`, call `s.deploys.CleanupSession(acc, name)`. In `mcp.go`, append one sentence to `instructions` pointing Agents to `colab_get_template_schema`, `colab_list_templates`, `colab_get_template`, `colab_upsert_template`, and `colab_deploy_template`.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd backend && go test -race -v ./internal/server/...`
Expected: PASS

---

### Task 5: Frontend API Types, `ApiClient` & Store Integration (Live + Mock Demo)

**Files:**
- Modify: `frontend/src/api/types.ts`
- Modify: `frontend/src/api/client.ts`
- Modify: `frontend/src/api/client.test.ts`
- Modify: `frontend/src/demo/mockStore.tsx`
- Modify: `frontend/src/demo/mockStore.test.tsx`

**Interfaces:**
- Produces in `frontend/src/api/types.ts`:
  - `TemplateParam`, `TemplatePortSpec`, `AppTemplate`, `ForwardedPortInfo`, `DeploymentPortError`, `DeploymentStatus` (`'pending' | 'awaiting_drive' | 'restoring_snapshot' | 'installing' | 'saving_snapshot' | 'linking' | 'starting' | 'waiting_ready' | 'forwarding_ports' | 'running' | 'completed' | 'failed' | 'canceled' | 'stopped'`), `DeploymentInfo`, `DeployTemplateReq`
- Produces in `ApiClient`:
  - `getTemplateSchema()`, `listTemplates()`, `getTemplate(id)`, `upsertTemplate(t)`, `deleteTemplate(id)`
  - `listDeployments(accountId?, sessionName?)`, `deployTemplate(accountId, sessionName, req)`, `getDeployment(deployId, logOffset?, maxLogBytes?)`, `cancelDeployment(deployId)`, `saveDeploymentSnapshot(deployId)`
  - Add `'deployment_updated'` to `subscribeEvents` event names array.
- Produces in `useDemo()`:
  - `templates: AppTemplate[]`
  - `deployments: DeploymentInfo[]`
  - `refreshTemplates: () => Promise<void>`
  - `deployTemplate: (accountId: string, sessionName: string, req: DeployTemplateReq) => Promise<DeploymentInfo | null>`
  - `cancelDeployment: (deployId: string) => Promise<void>`
  - `saveDeploymentSnapshot: (deployId: string) => Promise<void>`
  - `getMockDeployLogs: (deployId: string) => string[]`
  - Change `createSession` return type from `void` to `Promise<SessionInfo | null>` (preserving existing call sites without errors).

- [ ] **Step 1: Add failing tests in `frontend/src/api/client.test.ts` and `frontend/src/demo/mockStore.test.tsx`**

Test:
- `ApiClient` calls exact URLs/methods/bodies for `listTemplates`, `deployTemplate` (with `replaceExisting`), `cancelDeployment`, `saveDeploymentSnapshot`, and dispatches `'deployment_updated'` in `subscribeEvents`.
- `mockStore` seeds default `comfyui` template in Demo mode, `createSession` resolves to the created `SessionInfo`, `deployTemplate` adds a deployment and progresses mock logs/status to `'running'` with port `8188` forwarded, `saveDeploymentSnapshot` appends snapshot log lines, and `cancelDeployment` sets status to `'canceled'`/`'stopped'`.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && pnpm test src/api/client.test.ts src/demo/mockStore.test.tsx`
Expected: FAIL

- [ ] **Step 3: Implement types, `ApiClient` methods, and `mockStore` integration**

Update `types.ts`, `client.ts`, and `mockStore.tsx`. In live mode, `mockStore` loads templates & deployments on connect and merges incoming `'deployment_updated'` SSE events into `deployments` by `deployId`. In Demo mode, `deployTemplate` runs a clean staged timer sequence (with timer cleanup on unmount/cancel) appending ANSI log lines to an in-memory map exposed via `getMockDeployLogs` (and triggering mock port forward on `8188`).

- [ ] **Step 4: Run tests to verify pass**

Run: `cd frontend && pnpm test src/api/client.test.ts src/demo/mockStore.test.tsx`
Expected: PASS

---

### Task 6: Frontend `NewSessionModal` — Blank vs Template Creation Flow

**Files:**
- Modify: `frontend/src/modals/NewSessionModal.tsx`
- Create: `frontend/src/modals/NewSessionModal.test.tsx`

**Interfaces:**
- Consumes: `useDemo()` (`accounts`, `templates`, `createSession`, `deployTemplate`)
- Produces: `NewSessionModalProps` with optional `onDeploymentStarted?: (deployment: DeploymentInfo) => void`

- [ ] **Step 1: Write failing tests in `frontend/src/modals/NewSessionModal.test.tsx`**

```tsx
it('keeps blank mode behavior unchanged by default', () => {
  // Default tab is 空白创建; submitting calls createSession and NOT deployTemplate, then closes.
});

it('prefills accelerator, session name suggestion, and dynamic params in template mode', () => {
  // Switching to 模板创建 selects comfyui -> accelerator updates to L4, suggested name starts with "comfyui-".
  // Renders EXTRA_ARGS text input, INSTALL_MANAGER checkbox, HF_TOKEN password input (autoComplete="off").
  // Submitting shows loading state ("正在申请会话…"), awaits createSession, calls deployTemplate with params, calls onDeploymentStarted, then closes.
});

it('keeps modal open and shows error when createSession fails', () => {
  // createSession rejects or returns null -> modal stays open displaying inline error, deployTemplate and onDeploymentStarted NOT called.
});
```

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && pnpm test src/modals/NewSessionModal.test.tsx`
Expected: FAIL

- [ ] **Step 3: Implement blank/template toggle and dynamic parameter form in `NewSessionModal.tsx`**

Add segmented toggle (`空白创建` / `模板创建`), template selector showing name/category/accelerator/Drive badge/port summary, auto-fill accelerator/highMem/suggested session name (only when user has not manually edited the session name), dynamic param inputs (`string`, `number`, `boolean`, `secret` with `type="password"` and `autoComplete="off"`), inline error banner, and async submit flow awaiting `createSession` → `deployTemplate` → `onDeploymentStarted(dep)` → `onClose()`.

- [ ] **Step 4: Run tests to verify pass**

Run: `cd frontend && pnpm test src/modals/NewSessionModal.test.tsx`
Expected: PASS

---

### Task 7: Frontend `DeployLogPanel`, Dockview Wiring & Full Verification

**Files:**
- Create: `frontend/src/panels/DeployLogPanel.tsx`
- Create: `frontend/src/panels/DeployLogPanel.test.tsx`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/panels/AccountsPanel.tsx`

**Interfaces:**
- Consumes: `useDemo()` (`deployments`, `templates`, `settings`, `isLiveMode`, `apiClient`, `cancelDeployment`, `saveDeploymentSnapshot`, `deployTemplate`, `getMockDeployLogs`), `getPlatformBridge().openExternalUrl`
- Produces:
  - `DeployLogPanel({ deployId, onOpenTerminal, onRedeployed })`
  - `AccountsPanel` optional prop `onOpenDeployLog?: (deploy: DeploymentInfo) => void`
  - `App.tsx` registers Dockview component `'deploy-log'` (added with `direction: 'within'` inside center terminal group; never mutates `PANEL_META` or `panels-restore-menu`).

- [ ] **Step 1: Write failing tests in `frontend/src/panels/DeployLogPanel.test.tsx`**

Mock `@xterm/xterm` & `FitAddon` (matching existing frontend test patterns) and test:
- Renders stage/status badge, warnings banner when `warnings.length > 0`, and clickable forwarded URL button + copy action when `forwardedPorts` is non-empty.
- Clicking「更新快照」calls `saveDeploymentSnapshot(deployId)` (hidden when `!snapshotEnabled`).
- Clicking「停止」/「取消」calls `cancelDeployment(deployId)`.
- Clicking「重新部署」calls `deployTemplate` with `replaceExisting: true` and prior non-secret params; if template has a `required: true` `secret` param, prompts for the secret before submitting.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd frontend && pnpm test src/panels/DeployLogPanel.test.tsx`
Expected: FAIL

- [ ] **Step 3: Implement `DeployLogPanel.tsx`, wire `App.tsx` and `AccountsPanel.tsx`**

1. `DeployLogPanel.tsx`: read-only `@xterm/xterm` (`disableStdin: true`, reuse terminal font settings and `#101318` theme) bridged to `WS /api/ws/deployments/{deployId}` in live mode (closing WS on unmount only—never canceling deployment) or streaming `getMockDeployLogs(deployId)` in Demo mode. Header toolbar with status badge, warnings/port errors summary, forwarded URLs (open + copy), and actions:「更新快照」、「打开终端」、「重新部署」(inline/modal prompt when required secret params exist)、「停止」/「取消」。
2. `App.tsx`: add `openDeployLogPanel(deploy: DeploymentInfo)` attaching panel `panel-deploy-${deploy.deployId}` with `component: 'deploy-log'` and `direction: 'within'` relative to existing center terminal panel (or fallback anchor); register `deploy-log` in `components`; wire `onDeploymentStarted={openDeployLogPanel}` to `NewSessionModal` and `onOpenDeployLog={openDeployLogPanel}` to `AccountsPanel`.
3. `AccountsPanel.tsx`: on each session card, if `deployments` contains an active or most recent deployment for `(acct.id, session.name)`, show a compact status pill button to reopen its deploy log tab.

- [ ] **Step 4: Run targeted tests, full test suite, and build verification**

Run: `cd frontend && pnpm test src/panels/DeployLogPanel.test.tsx && cd .. && make test && make build-backend && make build-frontend`
Expected: All Go (`-race`), frontend (`vitest`), desktop (`vitest`) tests pass, and backend/frontend builds succeed cleanly.

---

## Self-Review Checklist (Completed)

1. **Spec coverage:** Every requirement in `docs/superpowers/specs/2027-01-01-app-templates-design.md` maps to a task: JSON schema & storage + builtin `comfyui` + no-delete-builtin + secret rules (Task 1), orchestrator state machine + Drive mount handoff + `.tar.zst`/`.tar.gz` atomic snapshot + PID watcher + port ownership + degradation + `replaceExisting` (Task 2), 11 HTTP/WS routes + SSE + lifecycle hooks (Task 3), 10 MCP tools + `initialize` instructions (Task 4), frontend types/API/mock Demo flow (Task 5), `NewSessionModal` blank/template toggle + dynamic params + keep-open-on-error (Task 6), `DeployLogPanel` + Dockview `within` integration + `AccountsPanel` reopen badge (Task 7).
2. **Step scan:** Every step specifies exact file paths, signatures, test names, assertions, and commands. No TBD placeholders or giant pasted function bodies.
3. **Type consistency:** `Deployment`, `DeployReq`, `ForwardedPort`, `PortError`, `ReplaceExisting`, `deployment_updated`, `TemplatesDir`, `HandleDriveEvent`, `HandleSessionDisconnect`, `CleanupSession`, `createSession -> Promise<SessionInfo | null>`, and all 10 `colab_*` MCP tool names match identically across tasks and spec.
4. **Review Focus:** All 5 high-impact failure modes are pinned to explicit tests in Tasks 1, 2, and 6.
5. **Proportion:** Concise task plan aligned with the spec without transcribing full implementation files.
