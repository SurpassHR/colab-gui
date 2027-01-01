package templates

func builtinComfyUI() Template {
	return Template{
		SchemaVersion: 1,
		ID:            "comfyui",
		Name:          "ComfyUI",
		Description:   "默认声明式参考模板：冷热分层挂载 Google Drive 模型与输出，使用 uv 复用 Colab 预装 PyTorch 并自动保存单文件环境快照。",
		Category:      "inference",
		Builtin:       true,
		Runtime: RuntimeConfig{
			Accelerator:       "L4",
			HighMem:           false,
			SessionNamePrefix: "comfyui",
			RequireDrive:      true,
			MountPath:         "/content/drive",
		},
		Params: []TemplateParam{
			{
				Key:         "INSTALL_MANAGER",
				Label:       "安装 ComfyUI-Manager",
				Type:        "boolean",
				Default:     true,
				Required:    false,
				Description: "首次安装时一并克隆 ComfyUI-Manager 插件",
			},
			{
				Key:         "EXTRA_ARGS",
				Label:       "额外启动参数",
				Type:        "string",
				Default:     "--preview-method auto",
				Required:    false,
				Description: "追加传递给 main.py 的启动参数",
			},
			{
				Key:         "HF_TOKEN",
				Label:       "Hugging Face Token",
				Type:        "secret",
				Required:    false,
				Description: "可选，下载受限模型时注入为环境变量",
			},
		},
		Env: map[string]string{
			"COMFYUI_DIR":                   "/content/ComfyUI",
			"COMFYUI_VENV":                  "/content/.venvs/comfyui",
			"PIP_DISABLE_PIP_VERSION_CHECK": "1",
		},
		Drive: DriveConfig{
			EnsureDirs: []string{
				"{{driveRoot}}/colab-apps/comfyui/snapshots",
				"{{driveRoot}}/colab-apps/comfyui/models/checkpoints",
				"{{driveRoot}}/colab-apps/comfyui/models/loras",
				"{{driveRoot}}/colab-apps/comfyui/models/vae",
				"{{driveRoot}}/colab-apps/comfyui/models/controlnet",
				"{{driveRoot}}/colab-apps/comfyui/output",
				"{{driveRoot}}/colab-apps/comfyui/input",
				"{{driveRoot}}/colab-apps/comfyui/user",
			},
			Symlinks: []SymlinkSpec{
				{Target: "{{driveRoot}}/colab-apps/comfyui/output", Link: "/content/ComfyUI/output"},
				{Target: "{{driveRoot}}/colab-apps/comfyui/input", Link: "/content/ComfyUI/input"},
				{Target: "{{driveRoot}}/colab-apps/comfyui/user", Link: "/content/ComfyUI/user"},
			},
			Files: []RenderedFileSpec{
				{
					Path:    "/content/ComfyUI/extra_model_paths.yaml",
					Content: "colab_drive:\n  base_path: {{driveRoot}}/colab-apps/comfyui/models\n  checkpoints: checkpoints\n  loras: loras\n  vae: vae\n  controlnet: controlnet\n",
				},
			},
		},
		Snapshot: SnapshotConfig{
			Enabled:                true,
			AutoSaveOnFirstInstall: true,
			ArchiveDir:             "{{driveRoot}}/colab-apps/comfyui/snapshots",
			ArchivePrefix:          "env",
			Paths:                  []string{"/content/ComfyUI", "/content/.venvs/comfyui"},
			Excludes: []string{
				"content/ComfyUI/output",
				"content/ComfyUI/input",
				"content/ComfyUI/user",
				"content/ComfyUI/extra_model_paths.yaml",
				"**/__pycache__",
			},
			FingerprintCmd: `python3 -c 'import sys, torch; v=f"{sys.version_info.major}{sys.version_info.minor}"; c=torch.version.cuda; print(f"py{v}-cu"+c.replace(".","") if c else f"py{v}-nocuda")' 2>/dev/null || python3 -c 'import sys; print(f"py{sys.version_info.major}{sys.version_info.minor}-nocuda")'`,
		},
		Lifecycle: LifecycleConfig{
			Workdir: "/content/ComfyUI",
			RunMode: "service",
			InstallScript: `set -euo pipefail
if ! command -v uv >/dev/null 2>&1; then
  pip install -q uv
fi
if [ ! -d /content/ComfyUI/.git ]; then
  git clone --depth 1 https://github.com/comfyanonymous/ComfyUI.git /content/ComfyUI
fi
if [ ! -x /content/.venvs/comfyui/bin/python ]; then
  uv venv --system-site-packages /content/.venvs/comfyui
fi
uv pip install --python /content/.venvs/comfyui/bin/python -r /content/ComfyUI/requirements.txt --exclude torch --exclude torchvision --exclude torchaudio 2>/dev/null || uv pip install --python /content/.venvs/comfyui/bin/python -r /content/ComfyUI/requirements.txt
if [ "${INSTALL_MANAGER:-true}" = "true" ] && [ ! -d /content/ComfyUI/custom_nodes/ComfyUI-Manager/.git ]; then
  mkdir -p /content/ComfyUI/custom_nodes
  git clone --depth 1 https://github.com/ltdrdata/ComfyUI-Manager.git /content/ComfyUI/custom_nodes/ComfyUI-Manager
fi
`,
			StartScript: `set -euo pipefail
exec /content/.venvs/comfyui/bin/python /content/ComfyUI/main.py --listen 127.0.0.1 --port 8188 --extra-model-paths-config /content/ComfyUI/extra_model_paths.yaml ${EXTRA_ARGS:-}
`,
		},
		Ports: []PortSpec{
			{
				RemotePort:  8188,
				LocalPort:   0,
				BindAddress: "127.0.0.1",
				Label:       "ComfyUI",
				Protocol:    "http",
			},
		},
		Healthcheck: HealthcheckConfig{
			Type:        "http",
			URL:         "http://127.0.0.1:8188/system_stats",
			TimeoutSec:  180,
			IntervalSec: 2,
		},
	}
}
