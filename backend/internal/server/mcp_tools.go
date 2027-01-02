package server

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/xmsthc/colab-gui/backend/internal/colab"
	"github.com/xmsthc/colab-gui/backend/internal/deploy"
	"github.com/xmsthc/colab-gui/backend/internal/files"
	"github.com/xmsthc/colab-gui/backend/internal/ports"
	"github.com/xmsthc/colab-gui/backend/internal/templates"
	"golang.org/x/crypto/ssh"
)

func readOnlyAnnotations() map[string]any {
	return map[string]any{"readOnlyHint": true, "destructiveHint": false, "idempotentHint": true}
}

func writeAnnotations() map[string]any {
	return map[string]any{"readOnlyHint": false, "destructiveHint": false, "idempotentHint": false}
}

func destructiveAnnotations() map[string]any {
	return map[string]any{"readOnlyHint": false, "destructiveHint": true, "idempotentHint": false}
}

func (s *Server) buildMCPTools() []mcpTool {
	acctSessionSchema := func(extra map[string]any, required ...string) map[string]any {
		props := map[string]any{
			"accountId":   propString("Colab account id (from colab_list_accounts)"),
			"sessionName": propString("Local Colab session name (from colab_list_sessions)"),
		}
		for k, v := range extra {
			props[k] = v
		}
		req := append([]string{"accountId", "sessionName"}, required...)
		return schemaObject(props, req...)
	}

	return []mcpTool{
		{
			Name:        "colab_list_accounts",
			Description: "List configured Google accounts.",
			InputSchema: schemaObject(map[string]any{}),
			Annotations: readOnlyAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				accounts, err := s.store.ListAccounts()
				if err != nil {
					return nil, err
				}
				return map[string]any{"accounts": accounts}, nil
			},
		},
		{
			Name:        "colab_get_usage",
			Description: "Get Compute Units balance/rate for an account.",
			InputSchema: schemaObject(map[string]any{
				"accountId": propString("Colab account id"),
				"refresh":   propBool("Bypass 60s cache"),
			}, "accountId"),
			Annotations: readOnlyAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				id, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				refresh, err := argBool(args, "refresh", false)
				if err != nil {
					return nil, err
				}
				return s.runner.GetUsage(ctx, id, refresh)
			},
		},
		{
			Name:        "colab_start_auth",
			Description: "Start Google OAuth for a new account and return an authorization URL.",
			InputSchema: schemaObject(map[string]any{}),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				draftID, authURL, err := s.oauth.StartAuth()
				if err != nil {
					return nil, err
				}
				return map[string]string{"draftId": draftID, "authUrl": authURL}, nil
			},
		},
		{
			Name:        "colab_complete_auth",
			Description: "Complete Google OAuth with the authorization code.",
			InputSchema: schemaObject(map[string]any{
				"draftId":                 propString("Draft id from colab_start_auth"),
				"code":                    propString("Authorization code from Google"),
				"browser":                 propString("Optional browser name"),
				"browserProfileDirectory": propString("Optional browser profile directory"),
			}, "draftId", "code"),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				draftID, err := argString(args, "draftId", true)
				if err != nil {
					return nil, err
				}
				code, err := argString(args, "code", true)
				if err != nil {
					return nil, err
				}
				browser, _ := argString(args, "browser", false)
				profile, _ := argString(args, "browserProfileDirectory", false)
				return s.oauth.CompleteAuth(ctx, draftID, code, colab.AuthBinding{
					Browser:                 browser,
					BrowserProfileDirectory: profile,
				})
			},
		},
		{
			Name:        "colab_delete_account",
			Description: "Delete a configured account and its local state. Requires confirm=true.",
			InputSchema: schemaObject(map[string]any{
				"accountId": propString("Colab account id"),
				"confirm":   propBool("Must be true"),
			}, "accountId"),
			Annotations: destructiveAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				id, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				if err := requireConfirm(args); err != nil {
					return nil, err
				}
				if err := s.store.DeleteAccount(id); err != nil {
					return nil, err
				}
				s.runner.InvalidateUsage(id)
				return map[string]bool{"ok": true}, nil
			},
		},
		{
			Name:        "colab_list_accelerators",
			Description: "List supported Colab accelerators with VRAM, High-RAM support, and approximate CU/h rates.",
			InputSchema: schemaObject(map[string]any{}),
			Annotations: readOnlyAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				return map[string]any{"accelerators": colab.AcceleratorsCatalog()}, nil
			},
		},
		{
			Name:        "colab_list_sessions",
			Description: "List Colab sessions for an account, including remote-only assignments.",
			InputSchema: schemaObject(map[string]any{
				"accountId": propString("Colab account id"),
			}, "accountId"),
			Annotations: readOnlyAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				id, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				sessions, err := s.runner.ListSessions(ctx, id)
				if err != nil {
					return nil, err
				}
				return map[string]any{"sessions": sessions}, nil
			},
		},
		{
			Name:        "colab_create_session",
			Description: "Request a new Colab session and wait until its kernel is ready. Accelerators: CPU, T4, L4, G4, A100, H100, V5E1, V6E1.",
			InputSchema: schemaObject(map[string]any{
				"accountId":   propString("Colab account id"),
				"name":        propString("Session name (letters, digits, dot, underscore, dash; 1-64 chars)"),
				"accelerator": propString("Accelerator id, default T4"),
				"highMem":     propBool("Request High-RAM shape (ignored for L4/TPU)"),
			}, "accountId"),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				id, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				name, _ := argString(args, "name", false)
				if name == "" {
					name = fmt.Sprintf("agent-%d", time.Now().Unix())
				}
				accelerator, _ := argString(args, "accelerator", false)
				if accelerator == "" {
					accelerator = "T4"
				}
				highMem, err := argBool(args, "highMem", false)
				if err != nil {
					return nil, err
				}
				return s.runner.CreateSession(ctx, id, colab.CreateSessionReq{
					Name:        name,
					Accelerator: accelerator,
					HighMem:     highMem,
				})
			},
		},
		{
			Name:        "colab_stop_session",
			Description: "Stop a Colab session and release its resources (sessionName may also be a remote-only endpoint). Requires confirm=true.",
			InputSchema: acctSessionSchema(map[string]any{"confirm": propBool("Must be true")}),
			Annotations: destructiveAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				acc, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				name, err := argString(args, "sessionName", true)
				if err != nil {
					return nil, err
				}
				if err := requireConfirm(args); err != nil {
					return nil, err
				}
				s.deploys.CleanupSession(acc, name)
				s.ports.CleanupSession(acc, name)
				_ = s.sshBus.CloseSession(acc, name)
				if err := s.runner.StopSession(ctx, acc, name); err != nil {
					return nil, err
				}
				return map[string]bool{"ok": true}, nil
			},
		},
		{
			Name:        "colab_restart_kernel",
			Description: "Restart the Jupyter kernel of a Colab session.",
			InputSchema: acctSessionSchema(nil),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				acc, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				name, err := argString(args, "sessionName", true)
				if err != nil {
					return nil, err
				}
				if err := s.runner.RestartKernel(ctx, acc, name); err != nil {
					return nil, err
				}
				return map[string]bool{"ok": true}, nil
			},
		},
		{
			Name:        "colab_get_session_url",
			Description: "Get the Colab web URL for a session.",
			InputSchema: acctSessionSchema(nil),
			Annotations: readOnlyAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				acc, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				name, err := argString(args, "sessionName", true)
				if err != nil {
					return nil, err
				}
				u, err := s.runner.SessionWebURL(ctx, acc, name)
				if err != nil {
					return nil, err
				}
				return map[string]string{"url": u}, nil
			},
		},
		{
			Name:        "colab_adopt_session",
			Description: "Adopt a remote Colab assignment (for example created in Colab web UI) into the local session store so it can be controlled.",
			InputSchema: schemaObject(map[string]any{
				"accountId": propString("Colab account id"),
				"endpoint":  propString("Remote session endpoint/id from colab_list_sessions (sessions marked remoteOnly)"),
				"name":      propString("Local session name (defaults to endpoint)"),
			}, "accountId", "endpoint"),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				acc, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				endpoint, err := argString(args, "endpoint", true)
				if err != nil {
					return nil, err
				}
				name, _ := argString(args, "name", false)
				if strings.TrimSpace(name) == "" {
					name = endpoint
				}
				return s.runner.AdoptSession(ctx, acc, endpoint, name)
			},
		},
		{
			Name:        "colab_exec_command",
			Description: "Run a non-interactive shell command on the Colab VM over SSH and return exit code, output, truncation and timeout flags.",
			InputSchema: acctSessionSchema(map[string]any{
				"command":        propString("Shell command to execute"),
				"cwd":            propString("Optional working directory"),
				"timeoutSec":     propInt("Timeout in seconds (default 30, max 600)"),
				"maxOutputBytes": propInt("Maximum output bytes (default 262144, max 1048576)"),
			}, "command"),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				acc, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				name, err := argString(args, "sessionName", true)
				if err != nil {
					return nil, err
				}
				command, err := argString(args, "command", true)
				if err != nil {
					return nil, err
				}
				cwd, _ := argString(args, "cwd", false)
				timeoutSec, err := argInt(args, "timeoutSec", 30)
				if err != nil {
					return nil, err
				}
				if timeoutSec <= 0 {
					timeoutSec = 30
				}
				if timeoutSec > 600 {
					timeoutSec = 600
				}
				maxOut, err := argInt(args, "maxOutputBytes", 262144)
				if err != nil {
					return nil, err
				}
				if maxOut <= 0 {
					maxOut = 262144
				}
				if maxOut > 1048576 {
					maxOut = 1048576
				}
				return s.execRemoteCommand(ctx, acc, name, command, cwd, time.Duration(timeoutSec)*time.Second, maxOut)
			},
		},
		{
			Name:        "colab_terminal_create",
			Description: "Create a persistent PTY terminal on the Colab VM.",
			InputSchema: acctSessionSchema(map[string]any{
				"cols": propInt("Terminal columns (default 120)"),
				"rows": propInt("Terminal rows (default 32)"),
			}),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				acc, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				name, err := argString(args, "sessionName", true)
				if err != nil {
					return nil, err
				}
				cols, _ := argInt(args, "cols", 120)
				rows, _ := argInt(args, "rows", 32)
				return s.terminals.Create(ctx, acc, name, cols, rows)
			},
		},
		{
			Name:        "colab_terminal_send",
			Description: "Send input to a persistent terminal.",
			InputSchema: schemaObject(map[string]any{
				"terminalId":  propString("Terminal id"),
				"data":        propString("Text to write"),
				"appendEnter": propBool("Append newline"),
			}, "terminalId", "data"),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				id, err := argString(args, "terminalId", true)
				if err != nil {
					return nil, err
				}
				data, err := argString(args, "data", false)
				if err != nil {
					return nil, err
				}
				appendEnter, err := argBool(args, "appendEnter", false)
				if err != nil {
					return nil, err
				}
				if appendEnter {
					data += "\n"
				}
				if err := s.terminals.Write(id, []byte(data)); err != nil {
					return nil, err
				}
				return map[string]bool{"ok": true}, nil
			},
		},
		{
			Name:        "colab_terminal_read",
			Description: "Read terminal output starting from an absolute byte offset.",
			InputSchema: schemaObject(map[string]any{
				"terminalId": propString("Terminal id"),
				"offset":     propInt("Absolute byte offset from previous read (default 0)"),
				"maxBytes":   propInt("Maximum bytes to return (default 65536, max 262144)"),
			}, "terminalId"),
			Annotations: readOnlyAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				id, err := argString(args, "terminalId", true)
				if err != nil {
					return nil, err
				}
				offset, _ := argInt(args, "offset", 0)
				if offset < 0 {
					offset = 0
				}
				maxBytes, _ := argInt(args, "maxBytes", 65536)
				if maxBytes <= 0 {
					maxBytes = 65536
				}
				if maxBytes > 262144 {
					maxBytes = 262144
				}
				data, next, status, err := s.terminals.Read(id, uint64(offset))
				if err != nil {
					return nil, err
				}
				truncated := false
				if len(data) > maxBytes {
					data = data[:maxBytes]
					next = uint64(offset) + uint64(len(data))
					truncated = true
				}
				return map[string]any{
					"output":     string(data),
					"nextOffset": next,
					"status":     status,
					"truncated":  truncated,
				}, nil
			},
		},
		{
			Name:        "colab_terminal_close",
			Description: "Close a persistent terminal.",
			InputSchema: schemaObject(map[string]any{
				"terminalId": propString("Terminal id"),
			}, "terminalId"),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				id, err := argString(args, "terminalId", true)
				if err != nil {
					return nil, err
				}
				if err := s.terminals.Terminate(id); err != nil {
					return nil, err
				}
				return map[string]bool{"ok": true}, nil
			},
		},
		{
			Name:        "colab_list_ports",
			Description: "List forwarded ports and detected listening ports for a session.",
			InputSchema: acctSessionSchema(nil),
			Annotations: readOnlyAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				acc, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				name, err := argString(args, "sessionName", true)
				if err != nil {
					return nil, err
				}
				return s.ports.List(acc, name), nil
			},
		},
		{
			Name:        "colab_forward_port",
			Description: "Forward a remote Colab port to the local machine. Returns the local URL.",
			InputSchema: acctSessionSchema(map[string]any{
				"remotePort":    propInt("Remote port on Colab VM"),
				"localPort":     propInt("Desired local port (0/omitted picks an available port)"),
				"bindAddress":   propString("127.0.0.1 (default) or 0.0.0.0"),
				"label":         propString("Optional label"),
				"reuseExisting": propBool("Reuse an existing active forward matching account, session, remotePort, bindAddress, and localPort (when set)"),
			}, "remotePort"),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				acc, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				name, err := argString(args, "sessionName", true)
				if err != nil {
					return nil, err
				}
				remotePort, err := argInt(args, "remotePort", 0)
				if err != nil {
					return nil, err
				}
				if remotePort < 1 || remotePort > 65535 {
					return nil, fmt.Errorf("remotePort must be between 1 and 65535")
				}
				localPort, _ := argInt(args, "localPort", 0)
				bind, _ := argString(args, "bindAddress", false)
				label, _ := argString(args, "label", false)
				reuseExisting, err := argBool(args, "reuseExisting", false)
				if err != nil {
					return nil, err
				}
				rule, err := s.ports.Forward(ctx, acc, name, ports.ForwardReq{
					RemotePort:    remotePort,
					LocalPort:     localPort,
					BindAddress:   bind,
					Label:         label,
					ReuseExisting: reuseExisting,
				})
				if err != nil {
					return nil, err
				}
				host := rule.BindAddress
				if host == "0.0.0.0" {
					host = "127.0.0.1"
				}
				return map[string]any{
					"rule":     rule,
					"localUrl": fmt.Sprintf("http://%s:%d", host, rule.LocalPort),
				}, nil
			},
		},
		{
			Name:        "colab_toggle_port_bind",
			Description: "Toggle a forwarded port between 127.0.0.1 and 0.0.0.0.",
			InputSchema: schemaObject(map[string]any{
				"forwardId": propString("Forward rule id"),
			}, "forwardId"),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				id, err := argString(args, "forwardId", true)
				if err != nil {
					return nil, err
				}
				return s.ports.ToggleBind(ctx, id)
			},
		},
		{
			Name:        "colab_unforward_port",
			Description: "Stop a port forward.",
			InputSchema: schemaObject(map[string]any{
				"forwardId": propString("Forward rule id"),
			}, "forwardId"),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				id, err := argString(args, "forwardId", true)
				if err != nil {
					return nil, err
				}
				if err := s.ports.Unforward(id); err != nil {
					return nil, err
				}
				return map[string]bool{"ok": true}, nil
			},
		},
		{
			Name:        "colab_list_files",
			Description: "List files in a directory on the Colab VM (only /content paths are allowed).",
			InputSchema: acctSessionSchema(map[string]any{
				"path": propString("Remote directory path (default /content)"),
			}),
			Annotations: readOnlyAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				acc, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				name, err := argString(args, "sessionName", true)
				if err != nil {
					return nil, err
				}
				p, _ := argString(args, "path", false)
				entries, err := s.files.ListDir(ctx, acc, name, p)
				if err != nil {
					return nil, err
				}
				return map[string]any{"entries": entries}, nil
			},
		},
		{
			Name:        "colab_read_file",
			Description: "Read a file on the Colab VM. Text is returned as utf8; binary is base64.",
			InputSchema: acctSessionSchema(map[string]any{
				"path":     propString("Remote file path"),
				"maxBytes": propInt("Maximum bytes to read (default 1048576, max 10485760)"),
			}, "path"),
			Annotations: readOnlyAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				acc, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				name, err := argString(args, "sessionName", true)
				if err != nil {
					return nil, err
				}
				p, err := argString(args, "path", true)
				if err != nil {
					return nil, err
				}
				maxBytes, _ := argInt(args, "maxBytes", 1<<20)
				if maxBytes <= 0 {
					maxBytes = 1 << 20
				}
				if maxBytes > 10<<20 {
					maxBytes = 10 << 20
				}
				var buf bytes.Buffer
				limit := &limitedWriter{w: &buf, remaining: maxBytes + 1}
				if _, err := s.files.DownloadStream(ctx, acc, name, p, limit); err != nil {
					return nil, err
				}
				raw := buf.Bytes()
				truncated := false
				if len(raw) > maxBytes {
					raw = raw[:maxBytes]
					truncated = true
				}
				result := map[string]any{"path": p, "size": len(raw), "truncated": truncated}
				if utf8.Valid(raw) && !bytes.ContainsRune(raw, 0) {
					result["encoding"] = "utf8"
					result["content"] = string(raw)
				} else {
					result["encoding"] = "base64"
					result["content"] = base64.StdEncoding.EncodeToString(raw)
				}
				return result, nil
			},
		},
		{
			Name:        "colab_write_file",
			Description: "Write or overwrite a file on the Colab VM (only /content paths are allowed).",
			InputSchema: acctSessionSchema(map[string]any{
				"path":     propString("Remote file path"),
				"content":  propString("File content"),
				"encoding": propString("utf8 (default) or base64"),
				"mode":     propString("Optional octal file mode (e.g. 0600)"),
			}, "path", "content"),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				acc, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				name, err := argString(args, "sessionName", true)
				if err != nil {
					return nil, err
				}
				p, err := argString(args, "path", true)
				if err != nil {
					return nil, err
				}
				content, err := argString(args, "content", false)
				if err != nil {
					return nil, err
				}
				encoding, _ := argString(args, "encoding", false)
				modeRaw, err := argString(args, "mode", false)
				if err != nil {
					return nil, err
				}
				mode, err := files.ValidateFileMode(modeRaw)
				if err != nil {
					return nil, err
				}
				var data []byte
				if strings.EqualFold(encoding, "base64") {
					data, err = base64.StdEncoding.DecodeString(content)
					if err != nil {
						return nil, fmt.Errorf("invalid base64 content: %w", err)
					}
				} else {
					data = []byte(content)
				}
				clean, err := files.SanitizeRemotePath(p)
				if err != nil {
					return nil, err
				}
				idx := strings.LastIndex(clean, "/")
				dir := clean[:idx]
				base := clean[idx+1:]
				if base == "" {
					return nil, fmt.Errorf("path must point to a file")
				}
				if dir != "" && dir != "/content" {
					if err := s.files.Mkdir(ctx, acc, name, dir); err != nil {
						return nil, err
					}
				}
				if err := s.files.UploadStream(ctx, acc, name, dir, base, bytes.NewReader(data)); err != nil {
					return nil, err
				}
				if mode != "" {
					if err := s.files.Chmod(ctx, acc, name, clean, mode); err != nil {
						return nil, err
					}
				}
				res := map[string]any{"ok": true, "path": clean, "bytes": len(data)}
				if mode != "" {
					res["mode"] = mode
				}
				return res, nil
			},
		},
		{
			Name:        "colab_download_file",
			Description: "Download a file from the Colab VM as base64 (for binaries or full content).",
			InputSchema: acctSessionSchema(map[string]any{
				"path":     propString("Remote file path"),
				"maxBytes": propInt("Maximum bytes to download (default 10485760, max 10485760)"),
			}, "path"),
			Annotations: readOnlyAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				acc, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				name, err := argString(args, "sessionName", true)
				if err != nil {
					return nil, err
				}
				p, err := argString(args, "path", true)
				if err != nil {
					return nil, err
				}
				maxBytes, _ := argInt(args, "maxBytes", 10<<20)
				if maxBytes <= 0 || maxBytes > 10<<20 {
					maxBytes = 10 << 20
				}
				var buf bytes.Buffer
				limit := &limitedWriter{w: &buf, remaining: maxBytes + 1}
				if _, err := s.files.DownloadStream(ctx, acc, name, p, limit); err != nil {
					return nil, err
				}
				raw := buf.Bytes()
				truncated := false
				if len(raw) > maxBytes {
					raw = raw[:maxBytes]
					truncated = true
				}
				return map[string]any{
					"path":      p,
					"size":      len(raw),
					"truncated": truncated,
					"encoding":  "base64",
					"content":   base64.StdEncoding.EncodeToString(raw),
				}, nil
			},
		},
		{
			Name:        "colab_delete_file",
			Description: "Delete a file or directory on the Colab VM. Requires confirm=true.",
			InputSchema: acctSessionSchema(map[string]any{
				"path":    propString("Remote path"),
				"confirm": propBool("Must be true"),
			}, "path"),
			Annotations: destructiveAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				acc, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				name, err := argString(args, "sessionName", true)
				if err != nil {
					return nil, err
				}
				p, err := argString(args, "path", true)
				if err != nil {
					return nil, err
				}
				if err := requireConfirm(args); err != nil {
					return nil, err
				}
				if err := s.files.Delete(ctx, acc, name, p); err != nil {
					return nil, err
				}
				return map[string]bool{"ok": true}, nil
			},
		},
		{
			Name:        "colab_get_telemetry",
			Description: "Get a telemetry snapshot for a running session (VM CPU/RAM/GPU/TPU/disk/network/latency and detected ports).",
			InputSchema: acctSessionSchema(nil),
			Annotations: readOnlyAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				acc, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				name, err := argString(args, "sessionName", true)
				if err != nil {
					return nil, err
				}
				return s.telemetry.Snapshot(ctx, acc, name), nil
			},
		},
		{
			Name:        "colab_start_drive_mount",
			Description: "Start mounting Google Drive on a session. Returns a mountJobId; watch for authorization with confirm/cancel tools.",
			InputSchema: acctSessionSchema(map[string]any{
				"mountPath": propString("Mount path (default /content/drive)"),
			}),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				acc, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				name, err := argString(args, "sessionName", true)
				if err != nil {
					return nil, err
				}
				mountPath, _ := argString(args, "mountPath", false)
				jobID, err := s.mounts.StartMount(ctx, acc, name, mountPath)
				if err != nil {
					return nil, err
				}
				return map[string]string{"mountJobId": jobID}, nil
			},
		},
		{
			Name:        "colab_get_drive_mount_status",
			Description: "Get the status of a Google Drive mount job by mountJobId, or the latest mount status for (accountId, sessionName).",
			InputSchema: schemaObject(map[string]any{
				"mountJobId":  propString("Mount job id from colab_start_drive_mount"),
				"accountId":   propString("Colab account id (when mountJobId is omitted)"),
				"sessionName": propString("Local Colab session name (when mountJobId is omitted)"),
			}),
			Annotations: readOnlyAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				jobID, err := argString(args, "mountJobId", false)
				if err != nil {
					return nil, err
				}
				if strings.TrimSpace(jobID) != "" {
					st, ok := s.mounts.Status(jobID)
					if !ok {
						return nil, fmt.Errorf("mount job %q not found", jobID)
					}
					return st, nil
				}
				acc, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				name, err := argString(args, "sessionName", true)
				if err != nil {
					return nil, err
				}
				st, ok := s.mounts.LatestForSession(acc, name)
				if !ok {
					return map[string]any{
						"accountId":   acc,
						"sessionName": name,
						"status":      "none",
					}, nil
				}
				return st, nil
			},
		},
		{
			Name:        "colab_confirm_drive_mount",
			Description: "Confirm Google Drive authorization and continue mounting.",
			InputSchema: schemaObject(map[string]any{
				"mountJobId": propString("Mount job id"),
			}, "mountJobId"),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				jobID, err := argString(args, "mountJobId", true)
				if err != nil {
					return nil, err
				}
				if err := s.mounts.Confirm(jobID); err != nil {
					return nil, err
				}
				return map[string]bool{"ok": true}, nil
			},
		},
		{
			Name:        "colab_cancel_drive_mount",
			Description: "Cancel a pending Google Drive mount job.",
			InputSchema: schemaObject(map[string]any{
				"mountJobId": propString("Mount job id"),
			}, "mountJobId"),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				jobID, err := argString(args, "mountJobId", true)
				if err != nil {
					return nil, err
				}
				if err := s.mounts.Cancel(jobID); err != nil {
					return nil, err
				}
				return map[string]bool{"ok": true}, nil
			},
		},
		{
			Name:        "colab_get_settings",
			Description: "Read app settings.",
			InputSchema: schemaObject(map[string]any{}),
			Annotations: readOnlyAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				return s.store.LoadSettings()
			},
		},
		{
			Name:        "colab_update_settings",
			Description: "Update allowlisted settings fields: proxyUrl, colabBinaryPath, defaultMountPath, autoForwardPorts, authBrowserMode, authMode, sessionStartupTimeoutSec, terminalZshSyntaxHighlighting, terminalZshAutosuggestions, terminalZshRobbyrussellTheme.",
			InputSchema: schemaObject(map[string]any{
				"proxyUrl":                      propString("Proxy URL"),
				"colabBinaryPath":               propString("Path to colab binary"),
				"defaultMountPath":              propString("Default Drive mount path"),
				"autoForwardPorts":              propBool("Auto-forward newly detected ports"),
				"authBrowserMode":               propString("chrome or electron"),
				"authMode":                      propString("adc or oauth2"),
				"sessionStartupTimeoutSec":      propInt("Session readiness timeout in seconds"),
				"terminalZshSyntaxHighlighting": propBool("Enable zsh-syntax-highlighting in remote zsh"),
				"terminalZshAutosuggestions":    propBool("Enable zsh-autosuggestions in remote zsh"),
				"terminalZshRobbyrussellTheme":  propBool("Use robbyrussell theme in remote zsh"),
			}),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				cfg, err := s.store.LoadSettings()
				if err != nil {
					return nil, err
				}
				if v, ok := args["proxyUrl"].(string); ok {
					cfg.ProxyURL = strings.TrimSpace(v)
				}
				if v, ok := args["colabBinaryPath"].(string); ok {
					cfg.ColabBinaryPath = strings.TrimSpace(v)
				}
				if v, ok := args["defaultMountPath"].(string); ok {
					cfg.DefaultMountPath = strings.TrimSpace(v)
				}
				if v, ok := args["autoForwardPorts"].(bool); ok {
					cfg.AutoForwardPorts = v
				}
				if v, ok := args["authBrowserMode"].(string); ok {
					cfg.AuthBrowserMode = v
				}
				if v, ok := args["authMode"].(string); ok {
					cfg.AuthMode = v
				}
				if _, ok := args["sessionStartupTimeoutSec"]; ok {
					n, err := argInt(args, "sessionStartupTimeoutSec", cfg.SessionStartupTimeoutSec)
					if err != nil {
						return nil, err
					}
					cfg.SessionStartupTimeoutSec = n
				}
				if v, ok := args["terminalZshSyntaxHighlighting"].(bool); ok {
					cfg.TerminalZshSyntaxHighlight = v
				}
				if v, ok := args["terminalZshAutosuggestions"].(bool); ok {
					cfg.TerminalZshAutosuggestions = v
				}
				if v, ok := args["terminalZshRobbyrussellTheme"].(bool); ok {
					cfg.TerminalZshRobbyrussell = v
				}
				if err := s.store.SaveSettings(cfg); err != nil {
					return nil, err
				}
				return s.store.LoadSettings()
			},
		},
		{
			Name:        "colab_get_template_schema",
			Description: "Return the self-describing declarative app template JSON schema, placeholders, snapshot rules, and validation constraints.",
			InputSchema: schemaObject(map[string]any{}),
			Annotations: readOnlyAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				return templates.SchemaSpec(), nil
			},
		},
		{
			Name:        "colab_list_templates",
			Description: "List all registered declarative app templates.",
			InputSchema: schemaObject(map[string]any{}),
			Annotations: readOnlyAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				if err := s.templateStoreErr(); err != nil {
					return nil, err
				}
				list, err := s.templates.List()
				if err != nil {
					return nil, err
				}
				return map[string]any{"templates": list}, nil
			},
		},
		{
			Name:        "colab_get_template",
			Description: "Get a declarative app template by templateId (for example, reference the builtin comfyui template).",
			InputSchema: schemaObject(map[string]any{
				"templateId": propString("Template id"),
			}, "templateId"),
			Annotations: readOnlyAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				if err := s.templateStoreErr(); err != nil {
					return nil, err
				}
				id, err := argString(args, "templateId", true)
				if err != nil {
					return nil, err
				}
				return s.templates.Get(id)
			},
		},
		{
			Name:        "colab_upsert_template",
			Description: "Validate and create or update a declarative app template.",
			InputSchema: schemaObject(map[string]any{
				"template": map[string]any{
					"type":        "object",
					"description": "Full template JSON object matching colab_get_template_schema",
				},
			}, "template"),
			Annotations: writeAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				if err := s.templateStoreErr(); err != nil {
					return nil, err
				}
				rawTpl, ok := args["template"]
				if !ok || rawTpl == nil {
					return nil, fmt.Errorf("missing required argument %q", "template")
				}
				if _, ok := rawTpl.(map[string]any); !ok {
					return nil, fmt.Errorf("argument %q must be an object", "template")
				}
				b, err := json.Marshal(rawTpl)
				if err != nil {
					return nil, fmt.Errorf("invalid template object: %w", err)
				}
				var tpl templates.Template
				if err := json.Unmarshal(b, &tpl); err != nil {
					return nil, fmt.Errorf("invalid template schema: %w", err)
				}
				return s.templates.Upsert(tpl)
			},
		},
		{
			Name:        "colab_delete_template",
			Description: "Delete a non-builtin app template. Requires confirm=true.",
			InputSchema: schemaObject(map[string]any{
				"templateId": propString("Template id"),
				"confirm":    propBool("Must be true"),
			}, "templateId"),
			Annotations: destructiveAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				if err := s.templateStoreErr(); err != nil {
					return nil, err
				}
				id, err := argString(args, "templateId", true)
				if err != nil {
					return nil, err
				}
				if err := requireConfirm(args); err != nil {
					return nil, err
				}
				if err := s.templates.Delete(id); err != nil {
					return nil, err
				}
				return map[string]bool{"ok": true}, nil
			},
		},
		{
			Name:        "colab_deploy_template",
			Description: "Start deploying a declarative app template on a Colab session and return its deployId and initial state.",
			InputSchema: acctSessionSchema(map[string]any{
				"templateId": propString("Template id to deploy"),
				"params": map[string]any{
					"type":        "object",
					"description": "Optional template parameter overrides keyed by param.key",
				},
				"skipSnapshot":    propBool("Skip restoring an existing environment snapshot and run installScript"),
				"replaceExisting": propBool("Stop any active deployment on this session before starting the new one"),
			}, "templateId"),
			Annotations: writeAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				if err := s.templateStoreErr(); err != nil {
					return nil, err
				}
				acc, err := argString(args, "accountId", true)
				if err != nil {
					return nil, err
				}
				name, err := argString(args, "sessionName", true)
				if err != nil {
					return nil, err
				}
				tplID, err := argString(args, "templateId", true)
				if err != nil {
					return nil, err
				}
				var params map[string]any
				if rawParams, ok := args["params"]; ok && rawParams != nil {
					m, ok := rawParams.(map[string]any)
					if !ok {
						return nil, fmt.Errorf("argument %q must be an object", "params")
					}
					params = m
				}
				skipSnapshot, err := argBool(args, "skipSnapshot", false)
				if err != nil {
					return nil, err
				}
				replaceExisting, err := argBool(args, "replaceExisting", false)
				if err != nil {
					return nil, err
				}
				return s.deploys.Start(ctx, acc, name, deploy.DeployReq{
					TemplateID:      tplID,
					Params:          params,
					SkipSnapshot:    skipSnapshot,
					ReplaceExisting: replaceExisting,
				})
			},
		},
		{
			Name:        "colab_list_deployments",
			Description: "List app template deployments, optionally filtered by accountId and sessionName.",
			InputSchema: schemaObject(map[string]any{
				"accountId":   propString("Optional Colab account id filter"),
				"sessionName": propString("Optional Colab session name filter"),
			}),
			Annotations: readOnlyAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				acc, err := argString(args, "accountId", false)
				if err != nil {
					return nil, err
				}
				name, err := argString(args, "sessionName", false)
				if err != nil {
					return nil, err
				}
				return map[string]any{"deployments": s.deploys.List(acc, name)}, nil
			},
		},
		{
			Name:        "colab_get_deployment",
			Description: "Get deployment status, forwarded ports, and incremental deployment logs starting from logOffset.",
			InputSchema: schemaObject(map[string]any{
				"deployId":    propString("Deployment id from colab_deploy_template"),
				"logOffset":   propInt("Absolute byte offset from previous read (default 0)"),
				"maxLogBytes": propInt("Maximum log bytes to return (default 65536, max 262144)"),
			}, "deployId"),
			Annotations: readOnlyAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				deployID, err := argString(args, "deployId", true)
				if err != nil {
					return nil, err
				}
				offset, err := argInt(args, "logOffset", 0)
				if err != nil {
					return nil, err
				}
				if offset < 0 {
					offset = 0
				}
				maxLogBytes, err := argInt(args, "maxLogBytes", 65536)
				if err != nil {
					return nil, err
				}
				if maxLogBytes <= 0 {
					maxLogBytes = 65536
				}
				if maxLogBytes > 262144 {
					maxLogBytes = 262144
				}
				dep, ok := s.deploys.Get(deployID)
				if !ok {
					return nil, deploy.ErrNotFound
				}
				data, next, status, err := s.deploys.ReadLogs(deployID, uint64(offset))
				if err != nil {
					return nil, err
				}
				var truncated bool
				data, next, truncated = truncateDeployLogs(data, next, maxLogBytes)
				return map[string]any{
					"deployment": dep,
					"output":     string(data),
					"nextOffset": next,
					"status":     status,
					"truncated":  truncated,
				}, nil
			},
		},
		{
			Name:        "colab_stop_deployment",
			Description: "Cancel an in-progress deployment or stop a running deployed service/task.",
			InputSchema: schemaObject(map[string]any{
				"deployId": propString("Deployment id"),
			}, "deployId"),
			Annotations: writeAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				deployID, err := argString(args, "deployId", true)
				if err != nil {
					return nil, err
				}
				if err := s.deploys.Cancel(ctx, deployID); err != nil {
					return nil, err
				}
				return map[string]bool{"ok": true}, nil
			},
		},
		{
			Name:        "colab_save_deployment_snapshot",
			Description: "Package and save the current deployment environment snapshot to Google Drive.",
			InputSchema: schemaObject(map[string]any{
				"deployId": propString("Deployment id"),
			}, "deployId"),
			Annotations: writeAnnotations(),
			Handler: func(ctx context.Context, args map[string]any) (any, error) {
				deployID, err := argString(args, "deployId", true)
				if err != nil {
					return nil, err
				}
				return s.deploys.SaveSnapshot(ctx, deployID)
			},
		},
	}
}

