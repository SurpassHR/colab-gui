package templates

func SchemaSpec() map[string]any {
	return map[string]any{
		"schemaVersion": 1,
		"fields": map[string]any{
			"schemaVersion": map[string]any{
				"type":        "int",
				"required":    true,
				"const":       1,
				"description": "Schema version, must be 1.",
			},
			"id": map[string]any{
				"type":        "string",
				"required":    true,
				"pattern":     idPattern,
				"description": "Unique template identifier (lowercase letters, digits, underscore, hyphen).",
			},
			"name": map[string]any{
				"type":        "string",
				"required":    true,
				"description": "Human-readable display name shown in the UI.",
			},
			"description": map[string]any{
				"type":        "string",
				"required":    false,
				"description": "Short description of the template workload.",
			},
			"category": map[string]any{
				"type":        "string",
				"required":    false,
				"default":     "other",
				"enum":        []string{"inference", "training", "dev", "other"},
				"description": "Workload category.",
			},
			"builtin": map[string]any{
				"type":        "bool",
				"required":    false,
				"default":     false,
				"description": "Marks the built-in reference template (cannot be deleted via DELETE/MCP).",
			},
			"runtime": map[string]any{
				"type":     "object",
				"required": false,
				"fields": map[string]any{
					"accelerator": map[string]any{
						"type":    "string",
						"default": "T4",
						"enum":    []string{"CPU", "T4", "L4", "G4", "A100", "H100", "V5E1", "V6E1"},
					},
					"highMem":           map[string]any{"type": "bool", "default": false},
					"sessionNamePrefix": map[string]any{"type": "string"},
					"requireDrive":      map[string]any{"type": "bool", "default": false},
					"mountPath":         map[string]any{"type": "string", "description": "Defaults to global defaultMountPath (usually /content/drive)."},
				},
			},
			"params": map[string]any{
				"type":     "array",
				"required": false,
				"items": map[string]any{
					"key":         map[string]any{"type": "string", "required": true, "pattern": paramKeyPattern},
					"label":       map[string]any{"type": "string", "required": true},
					"type":        map[string]any{"type": "string", "required": true, "enum": []string{"string", "number", "boolean", "secret"}},
					"default":     map[string]any{"type": "scalar", "description": "Forbidden (must be omitted or empty string) for secret params."},
					"required":    map[string]any{"type": "bool", "default": false},
					"description": map[string]any{"type": "string"},
				},
			},
			"env": map[string]any{
				"type":        "map[string]string",
				"required":    false,
				"description": "Static environment variables exported into remote scripts; supports non-secret placeholder interpolation.",
			},
			"drive": map[string]any{
				"type":     "object",
				"required": false,
				"fields": map[string]any{
					"ensureDirs": map[string]any{"type": "[]string", "description": "Directories created via mkdir -p after Drive mount."},
					"symlinks":   map[string]any{"type": "[]object", "fields": map[string]string{"target": "string", "link": "string"}},
					"files":      map[string]any{"type": "[]object", "fields": map[string]string{"path": "must be under /content/", "content": "rendered with non-secret placeholders"}},
				},
			},
			"snapshot": map[string]any{
				"type":     "object",
				"required": false,
				"fields": map[string]any{
					"enabled":                map[string]any{"type": "bool", "default": false},
					"autoSaveOnFirstInstall": map[string]any{"type": "bool", "default": false, "description": "Set true to automatically save a snapshot after the first install."},
					"archiveDir":             map[string]any{"type": "string", "description": "Target Drive directory for snapshot archives."},
					"archivePrefix":          map[string]any{"type": "string", "default": "env"},
					"paths":                  map[string]any{"type": "[]string", "description": "Local paths under /content/ to archive (never /content or /content/drive*)."},
					"excludes":               map[string]any{"type": "[]string", "description": "Patterns passed to tar --exclude."},
					"fingerprintCmd":         map[string]any{"type": "string", "description": "Optional command outputting Python/CUDA fingerprint."},
				},
			},
			"lifecycle": map[string]any{
				"type":     "object",
				"required": true,
				"fields": map[string]any{
					"workdir":       map[string]any{"type": "string", "default": "/content"},
					"runMode":       map[string]any{"type": "string", "default": "service", "enum": []string{"service", "task"}},
					"installScript": map[string]any{"type": "string", "description": "Optional idempotent shell script run on snapshot miss or skipSnapshot=true."},
					"startScript":   map[string]any{"type": "string", "required": true},
					"stopScript":    map[string]any{"type": "string", "description": "Optional custom stop script; defaults to SIGTERM then SIGKILL on PID group."},
				},
			},
			"ports": map[string]any{
				"type":     "array",
				"required": false,
				"items": map[string]any{
					"remotePort":  map[string]any{"type": "int", "required": true, "range": "1..65535"},
					"localPort":   map[string]any{"type": "int", "default": 0, "description": "0 uses remotePort or next available port."},
					"bindAddress": map[string]any{"type": "string", "default": "127.0.0.1", "enum": []string{"127.0.0.1", "0.0.0.0"}},
					"label":       map[string]any{"type": "string"},
					"protocol":    map[string]any{"type": "string", "default": "http", "enum": []string{"http", "tcp"}},
				},
			},
			"healthcheck": map[string]any{
				"type":     "object",
				"required": false,
				"fields": map[string]any{
					"type":        map[string]any{"type": "string", "default": "none", "enum": []string{"http", "tcp", "none"}},
					"url":         map[string]any{"type": "string", "description": "Required when type is http."},
					"port":        map[string]any{"type": "int", "description": "TCP port (1..65535) when type is tcp."},
					"timeoutSec":  map[string]any{"type": "int", "default": 180},
					"intervalSec": map[string]any{"type": "int", "default": 2},
				},
			},
		},
		"placeholders": []map[string]string{
			{"token": "{{mountPath}}", "description": "Drive mount path (e.g. /content/drive)."},
			{"token": "{{driveRoot}}", "description": "Always equals {{mountPath}}/MyDrive."},
			{"token": "{{sessionName}}", "description": "Target Colab session name."},
			{"token": "{{accountId}}", "description": "Target Colab account ID."},
			{"token": "{{templateId}}", "description": "Template ID."},
			{"token": "{{param.<KEY>}}", "description": "Non-secret parameter value. Secret params are rejected in placeholders."},
		},
		"runModes": map[string]string{
			"service": "Long-running daemon started via nohup setsid with PID/log files, optional healthcheck, automatic port forwarding, and live PID monitoring.",
			"task":    "Foreground one-shot or training command streamed until exit; status becomes completed on exit code 0 or failed otherwise.",
		},
		"snapshotRules": []string{
			"Keep code repositories and Python venvs on local /content disk, never directly on Google Drive FUSE.",
			"Every entry in snapshot.paths must be strictly under /content/ and must not be /content or /content/drive or any subpath of /content/drive.",
			"Exclude symlinks pointing to Drive, rendered local config files, and __pycache__ from snapshot archives.",
			"Snapshots are archived relative to / (tar -C /) as <archivePrefix>-<fingerprint>.tar.zst (fallback .tar.gz).",
			"Saves write to a temp file first, rotate any existing archive to .prev, then atomically rename into place.",
		},
		"secretRules": []string{
			"Parameters with type \"secret\" must not define a non-empty default in template files.",
			"Secret parameters must never be referenced via {{param.<KEY>}} placeholders anywhere in a template.",
			"Secret values are injected only at runtime via shell-quoted export KEY='value' environment variables.",
			"Secret values are held only in memory for active deployments, redacted as *** in logs (length >= 4), and omitted from API/SSE/WS status payloads.",
		},
		"examples": []map[string]any{
			{
				"schemaVersion": 1,
				"id":            "minimal-task",
				"name":          "Minimal Training Task",
				"category":      "training",
				"runtime": map[string]any{
					"accelerator":       "T4",
					"highMem":           false,
					"sessionNamePrefix": "train",
					"requireDrive":      true,
				},
				"lifecycle": map[string]any{
					"workdir":     "/content",
					"runMode":     "task",
					"startScript": "set -euo pipefail\npython3 -c \"print('hello from colab')\"\n",
				},
			},
		},
	}
}
