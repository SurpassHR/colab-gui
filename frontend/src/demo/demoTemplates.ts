import type { AppTemplate } from '../api/types';

export const DEFAULT_COMFYUI_TEMPLATE: AppTemplate = {
  schemaVersion: 1,
  id: 'comfyui',
  name: 'ComfyUI',
  description:
    '默认声明式参考模板：冷热分层挂载 Google Drive 模型与输出，使用 uv 复用 Colab 预装 PyTorch 并自动保存单文件环境快照。',
  category: 'inference',
  builtin: true,
  runtime: {
    accelerator: 'L4',
    highMem: false,
    sessionNamePrefix: 'comfyui',
    requireDrive: true,
    mountPath: '/content/drive',
  },
  params: [
    {
      key: 'INSTALL_MANAGER',
      label: '安装 ComfyUI-Manager',
      type: 'boolean',
      default: true,
      required: false,
      description: '首次安装时一并克隆 ComfyUI-Manager 插件',
    },
    {
      key: 'EXTRA_ARGS',
      label: '额外启动参数',
      type: 'string',
      default: '--preview-method auto',
      required: false,
      description: '追加传递给 main.py 的启动参数',
    },
    {
      key: 'HF_TOKEN',
      label: 'Hugging Face Token',
      type: 'secret',
      required: false,
      description: '可选，下载受限模型时注入为环境变量',
    },
  ],
  env: {
    COMFYUI_DIR: '/content/ComfyUI',
    COMFYUI_VENV: '/content/.venvs/comfyui',
    PIP_DISABLE_PIP_VERSION_CHECK: '1',
  },
  drive: {
    ensureDirs: [
      '{{driveRoot}}/colab-apps/comfyui/snapshots',
      '{{driveRoot}}/colab-apps/comfyui/models/checkpoints',
      '{{driveRoot}}/colab-apps/comfyui/models/loras',
      '{{driveRoot}}/colab-apps/comfyui/models/vae',
      '{{driveRoot}}/colab-apps/comfyui/models/controlnet',
      '{{driveRoot}}/colab-apps/comfyui/output',
      '{{driveRoot}}/colab-apps/comfyui/input',
      '{{driveRoot}}/colab-apps/comfyui/user',
    ],
    symlinks: [
      { target: '{{driveRoot}}/colab-apps/comfyui/output', link: '/content/ComfyUI/output' },
      { target: '{{driveRoot}}/colab-apps/comfyui/input', link: '/content/ComfyUI/input' },
      { target: '{{driveRoot}}/colab-apps/comfyui/user', link: '/content/ComfyUI/user' },
    ],
    files: [
      {
        path: '/content/ComfyUI/extra_model_paths.yaml',
        content:
          'colab_drive:\n  base_path: {{driveRoot}}/colab-apps/comfyui/models\n  checkpoints: checkpoints\n  loras: loras\n  vae: vae\n  controlnet: controlnet\n',
      },
    ],
  },
  snapshot: {
    enabled: true,
    autoSaveOnFirstInstall: true,
    archiveDir: '{{driveRoot}}/colab-apps/comfyui/snapshots',
    archivePrefix: 'env',
    paths: ['/content/ComfyUI', '/content/.venvs/comfyui'],
    excludes: [
      'content/ComfyUI/output',
      'content/ComfyUI/input',
      'content/ComfyUI/user',
      'content/ComfyUI/extra_model_paths.yaml',
      '**/__pycache__',
    ],
    fingerprintCmd:
      `python3 -c 'import sys, torch; v=f"{sys.version_info.major}{sys.version_info.minor}"; c=torch.version.cuda; print(f"py{v}-cu"+c.replace(".","") if c else f"py{v}-nocuda")' 2>/dev/null || python3 -c 'import sys; print(f"py{sys.version_info.major}{sys.version_info.minor}-nocuda")'`,
  },
  lifecycle: {
    workdir: '/content/ComfyUI',
    runMode: 'service',
    installScript: `set -euo pipefail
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
if [ "\${INSTALL_MANAGER:-true}" = "true" ] && [ ! -d /content/ComfyUI/custom_nodes/ComfyUI-Manager/.git ]; then
  mkdir -p /content/ComfyUI/custom_nodes
  git clone --depth 1 https://github.com/ltdrdata/ComfyUI-Manager.git /content/ComfyUI/custom_nodes/ComfyUI-Manager
fi
`,
    startScript: `set -euo pipefail
exec /content/.venvs/comfyui/bin/python /content/ComfyUI/main.py --listen 127.0.0.1 --port 8188 --extra-model-paths-config /content/ComfyUI/extra_model_paths.yaml \${EXTRA_ARGS:-}
`,
  },
  ports: [
    {
      remotePort: 8188,
      localPort: 0,
      bindAddress: '127.0.0.1',
      label: 'ComfyUI',
      protocol: 'http',
    },
  ],
  healthcheck: {
    type: 'http',
    url: 'http://127.0.0.1:8188/system_stats',
    timeoutSec: 180,
    intervalSec: 2,
  },
};