type limitedWriter struct {
	w         io.Writer
	remaining int
}

func (l *limitedWriter) Write(p []byte) (int, error) {
	orig := len(p)
	if l.remaining <= 0 {
		return orig, nil
	}
	if len(p) > l.remaining {
		p = p[:l.remaining]
	}
	n, err := l.w.Write(p)
	l.remaining -= n
	if err != nil {
		return n, err
	}
	return orig, nil
}

type execResult struct {
	Output    string
	ExitCode  int
	TimedOut  bool
	Truncated bool
}

func (s *Server) execRemoteCommand(ctx context.Context, accountID, sessionName, command, cwd string, timeout time.Duration, maxOutputBytes int) (any, error) {
	info, token, err := s.terminals.CreateExec(ctx, accountID, sessionName, command, cwd, 200, 50)
	if err != nil {
		return nil, err
	}
	keepTerminal := false
	defer func() {
		if !keepTerminal {
			_ = s.terminals.Terminate(info.ID)
		}
	}()
	s.hub.Publish(Event{Type: "terminal_created", Data: info})

	beginMarker := []byte("\x1b]777;__COLAB_MCP_BEGIN_" + token + "__\x07")
	endPrefix := []byte("\x1b]777;__COLAB_MCP_END_" + token + "_")
	const endSuffix = "__\x07"

	res := execResult{}
	lossDetected := false
	beginSeen := false
	var pending []byte
	var win []byte
	var out []byte

	commit := func(p []byte) {
		if len(p) == 0 {
			return
		}
		remaining := maxOutputBytes - len(out)
		if remaining <= 0 {
			res.Truncated = true
			return
		}
		if len(p) > remaining {
			p = p[:remaining]
			res.Truncated = true
		}
		out = append(out, p...)
	}

	deadline := time.NewTimer(timeout)
	defer deadline.Stop()
	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()

	keep := len(endPrefix) + 32
	beginKeep := len(beginMarker) - 1
	var offset uint64
	done := false
	for !done {
		data, next, status, err := s.terminals.Read(info.ID, offset)
		if err != nil {
			return nil, err
		}
		if next > offset {
			if uint64(len(data)) < next-offset {
				lossDetected = true
			}
			offset = next
			if !beginSeen {
				pending = append(pending, data...)
				if idx := bytes.Index(pending, beginMarker); idx >= 0 {
					beginSeen = true
					win = append(win, pending[idx+len(beginMarker):]...)
					pending = nil
				} else if len(pending) > beginKeep {
					pending = append(pending[:0], pending[len(pending)-beginKeep:]...)
				}
			} else {
				win = append(win, data...)
			}
		}

		if beginSeen {
			if idx := bytes.Index(win, endPrefix); idx >= 0 {
				rest := win[idx+len(endPrefix):]
				if endIdx := bytes.Index(rest, []byte(endSuffix)); endIdx >= 0 {
					digits := rest[:endIdx]
					if code, perr := strconv.Atoi(string(digits)); perr == nil {
						commit(win[:idx])
						res.ExitCode = code
						done = true
					}
				}
			}
			if !done && len(win) > keep {
				commit(win[:len(win)-keep])
				win = append(win[:0], win[len(win)-keep:]...)
			}
		}

		if done {
			break
		}
		if status == "exited" {
			if beginSeen {
				commit(win)
			}
			res.ExitCode = -1
			done = true
			break
		}

		select {
		case <-ctx.Done():
			res.Output = "context canceled"
			res.ExitCode = -1
			return mcpExecPayload(res, maxOutputBytes), nil
		case <-deadline.C:
			res.TimedOut = true
			res.ExitCode = -1
			if beginSeen {
				commit(win)
			}
			done = true
		case <-ticker.C:
		}
	}

	if lossDetected {
		res.Truncated = true
	}
	keepTerminal = true
	cleaned := strings.ReplaceAll(string(out), "\r\n", "\n")
	cleaned = colab.SanitizeOutput(cleaned)
	if len(cleaned) > maxOutputBytes {
		cleaned = cleaned[:maxOutputBytes]
		res.Truncated = true
	}
	res.Output = cleaned
	return mcpExecPayload(res, maxOutputBytes), nil
}

func mcpExecPayload(res execResult, _ int) any {
	return map[string]any{
		"output":    res.Output,
		"exitCode":  res.ExitCode,
		"timedOut":  res.TimedOut,
		"truncated": res.Truncated,
	}
}

func asExitError(err error, target **ssh.ExitError) bool {
	for err != nil {
		if e, ok := err.(*ssh.ExitError); ok {
			*target = e
			return true
		}
		unwrapper, ok := err.(interface{ Unwrap() error })
		if !ok {
			return false
		}
		err = unwrapper.Unwrap()
	}
	return false
}

func shellQuotePath(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "'\"'\"'") + "'"
}
