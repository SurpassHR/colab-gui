import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ApiClient } from '../api/client';
import { isSessionLimitError } from '../api/errors';
import { getPlatformBridge } from '../platform/bridge';
import {
  loadLastStateSnapshot,
  saveLastStateSnapshot,
  type PersistedWorkbenchState,
} from './stateSnapshot';
import type {
  Accelerator,
  Account,
  AppSettings,
  AppTemplate,
  BrowserProfile,
  DeployTemplateReq,
  DeploymentInfo,
  DetectedPort,
  DriveMountJob,
  FileEntry,
  ForwardRule,
  ForwardedPortInfo,
  SessionInfo,
  TelemetrySnapshot,
  TerminalInfo,
  ToastMessage,
} from '../api/types';

function sessionKey(accountId: string, sessionName: string) {
  return `${accountId}::${sessionName}`;
}

function isTerminalDeploymentStatus(status: DeploymentInfo['status']): boolean {
  return status === 'completed' || status === 'failed' || status === 'canceled' || status === 'stopped';
}

function redactSecrets(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join('***');
    }
  }
  return out;
}

const DEFAULT_COMFYUI_TEMPLATE: AppTemplate = {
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

const ACCELERATOR_BURN_RATE: Record<Accelerator, number> = {
  CPU: 0.07,
  T4: 1.96,
  L4: 4.82,
  G4: 6.45,
  A100: 11.77,
  H100: 18.4,
  V5E1: 3.12,
  V6E1: 6.8,
};

function makeBaseFiles(driveMounted: boolean): FileEntry[] {
  const base: FileEntry[] = [
    {
      name: 'workspace',
      path: '/content/workspace',
      type: 'directory',
      modifiedAt: '12 分钟前',
      children: [
        { name: 'train.py', path: '/content/workspace/train.py', type: 'file', size: 14280, modifiedAt: '12 分钟前' },
        { name: 'eval.py', path: '/content/workspace/eval.py', type: 'file', size: 6120, modifiedAt: '1 小时前' },
        { name: 'config.yaml', path: '/content/workspace/config.yaml', type: 'file', size: 1840, modifiedAt: '2 小时前' },
        { name: 'requirements.txt', path: '/content/workspace/requirements.txt', type: 'file', size: 642, modifiedAt: '今天 14:20' },
      ],
    },
    {
      name: 'checkpoints',
      path: '/content/checkpoints',
      type: 'directory',
      modifiedAt: '5 分钟前',
      children: [
        { name: 'epoch_03.pt', path: '/content/checkpoints/epoch_03.pt', type: 'file', size: 428_340_000, modifiedAt: '5 分钟前' },
        { name: 'metrics.json', path: '/content/checkpoints/metrics.json', type: 'file', size: 3420, modifiedAt: '4 分钟前' },
      ],
    },
    {
      name: 'logs',
      path: '/content/logs',
      type: 'directory',
      modifiedAt: '刚刚',
      children: [
        { name: 'train.log', path: '/content/logs/train.log', type: 'file', size: 92400, modifiedAt: '刚刚' },
      ],
    },
    {
      name: 'README.md',
      path: '/content/README.md',
      type: 'file',
      size: 2150,
      modifiedAt: '今天 10:05',
    },
  ];

  if (driveMounted) {
    base.unshift({
      name: 'drive',
      path: '/content/drive',
      type: 'directory',
      isDriveRoot: true,
      modifiedAt: '已挂载',
      children: [
        {
          name: 'MyDrive',
          path: '/content/drive/MyDrive',
          type: 'directory',
          modifiedAt: '已同步',
          children: [
            {
              name: 'datasets',
              path: '/content/drive/MyDrive/datasets',
              type: 'directory',
              children: [
                {
                  name: 'imagenet_subset.tar',
                  path: '/content/drive/MyDrive/datasets/imagenet_subset.tar',
                  type: 'file',
                  size: 1_842_000_000,
                  modifiedAt: '昨天 21:40',
                },
                {
                  name: 'labels (v2).csv',
                  path: '/content/drive/MyDrive/datasets/labels (v2).csv',
                  type: 'file',
                  size: 512_000,
                  modifiedAt: '昨天 18:12',
                },
              ],
            },
            {
              name: 'models',
              path: '/content/drive/MyDrive/models',
              type: 'directory',
              children: [
                {
                  name: 'llama-lora-final.safetensors',
                  path: '/content/drive/MyDrive/models/llama-lora-final.safetensors',
                  type: 'file',
                  size: 312_000_000,
                  modifiedAt: '3 天前',
                },
              ],
            },
          ],
        },
      ],
    });
  }

  return base;
}

const INITIAL_ACCOUNTS: Account[] = [
  {
    id: 'acc-alice',
    email: 'alice.ml@gmail.com',
    displayName: 'Alice Lin',
    initials: 'AL',
    avatarColor: '#f59e0b',
    usage: {
      paidComputeUnitsBalance: 142.8,
      consumptionRateHourly: 13.73,
      assignmentsCount: 2,
      tier: 'pro',
      tierLabel: 'Paid Pro',
      eligibleGpus: ['G4', 'A100', 'L4', 'T4'],
      ineligibleGpus: ['H100'],
      eligibleTpus: ['V6E1', 'V5E1'],
      fetchedAt: new Date().toISOString(),
    },
    sessions: [
      {
        name: 'train-a100',
        accountId: 'acc-alice',
        accelerator: 'A100',
        highMem: true,
        status: 'running',
        driveMounted: true,
        mountPath: '/content/drive',
        uptimeMinutes: 46,
        webUrl: 'https://colab.research.google.com/notebooks/empty.ipynb',
      },
      {
        name: 'eval-t4',
        accountId: 'acc-alice',
        accelerator: 'T4',
        highMem: false,
        status: 'running',
        driveMounted: false,
        mountPath: '/content/drive',
        uptimeMinutes: 18,
        webUrl: 'https://colab.research.google.com/notebooks/empty.ipynb',
      },
    ],
  },
  {
    id: 'acc-bob',
    email: 'bob.research@gmail.com',
    displayName: 'Bob Zhang',
    initials: 'BZ',
    avatarColor: '#2dd4bf',
    usage: {
      paidComputeUnitsBalance: 64.5,
      consumptionRateHourly: 4.82,
      assignmentsCount: 1,
      tier: 'pro',
      tierLabel: 'Paid Pro',
      eligibleGpus: ['G4', 'A100', 'L4', 'T4'],
      ineligibleGpus: ['H100'],
      eligibleTpus: ['V6E1', 'V5E1'],
      fetchedAt: new Date().toISOString(),
    },
    sessions: [
      {
        name: 'gradio-l4',
        accountId: 'acc-bob',
        accelerator: 'L4',
        highMem: false,
        status: 'running',
        driveMounted: true,
        mountPath: '/content/drive',
        uptimeMinutes: 82,
        webUrl: 'https://colab.research.google.com/notebooks/empty.ipynb',
      },
    ],
  },
];

const INITIAL_BROWSER_PROFILES: BrowserProfile[] = [
  { id: 'prof-chrome-1', browser: 'chrome', profileName: 'Personal', profileDirectory: 'Default', emailHint: 'alice.ml@gmail.com', cookieCount: 18 },
  { id: 'prof-chrome-2', browser: 'chrome', profileName: 'Lab Work', profileDirectory: 'Profile 1', emailHint: 'charlie.lab@gmail.com', cookieCount: 14 },
  { id: 'prof-firefox-1', browser: 'firefox', profileName: 'default-release', emailHint: 'bob.research@gmail.com', cookieCount: 11 },
];

const INITIAL_TERMINALS: TerminalInfo[] = [
  {
    id: 'term-1',
    accountId: 'acc-alice',
    sessionName: 'train-a100',
    title: 'train-a100 (zsh)',
    status: 'connected',
    bufferBytes: 4820,
    maxBufferBytes: 262144,
  },
];

const INITIAL_FORWARDS: ForwardRule[] = [
  {
    id: 'fwd-1',
    accountId: 'acc-alice',
    sessionName: 'train-a100',
    remotePort: 6006,
    localPort: 6006,
    bindAddress: '127.0.0.1',
    label: 'tensorboard',
    status: 'active',
  },
  {
    id: 'fwd-2',
    accountId: 'acc-bob',
    sessionName: 'gradio-l4',
    remotePort: 7860,
    localPort: 7860,
    bindAddress: '127.0.0.1',
    label: 'gradio-app',
    status: 'active',
  },
];

const INITIAL_DETECTED_PORTS: Record<string, DetectedPort[]> = {
  [sessionKey('acc-alice', 'train-a100')]: [
    { port: 6006, process: 'tensorboard', protocol: 'tcp', source: 'ss -tlnp' },
    { port: 8501, process: 'streamlit', protocol: 'tcp', source: 'ss -tlnp' },
    { port: 5173, process: 'vite', protocol: 'tcp', source: 'ss -tlnp' },
  ],
  [sessionKey('acc-alice', 'eval-t4')]: [
    { port: 8000, process: 'uvicorn', protocol: 'tcp', source: 'ss -tlnp' },
  ],
  [sessionKey('acc-bob', 'gradio-l4')]: [
    { port: 7860, process: 'python3 (gradio)', protocol: 'tcp', source: 'ss -tlnp' },
  ],
};

function addFilesToTree(entries: FileEntry[], targetDir: string, newEntries: FileEntry[]): FileEntry[] {
  if (targetDir === '/content') {
    const existingNames = new Set(newEntries.map((e) => e.name));
    return [...entries.filter((e) => !existingNames.has(e.name)), ...newEntries];
  }
  return entries.map((entry) => {
    if (entry.type !== 'directory') return entry;
    if (entry.path === targetDir) {
      const children = entry.children ?? [];
      const existingNames = new Set(newEntries.map((e) => e.name));
      return {
        ...entry,
        children: [...children.filter((c) => !existingNames.has(c.name)), ...newEntries],
      };
    }
    if (targetDir.startsWith(`${entry.path}/`) && entry.children) {
      return { ...entry, children: addFilesToTree(entry.children, targetDir, newEntries) };
    }
    return entry;
  });
}

function removeFileFromTree(entries: FileEntry[], targetPath: string): FileEntry[] {
  return entries
    .filter((e) => e.path !== targetPath)
    .map((e) => (e.children ? { ...e, children: removeFileFromTree(e.children, targetPath) } : e));
}

function findTreeEntry(entries: FileEntry[], targetPath: string): FileEntry | undefined {
  for (const entry of entries) {
    if (entry.path === targetPath) return entry;
    if (entry.children) {
      const found = findTreeEntry(entry.children, targetPath);
      if (found) return found;
    }
  }
  return undefined;
}

function rewriteEntryPaths(entry: FileEntry, oldPrefix: string, newPrefix: string): FileEntry {
  const rewrite = (value: string) =>
    value === oldPrefix ? newPrefix : value.startsWith(oldPrefix + '/') ? newPrefix + value.slice(oldPrefix.length) : value;
  return {
    ...entry,
    path: rewrite(entry.path),
    children: entry.children?.map((child) => rewriteEntryPaths(child, oldPrefix, newPrefix)),
  };
}

function moveEntryInTree(entries: FileEntry[], sourcePath: string, targetDir: string): FileEntry[] {
  const source = findTreeEntry(entries, sourcePath);
  if (!source) return entries;
  if (source.isDriveRoot || sourcePath === '/content' || sourcePath === '/content/drive') return entries;
  if (source.type === 'directory' && (targetDir === sourcePath || targetDir.startsWith(sourcePath + '/'))) {
    return entries;
  }
  const destPath = `${targetDir.replace(/\/$/, '')}/${source.name}`;
  if (destPath === sourcePath) return entries;
  const moved = rewriteEntryPaths(source, sourcePath, destPath);
  const without = removeFileFromTree(entries, sourcePath);
  return addFilesToTree(without, targetDir, [moved]);
}

function collectLoadedChildren(entries: FileEntry[], out = new Map<string, FileEntry[]>()) {
  for (const entry of entries) {
    if (entry.type === 'directory' && entry.children) {
      out.set(entry.path, entry.children);
      collectLoadedChildren(entry.children, out);
    }
  }
  return out;
}

function normalizeEntries(entries: FileEntry[], loadedChildren: Map<string, FileEntry[]>): FileEntry[] {
  return [...entries]
    .map((entry) => {
      const isDir = entry.type === 'directory';
      return {
        ...entry,
        isDriveRoot: entry.path === '/content/drive',
        children: isDir ? (entry.children ?? loadedChildren.get(entry.path)) : undefined,
      };
    })
    .sort((a, b) => {
      if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
}

function mergeDirChildren(existing: FileEntry[], dirPath: string, incoming: FileEntry[]): FileEntry[] {
  const loadedChildren = collectLoadedChildren(existing);
  const normalized = normalizeEntries(incoming, loadedChildren);
  if (dirPath === '/content') {
    return normalized;
  }
  return existing.map((entry) => {
    if (entry.type !== 'directory') return entry;
    if (entry.path === dirPath) {
      return { ...entry, children: normalized };
    }
    if (dirPath.startsWith(`${entry.path}/`) && entry.children) {
      return { ...entry, children: mergeDirChildren(entry.children, dirPath, incoming) };
    }
    return entry;
  });
}

interface UploadProgress {
  id: string;
  fileName: string;
  targetDir: string;
  percent: number;
}

const DEFAULT_SETTINGS: AppSettings = {
  proxyUrl: '',
  colabBinaryPath: '',
  defaultMountPath: '/content/drive',
  autoForwardPorts: false,
  authBrowserMode: 'chrome',
  terminalShell: 'zsh',
  terminalAutoInstallZsh: true,
  terminalAutoInstallOhMyZsh: true,
  terminalZshSyntaxHighlighting: true,
  terminalZshAutosuggestions: true,
  terminalZshRobbyrussellTheme: true,
  terminalLocale: 'C.UTF-8',
  terminalFont: 'JetBrains Mono',
  terminalFallbackFont: 'PingFang SC',
  terminalFontSize: 12.5,
  showWelcomePage: true,
};

const EMPTY_TELEMETRY: TelemetrySnapshot = {
  cpuPercent: 0,
  memUsedGB: 0,
  memTotalGB: 0,
  gpuAvailable: false,
  gpuName: '',
  gpuUtilPercent: 0,
  gpuMemUsedMB: 0,
  gpuMemTotalMB: 0,
  diskUsedGB: 0,
  diskTotalGB: 0,
  colabTxKBps: 0,
  colabRxKBps: 0,
  colabOnline: false,
  colabLatencyMs: 0,
  proxyActive: false,
  mcp: {
    enabled: true,
    endpoint: '/mcp',
    transport: 'streamable-http',
    discoveryFile: '~/.config/colab-gui/desktop.json',
    discoveryReady: false,
    binaryPath: '/Users/you/Projects/colab-gui/backend/bin/colab-gui-server',
    toolCount: 31,
    requestCount: 0,
    initialized: false,
    clients: [],
  },
};

const DEMO_TELEMETRY: TelemetrySnapshot = {
  cpuPercent: 38,
  memUsedGB: 24.6,
  memTotalGB: 83.5,
  gpuAvailable: true,
  gpuName: 'NVIDIA A100-SXM4-40GB',
  gpuUtilPercent: 72,
  gpuMemUsedMB: 26840,
  gpuMemTotalMB: 40960,
  diskUsedGB: 48.2,
  diskTotalGB: 166.8,
  colabTxKBps: 1180,
  colabRxKBps: 4860,
  colabOnline: true,
  colabLatencyMs: 39,
  proxyActive: true,
  mcp: {
    enabled: true,
    endpoint: 'http://127.0.0.1:18765/mcp',
    transport: 'streamable-http',
    discoveryFile: '~/.config/colab-gui/desktop.json',
    discoveryReady: true,
    binaryPath: '/Users/you/Projects/colab-gui/backend/bin/colab-gui-server',
    toolCount: 31,
    requestCount: 12,
    initialized: true,
    clients: [{ name: 'demo-agent', version: '1.0.0', lastSeen: new Date().toISOString() }],
    lastMethod: 'tools/call',
    lastRequestAt: new Date().toISOString(),
  },
};

export interface TerminalFocusRequest {
  terminalId: string;
  accountId: string;
  sessionName: string;
  seq: number;
}

interface DemoContextValue {
  isLiveMode: boolean;
  isDesktopMode: boolean;
  isSyncing: boolean;
  hasCachedSettings: boolean;
  apiClient: ApiClient | null;
  accounts: Account[];
  browserProfiles: BrowserProfile[];
  activeAccountId: string;
  activeSessionName: string;
  activeAccount: Account | undefined;
  activeSession: SessionInfo | undefined;
  terminals: TerminalInfo[];
  terminalFocus: TerminalFocusRequest | null;
  forwards: ForwardRule[];
  detectedPorts: DetectedPort[];
  fileTree: FileEntry[];
  telemetry: TelemetrySnapshot;
  uploads: UploadProgress[];
  settings: AppSettings;
  settingsLoaded: boolean;
  mountJob: DriveMountJob | null;
  toasts: ToastMessage[];
  templates: AppTemplate[];
  deployments: DeploymentInfo[];
  selectSession: (accountId: string, sessionName: string) => void;
  addAccount: (email: string, importedFrom?: string) => Account;
  reloadLiveState: () => Promise<void>;
  refreshTemplates: () => Promise<void>;
  removeAccount: (accountId: string) => void;
  refreshUsage: (accountId?: string) => void;
  createSession: (
    accountId: string,
    name: string,
    accelerator: Accelerator,
    highMem: boolean,
  ) => Promise<SessionInfo | null>;
  stopSession: (accountId: string, sessionName: string) => void;
  deployTemplate: (
    accountId: string,
    sessionName: string,
    req: DeployTemplateReq,
  ) => Promise<DeploymentInfo | null>;
  cancelDeployment: (deployId: string) => Promise<void>;
  saveDeploymentSnapshot: (deployId: string) => Promise<void>;
  getMockDeployLogs: (deployId: string) => string[];
  adoptSession: (accountId: string, endpoint: string, name?: string) => void;
  restartKernel: (accountId: string, sessionName: string) => void;
  startDriveMount: (accountId: string, sessionName: string, mountPath?: string) => void;
  confirmDriveMount: () => void;
  switchMountBrowserMode: (mode: 'electron' | 'chrome') => void;
  closeDriveMountModal: () => void;
  createTerminal: (accountId: string, sessionName: string) => Promise<TerminalInfo | null>;
  terminateTerminal: (terminalId: string) => void;
  terminateSessionTerminals: (accountId: string, sessionName: string) => void;
  simulateTerminalReconnect: (terminalId: string) => void;
  forwardPort: (remotePort: number, localPort?: number, bindAddress?: '127.0.0.1' | '0.0.0.0', label?: string) => Promise<boolean>;
  unforwardPort: (forwardId: string) => void;
  togglePortBind: (forwardId: string) => void;
  addDetectedPort: (port: number, process: string) => void;
  loadDir: (dirPath: string) => Promise<void>;
  uploadFiles: (targetDir: string, files: Array<{ name: string; size: number }>, rawFiles?: File[]) => void;
  deleteFile: (path: string) => void;
  deleteFiles: (paths: string[]) => Promise<void>;
  mkdir: (parentDir: string, name: string) => Promise<void>;
  moveFiles: (paths: string[], targetDir: string) => Promise<void>;
  refreshFiles: () => void;
  updateSettings: (next: Partial<AppSettings>) => void;
  applyExternalSettings: (next: Partial<AppSettings>) => void;
  pushToast: (toast: Omit<ToastMessage, 'id'>) => void;
  dismissToast: (id: string) => void;
  flushPersistedState: (opts?: {
    excludeSessions?: Array<{ accountId: string; sessionName: string }>;
  }) => void;
}

const DemoContext = createContext<DemoContextValue | null>(null);

export function DemoProvider({ children }: { children: React.ReactNode }) {
  const hasLiveApiParam =
    typeof window !== 'undefined' && Boolean(new URLSearchParams(window.location.search).get('api'));
  const isDesktopInitial =
    typeof window !== 'undefined' && (Boolean(window.colabDesktop) || hasLiveApiParam);
  const initialSnapshotRef = useRef<PersistedWorkbenchState | null | undefined>(undefined);
  if (initialSnapshotRef.current === undefined) {
    initialSnapshotRef.current = isDesktopInitial ? loadLastStateSnapshot() : null;
  }
  const cached = initialSnapshotRef.current;
  const hasCachedSettings = Boolean(isDesktopInitial && cached?.settings);
  const [apiClient, setApiClient] = useState<ApiClient | null>(null);
  const apiClientRef = useRef<ApiClient | null>(null);
  apiClientRef.current = apiClient;
  const [isSyncing, setIsSyncing] = useState(isDesktopInitial);
  const syncSeqRef = useRef(0);
  const hasLiveDataRef = useRef(false);
  const [browserProfiles, setBrowserProfiles] = useState<BrowserProfile[]>(
    isDesktopInitial ? [] : INITIAL_BROWSER_PROFILES,
  );
  const [accounts, setAccounts] = useState<Account[]>(
    isDesktopInitial ? (cached?.accounts ?? []) : INITIAL_ACCOUNTS,
  );
  const [activeAccountId, setActiveAccountId] = useState(
    isDesktopInitial ? (cached?.activeAccountId ?? '') : 'acc-alice',
  );
  const [activeSessionName, setActiveSessionName] = useState(
    isDesktopInitial ? (cached?.activeSessionName ?? '') : 'train-a100',
  );
  const [terminals, setTerminals] = useState<TerminalInfo[]>(
    isDesktopInitial ? [] : INITIAL_TERMINALS,
  );
  const terminalsRef = useRef<TerminalInfo[]>(terminals);
  terminalsRef.current = terminals;
  const [terminalFocus, setTerminalFocus] = useState<TerminalFocusRequest | null>(null);
  const [forwards, setForwards] = useState<ForwardRule[]>(
    isDesktopInitial ? (cached?.forwards ?? []) : INITIAL_FORWARDS,
  );
  const [detectedBySession, setDetectedBySession] = useState<Record<string, DetectedPort[]>>(
    isDesktopInitial ? (cached?.detectedBySession ?? {}) : INITIAL_DETECTED_PORTS,
  );
  const [filesBySession, setFilesBySession] = useState<Record<string, FileEntry[]>>(() =>
    isDesktopInitial
      ? (cached?.filesBySession ?? {})
      : {
          [sessionKey('acc-alice', 'train-a100')]: makeBaseFiles(true),
          [sessionKey('acc-alice', 'eval-t4')]: makeBaseFiles(false),
          [sessionKey('acc-bob', 'gradio-l4')]: makeBaseFiles(true),
        },
  );
  const [uploads, setUploads] = useState<UploadProgress[]>([]);
  const [mountJob, setMountJob] = useState<DriveMountJob | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [templates, setTemplates] = useState<AppTemplate[]>(
    isDesktopInitial ? (cached?.templates ?? []) : [DEFAULT_COMFYUI_TEMPLATE],
  );
  const [deployments, setDeployments] = useState<DeploymentInfo[]>(
    isDesktopInitial ? (cached?.deployments ?? []) : [],
  );
  const templatesRef = useRef<AppTemplate[]>(templates);
  templatesRef.current = templates;
  const deploymentsRef = useRef<DeploymentInfo[]>(deployments);
  deploymentsRef.current = deployments;
  const accountsRef = useRef<Account[]>(accounts);
  accountsRef.current = accounts;
  const forwardsRef = useRef<ForwardRule[]>(forwards);
  forwardsRef.current = forwards;
  const activeAccountIdRef = useRef(activeAccountId);
  activeAccountIdRef.current = activeAccountId;
  const activeSessionNameRef = useRef(activeSessionName);
  activeSessionNameRef.current = activeSessionName;
  const mockDeployLogsRef = useRef<Map<string, string[]>>(new Map());
  const mockDeployTimersRef = useRef<Map<string, number[]>>(new Map());
  const mockDeployOwnedForwardsRef = useRef<Map<string, string[]>>(new Map());
  const mockDeploySecretsRef = useRef<Map<string, string[]>>(new Map());
  const [settings, setSettings] = useState<AppSettings>(() =>
    isDesktopInitial && cached?.settings
      ? { ...DEFAULT_SETTINGS, ...cached.settings }
      : DEFAULT_SETTINGS,
  );
  const [settingsLoaded, setSettingsLoaded] = useState(!isDesktopInitial);

  const [telemetry, setTelemetry] = useState<TelemetrySnapshot>(() =>
    isDesktopInitial
      ? cached?.telemetry
        ? { ...EMPTY_TELEMETRY, ...cached.telemetry }
        : EMPTY_TELEMETRY
      : DEMO_TELEMETRY,
  );

  const latestPersistStateRef = useRef<Omit<PersistedWorkbenchState, 'version' | 'savedAt'>>({
    accounts,
    activeAccountId,
    activeSessionName,
    settings,
    forwards,
    detectedBySession,
    filesBySession,
    telemetry,
    templates,
    deployments,
  });
  latestPersistStateRef.current = {
    accounts,
    activeAccountId,
    activeSessionName,
    settings,
    forwards,
    detectedBySession,
    filesBySession,
    telemetry,
    templates,
    deployments,
  };

  const flushPersistedState = useCallback(
    (opts?: { excludeSessions?: Array<{ accountId: string; sessionName: string }> }) => {
      if (!isDesktopInitial || !hasLiveDataRef.current) return;
      const current = latestPersistStateRef.current;
      let nextAccounts = current.accounts;
      let nextActiveSessionName = current.activeSessionName;
      if (opts?.excludeSessions?.length) {
        const excluded = new Set(
          opts.excludeSessions.map((s) => sessionKey(s.accountId, s.sessionName)),
        );
        nextAccounts = current.accounts.map((account) => ({
          ...account,
          sessions: account.sessions.filter(
            (session) => !excluded.has(sessionKey(account.id, session.name)),
          ),
        }));
        if (
          current.activeAccountId &&
          current.activeSessionName &&
          excluded.has(sessionKey(current.activeAccountId, current.activeSessionName))
        ) {
          nextActiveSessionName = '';
        }
      }
      saveLastStateSnapshot({
        ...current,
        accounts: nextAccounts,
        activeSessionName: nextActiveSessionName,
      });
    },
    [isDesktopInitial],
  );

  useEffect(() => {
    if (!isDesktopInitial || !hasLiveDataRef.current) return;
    const timer = window.setTimeout(() => {
      flushPersistedState();
    }, 300);
    return () => window.clearTimeout(timer);
  }, [
    isDesktopInitial,
    flushPersistedState,
    accounts,
    activeAccountId,
    activeSessionName,
    settings,
    forwards,
    detectedBySession,
    filesBySession,
    telemetry,
    templates,
    deployments,
  ]);

  useEffect(() => {
    if (!isDesktopInitial) return;
    const onUnload = () => {
      flushPersistedState();
    };
    window.addEventListener('beforeunload', onUnload);
    window.addEventListener('pagehide', onUnload);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      window.removeEventListener('pagehide', onUnload);
    };
  }, [isDesktopInitial, flushPersistedState]);

  const idCounter = useRef(100);
  const nextId = (prefix: string) => `${prefix}-${idCounter.current++}`;
  const openedAuthJobsRef = useRef<Set<string>>(new Set());

  const clearMockDeployTimers = useCallback((deployId: string) => {
    const timers = mockDeployTimersRef.current.get(deployId);
    if (timers) {
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
      mockDeployTimersRef.current.delete(deployId);
    }
  }, []);

  useEffect(() => {
    return () => {
      for (const timers of mockDeployTimersRef.current.values()) {
        for (const timer of timers) {
          window.clearTimeout(timer);
        }
      }
      mockDeployTimersRef.current.clear();
    };
  }, []);

  const upsertDeployment = useCallback((dep: DeploymentInfo) => {
    setDeployments((prev) => {
      const idx = prev.findIndex((item) => item.deployId === dep.deployId);
      if (idx === -1) return [dep, ...prev];
      const next = [...prev];
      next[idx] = dep;
      return next;
    });
  }, []);

  const appendMockDeployLog = useCallback((deployId: string, line: string) => {
    const secrets = mockDeploySecretsRef.current.get(deployId) ?? [];
    const safeLine = redactSecrets(line, secrets);
    const existing = mockDeployLogsRef.current.get(deployId) ?? [];
    existing.push(safeLine);
    mockDeployLogsRef.current.set(deployId, existing);
  }, []);

  const getMockDeployLogs = useCallback((deployId: string): string[] => {
    const existing = mockDeployLogsRef.current.get(deployId);
    return existing ? [...existing] : [];
  }, []);

  const pushToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const activeAccount = useMemo(
    () => accounts.find((a) => a.id === activeAccountId) ?? accounts[0],
    [accounts, activeAccountId],
  );

  const activeSession = useMemo(
    () => activeAccount?.sessions.find((s) => s.name === activeSessionName) ?? activeAccount?.sessions[0],
    [activeAccount, activeSessionName],
  );

  const currentKey = activeAccount && activeSession ? sessionKey(activeAccount.id, activeSession.name) : '';

  const isLiveMode = apiClient !== null;

  const reloadLiveStateWith = useCallback(async (client: ApiClient) => {
    const seq = ++syncSeqRef.current;
    setIsSyncing(true);

    // Scan browser profiles in the background so disk I/O never delays startup rendering.
    void client
      .listBrowserProfiles()
      .then((profiles) => {
        if (syncSeqRef.current === seq) {
          setBrowserProfiles(profiles);
        }
      })
      .catch(() => {});

    // Phase 1: fast local backend endpoints.
    const [rawAccts, cfg, liveTerms, liveTemplates, liveDeployments] = await Promise.all([
      client.listAccounts(),
      client.getSettings().catch(() => null),
      client.listTerminals().catch(() => [] as TerminalInfo[]),
      client.listTemplates().catch(() => [] as AppTemplate[]),
      client.listDeployments().catch(() => [] as DeploymentInfo[]),
    ]);
    if (syncSeqRef.current !== seq) return;

    const palette = ['#f59e0b', '#2dd4bf', '#38bdf8', '#a78bfa', '#fb7185'];
    const rawIdSet = new Set(rawAccts.map((a) => a.id));
    setAccounts((prev) => {
      const prevById = new Map(prev.map((a) => [a.id, a]));
      return rawAccts.map((a, idx) => {
        const existing = prevById.get(a.id);
        const initials = (a.displayName || a.email)
          .split(/[\s._@-]+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((w) => w[0])
          .join('')
          .toUpperCase();
        return {
          ...a,
          initials: initials || 'GC',
          avatarColor: palette[idx % palette.length],
          usage: existing?.usage ?? {
            paidComputeUnitsBalance: 0,
            consumptionRateHourly: 0,
            assignmentsCount: 0,
            fetchedAt: new Date().toISOString(),
          },
          sessions: existing?.sessions ?? [],
        };
      });
    });

    if (cfg) setSettings(cfg);
    setSettingsLoaded(true);
    setTemplates(liveTemplates);
    setDeployments(liveDeployments);
    setTerminals((prev) => {
      const seqById = new Map(prev.map((t) => [t.id, t.reconnectSeq]));
      return liveTerms.map((t) => {
        const existingSeq = seqById.get(t.id);
        return existingSeq !== undefined ? { ...t, reconnectSeq: existingSeq } : t;
      });
    });

    if (rawAccts.length === 0) {
      activeAccountIdRef.current = '';
      activeSessionNameRef.current = '';
      setActiveAccountId('');
      setActiveSessionName('');
    } else if (!activeAccountIdRef.current || !rawIdSet.has(activeAccountIdRef.current)) {
      const nextAcctId = rawAccts[0].id;
      const prevAcct = accountsRef.current.find((a) => a.id === nextAcctId);
      const localSessions = (prevAcct?.sessions ?? []).filter((s) => !s.remoteOnly);
      const nextSessName = localSessions.some((s) => s.name === activeSessionNameRef.current)
        ? activeSessionNameRef.current
        : (localSessions[0]?.name ?? '');
      activeAccountIdRef.current = nextAcctId;
      activeSessionNameRef.current = nextSessName;
      setActiveAccountId(nextAcctId);
      setActiveSessionName(nextSessName);
    }

    hasLiveDataRef.current = true;

    // Phase 2: per-account independent network/SSH refreshes.
    const phase2Promises: Promise<unknown>[] = [];
    for (const a of rawAccts) {
      phase2Promises.push(
        client
          .listSessions(a.id)
          .then((sessions) => {
            if (syncSeqRef.current !== seq) return;
            setAccounts((prev) =>
              prev.map((acct) => (acct.id === a.id ? { ...acct, sessions } : acct)),
            );
            if (!activeAccountIdRef.current || activeAccountIdRef.current === a.id) {
              if (!activeAccountIdRef.current) {
                activeAccountIdRef.current = a.id;
                setActiveAccountId(a.id);
              }
              const localSessions = sessions.filter((s) => !s.remoteOnly);
              if (!localSessions.some((s) => s.name === activeSessionNameRef.current)) {
                const nextSess = localSessions[0]?.name ?? '';
                activeSessionNameRef.current = nextSess;
                setActiveSessionName(nextSess);
              }
            }
          })
          .catch(() => {
            // Preserve existing/cached sessions on transient failures
          }),
      );
      phase2Promises.push(
        client
          .getUsage(a.id, false)
          .then((usage) => {
            if (syncSeqRef.current !== seq) return;
            setAccounts((prev) =>
              prev.map((acct) => (acct.id === a.id ? { ...acct, usage } : acct)),
            );
          })
          .catch(() => {
            // Preserve existing/cached usage on transient failures
          }),
      );
    }

    await Promise.allSettled(phase2Promises);
    if (syncSeqRef.current === seq) {
      if (activeAccountIdRef.current && !activeSessionNameRef.current) {
        const acct = accountsRef.current.find((a) => a.id === activeAccountIdRef.current);
        const firstLocal = acct?.sessions.find((s) => !s.remoteOnly);
        if (firstLocal) {
          activeSessionNameRef.current = firstLocal.name;
          setActiveSessionName(firstLocal.name);
        }
      }
      setIsSyncing(false);
    }
  }, []);

  const reloadLiveState = useCallback(async () => {
    if (!apiClient) return;
    await reloadLiveStateWith(apiClient);
  }, [apiClient, reloadLiveStateWith]);

  const refreshTemplates = useCallback(async () => {
    const client = apiClientRef.current;
    if (!client) return;
    try {
      const next = await client.listTemplates();
      setTemplates(next);
    } catch (err) {
      pushToast({ title: '刷新应用模板失败', detail: String(err), tone: 'error' });
    }
  }, [pushToast]);

  // Attach to live Go backend automatically when running inside Electron (or with ?api=...)
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const cfg = await getPlatformBridge().getBackendConfig();
        if (cancelled) return;
        if (!cfg) {
          setIsSyncing(false);
          setSettingsLoaded(true);
          return;
        }
        const client = new ApiClient(cfg);
        await client.health();
        if (cancelled) return;
        setApiClient(client);
        await reloadLiveStateWith(client);
      } catch {
        if (!cancelled) {
          setIsSyncing(false);
          setSettingsLoaded(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadLiveStateWith]);

  // SSE event stream in live mode
  useEffect(() => {
    if (!apiClient) return;
    return apiClient.subscribeEvents((type, data) => {
      const payload = (data ?? {}) as Record<string, string>;
      if (type === 'drive_mount_log' && payload.line) {
        setMountJob((prev) =>
          prev && prev.jobId === payload.mountJobId
            ? { ...prev, logs: [...prev.logs, payload.line] }
            : prev,
        );
      } else if (type === 'drive_auth_required') {
        const job: DriveMountJob = {
          jobId: payload.mountJobId,
          accountId: payload.accountId,
          sessionName: payload.sessionName,
          email: payload.email,
          mountPath: payload.mountPath || '/content/drive',
          authUrl: payload.authUrl,
          stage: 'auth_required',
          browserMode: 'chrome',
          browser: payload.browser || undefined,
          browserProfileDirectory: payload.browserProfileDirectory || undefined,
          logs: [`已拦截授权链接，正在用系统默认浏览器打开…`],
        };
        const authKey = payload.mountJobId || payload.authUrl;
        const alreadyOpened = authKey ? openedAuthJobsRef.current.has(authKey) : false;
        if (authKey) openedAuthJobsRef.current.add(authKey);
        setMountJob((prev) => ({
          ...job,
          logs: [...(prev?.logs ?? []), ...job.logs],
        }));
        if (!alreadyOpened && payload.authUrl) {
          void getPlatformBridge().openExternalUrl(payload.authUrl);
        }
      } else if (type === 'drive_mounted') {
        setMountJob((prev) =>
          prev && prev.jobId === payload.mountJobId
            ? { ...prev, stage: 'mounted', logs: [...prev.logs, `Mounted at ${payload.mountPath}`] }
            : prev,
        );
        if (payload.accountId && payload.sessionName) {
          const mountedAccountId = payload.accountId;
          const mountedSession = payload.sessionName;
          const mountedPath = payload.mountPath || '/content/drive';
          setAccounts((prev) =>
            prev.map((a) =>
              a.id !== mountedAccountId
                ? a
                : {
                    ...a,
                    sessions: a.sessions.map((s) =>
                      s.name === mountedSession ? { ...s, driveMounted: true, mountPath: mountedPath } : s,
                    ),
                  },
            ),
          );
        }
        void reloadLiveStateWith(apiClient);
        if (payload.accountId && payload.sessionName) {
          const mountedKey = sessionKey(payload.accountId, payload.sessionName);
          void apiClient
            .listFiles(payload.accountId, payload.sessionName, '/content')
            .then((entries) => {
              setFilesBySession((prev) => ({
                ...prev,
                [mountedKey]: mergeDirChildren(prev[mountedKey] ?? [], '/content', entries),
              }));
            })
            .catch(() => {});
        }
        pushToast({ title: `Google Drive 已挂载至 ${payload.mountPath}`, tone: 'success' });
      } else if (type === 'drive_mount_failed') {
        setMountJob((prev) =>
          prev && prev.jobId === payload.mountJobId
            ? { ...prev, logs: [...prev.logs, `[error] ${payload.error}`] }
            : prev,
        );
        pushToast({ title: 'Drive 挂载失败', detail: payload.error, tone: 'error' });
      } else if (type === 'terminal_created') {
        const term = data as unknown as TerminalInfo;
        if (term?.id && term.accountId && term.sessionName) {
          setTerminals((prev) => [...prev.filter((t) => t.id !== term.id), term]);
          setTerminalFocus((prev) => ({
            terminalId: term.id,
            accountId: term.accountId,
            sessionName: term.sessionName,
            seq: (prev?.seq ?? 0) + 1,
          }));
        }
      } else if (type === 'ports_updated' && Array.isArray((data as { detected?: DetectedPort[] }).detected)) {
        const key = sessionKey(payload.accountId, payload.sessionName);
        setDetectedBySession((prev) => ({
          ...prev,
          [key]: (data as { detected: DetectedPort[] }).detected,
        }));
      } else if (type === 'deployment_updated' && (data as DeploymentInfo | null)?.deployId) {
        upsertDeployment(data as DeploymentInfo);
      }
    });
  }, [apiClient, pushToast, reloadLiveStateWith, settings.authBrowserMode, upsertDeployment]);

  // Live WebSocket telemetry + 60s usage poll (Mock ticker only in standalone Demo mode)
  useEffect(() => {
    if (apiClient) {
      const probeActive = Boolean(activeAccount && activeSession && !activeSession.remoteOnly);
      const wsUrl = apiClient.buildWsUrl(
        '/api/ws/telemetry',
        probeActive
          ? { accountId: activeAccount!.id, session: activeSession!.name }
          : { accountId: '', session: '' },
      );
      const ws = new WebSocket(wsUrl);
      ws.onmessage = (evt) => {
        try {
          const snap = JSON.parse(evt.data as string) as TelemetrySnapshot & { detectedPorts?: DetectedPort[] };
          setTelemetry(snap);
          if (activeAccountId && activeSessionName && Array.isArray(snap.detectedPorts)) {
            setDetectedBySession((prev) => ({
              ...prev,
              [sessionKey(activeAccountId, activeSessionName)]: snap.detectedPorts!,
            }));
          }
        } catch {
          // Ignore malformed frames
        }
      };
      const usageTimer = window.setInterval(() => {
        void reloadLiveStateWith(apiClient);
      }, 60_000);
      return () => {
        ws.close();
        window.clearInterval(usageTimer);
      };
    }

    const computeBase = (acc?: SessionInfo): TelemetrySnapshot => {
      const accel = acc?.accelerator ?? 'CPU';
      const jitter = (range: number) => (Math.random() - 0.5) * range;
      const isCpu = accel === 'CPU';
      const isTpu = accel === 'V5E1' || accel === 'V6E1';
      const gpuSpec: Record<string, [string, number, number]> = {
        A100: ['NVIDIA A100-SXM4-40GB', 26840, 40960],
        H100: ['NVIDIA H100-80GB-HBM3', 51200, 81559],
        L4: ['NVIDIA L4', 14200, 23034],
        G4: ['NVIDIA G4 Tensor', 18500, 32768],
        T4: ['Tesla T4', 6820, 15360],
      };
      const [name, usedBase, total] = gpuSpec[accel] ?? ['', 0, 0];
      return {
        cpuPercent: Math.round(Math.min(96, Math.max(8, (isCpu ? 48 : 38) + jitter(14)))),
        memUsedGB: Number(Math.max(4, (acc?.highMem ? 24.8 : 7.4) + jitter(1.6)).toFixed(1)),
        memTotalGB: acc?.highMem ? 83.5 : 12.7,
        gpuAvailable: !isCpu && !isTpu && Boolean(name),
        gpuName: isTpu ? `TPU ${accel}` : name,
        gpuUtilPercent: !isCpu && !isTpu ? Math.round(Math.min(99, Math.max(12, 72 + jitter(18)))) : 0,
        gpuMemUsedMB: !isCpu && !isTpu ? Math.round(Math.min(total - 512, Math.max(512, usedBase + jitter(1800)))) : 0,
        gpuMemTotalMB: total,
        diskUsedGB: Number((48.2 + jitter(0.3)).toFixed(1)),
        diskTotalGB: isCpu ? 107.7 : 166.8,
        colabTxKBps: Math.round(Math.max(80, 1220 + jitter(680))),
        colabRxKBps: Math.round(Math.max(140, 4800 + jitter(1400))),
        colabOnline: true,
        colabLatencyMs: Math.round(Math.max(18, 41 + jitter(18))),
        proxyActive: Boolean(settings.proxyUrl.trim()),
        mcp: {
          enabled: true,
          endpoint: 'http://127.0.0.1:18765/mcp',
          transport: 'streamable-http',
          discoveryFile: '~/.config/colab-gui/desktop.json',
          discoveryReady: true,
          binaryPath: '/Users/you/Projects/colab-gui/backend/bin/colab-gui-server',
          toolCount: 31,
          requestCount: 12,
          initialized: true,
          clients: [{ name: 'demo-agent', version: '1.0.0', lastSeen: new Date().toISOString() }],
          lastMethod: 'tools/call',
          lastRequestAt: new Date().toISOString(),
        },
      };
    };

    setTelemetry(computeBase(activeSession));
    const timer = window.setInterval(() => {
      setTelemetry(computeBase(activeSession));
    }, 2400);
    return () => window.clearInterval(timer);
  }, [apiClient, activeAccountId, activeSessionName, activeSession, reloadLiveStateWith, settings.proxyUrl]);

  const selectSession = useCallback((accountId: string, sessionName: string) => {
    setActiveAccountId(accountId);
    setActiveSessionName(sessionName);
  }, []);

  const addAccount = useCallback(
    (email: string, importedFrom?: string) => {
      const cleanEmail = email.trim() || `user${idCounter.current}@gmail.com`;
      const localPart = cleanEmail.split('@')[0] ?? 'User';
      const displayName = localPart
        .split(/[._-]/)
        .filter(Boolean)
        .map((p) => p[0].toUpperCase() + p.slice(1))
        .join(' ');
      const initials = displayName
        .split(' ')
        .slice(0, 2)
        .map((w) => w[0])
        .join('')
        .toUpperCase();
      const palette = ['#38bdf8', '#a78bfa', '#f59e0b', '#2dd4bf', '#fb7185'];
      const acct: Account = {
        id: nextId('acc'),
        email: cleanEmail,
        displayName: displayName || cleanEmail,
        initials: initials || 'GC',
        avatarColor: palette[idCounter.current % palette.length],
        usage: {
          paidComputeUnitsBalance: 100.0,
          consumptionRateHourly: 0,
          assignmentsCount: 0,
          fetchedAt: new Date().toISOString(),
        },
        sessions: [],
      };
      setAccounts((prev) => [...prev, acct]);
      pushToast({
        title: `已接入账号 ${cleanEmail}`,
        detail: importedFrom ? `已从 ${importedFrom} 导入 Google 域 Cookie 并完成隔离授权` : '已完成独立凭证隔离配置',
        tone: 'success',
      });
      return acct;
    },
    [pushToast],
  );

  const removeAccount = useCallback(
    (accountId: string) => {
      if (apiClient) {
        void apiClient
          .deleteAccount(accountId)
          .then(() => reloadLiveStateWith(apiClient))
          .then(() =>
            pushToast({ title: '已移除账号', detail: '对应的本地 adc.json 与 sessions.json 已清理', tone: 'info' }),
          )
          .catch((err) => pushToast({ title: '移除账号失败', detail: String(err), tone: 'error' }));
        return;
      }
      setAccounts((prev) => prev.filter((a) => a.id !== accountId));
      setTerminals((prev) => prev.filter((t) => t.accountId !== accountId));
      setForwards((prev) => prev.filter((f) => f.accountId !== accountId));
      pushToast({ title: '已移除账号', detail: '对应的本地 adc.json 与 sessions.json 已清理', tone: 'info' });
    },
    [apiClient, pushToast, reloadLiveStateWith],
  );

  const refreshUsage = useCallback(
    (accountId?: string) => {
      if (apiClient) {
        const ids = accountId ? [accountId] : accounts.map((a) => a.id);
        void Promise.all(ids.map((id) => apiClient.getUsage(id, true).catch(() => null)))
          .then(() => reloadLiveStateWith(apiClient))
          .then(() => pushToast({ title: 'Compute Units 额度已刷新', tone: 'info' }));
        return;
      }
      setAccounts((prev) =>
        prev.map((acct) => {
          if (accountId && acct.id !== accountId) return acct;
          const activeRate = acct.sessions.reduce((sum, s) => sum + ACCELERATOR_BURN_RATE[s.accelerator], 0);
          return {
            ...acct,
            usage: {
              ...acct.usage,
              paidComputeUnitsBalance: Math.max(0, Number((acct.usage.paidComputeUnitsBalance - activeRate / 3600 * 60).toFixed(2))),
              consumptionRateHourly: Number(activeRate.toFixed(2)),
              assignmentsCount: acct.sessions.length,
              fetchedAt: new Date().toISOString(),
            },
          };
        }),
      );
      pushToast({ title: 'Compute Units 额度已刷新', tone: 'info' });
    },
    [accounts, apiClient, pushToast, reloadLiveStateWith],
  );

  const createSession = useCallback(
    async (
      accountId: string,
      name: string,
      accelerator: Accelerator,
      highMem: boolean,
    ): Promise<SessionInfo | null> => {
      const cleanName = name.trim() || `${accelerator.toLowerCase()}-${Math.floor(Math.random() * 90 + 10)}`;
      const client = apiClientRef.current;
      if (client) {
        pushToast({ title: `正在申请会话 ${cleanName}…`, detail: `${accelerator}${highMem ? ' · High-RAM' : ''}`, tone: 'info' });
        try {
          const s = await client.createSession(accountId, cleanName, accelerator, highMem);
          await reloadLiveStateWith(client);
          setActiveAccountId(accountId);
          setActiveSessionName(s.name);
          pushToast({ title: `会话 ${s.name} 已就绪`, tone: 'success' });
          return s;
        } catch (err) {
          if (isSessionLimitError(err)) throw err;
          pushToast({ title: `申请会话失败：${cleanName}`, detail: String(err), tone: 'error' });
          return null;
        }
      }
      if (isDesktopInitial) {
        pushToast({
          title: '本地 Go 后端尚未就绪',
          detail: '请稍候 1 秒后重试申请会话',
          tone: 'warning',
        });
        return null;
      }
      const newSession: SessionInfo = {
        name: cleanName,
        accountId,
        accelerator,
        highMem,
        status: 'running',
        driveMounted: false,
        mountPath: settings.defaultMountPath || '/content/drive',
        uptimeMinutes: 0,
        webUrl: 'https://colab.research.google.com/notebooks/empty.ipynb',
      };
      setAccounts((prev) =>
        prev.map((a) => {
          if (a.id !== accountId) return a;
          const sessions = [...a.sessions, newSession];
          const rate = sessions.reduce((sum, s) => sum + ACCELERATOR_BURN_RATE[s.accelerator], 0);
          return {
            ...a,
            sessions,
            usage: { ...a.usage, consumptionRateHourly: Number(rate.toFixed(2)), assignmentsCount: sessions.length },
          };
        }),
      );
      setFilesBySession((prev) => ({
        ...prev,
        [sessionKey(accountId, cleanName)]: makeBaseFiles(false),
      }));
      setDetectedBySession((prev) => ({
        ...prev,
        [sessionKey(accountId, cleanName)]: [],
      }));
      setActiveAccountId(accountId);
      setActiveSessionName(cleanName);
      pushToast({
        title: `会话 ${cleanName} 已就绪`,
        detail: `${accelerator}${highMem ? ' · High-RAM' : ''} · Compute Units 消耗速率已更新`,
        tone: 'success',
      });
      return newSession;
    },
    [isDesktopInitial, pushToast, reloadLiveStateWith, settings.defaultMountPath],
  );

  const cancelMockDeployment = useCallback(
    (deployId: string) => {
      clearMockDeployTimers(deployId);
      const current = deploymentsRef.current.find((d) => d.deployId === deployId);
      if (!current || isTerminalDeploymentStatus(current.status)) return;
      const nextStatus: DeploymentInfo['status'] =
        current.status === 'running' ? 'stopped' : 'canceled';
      const ownedIds = mockDeployOwnedForwardsRef.current.get(deployId) ?? [];
      if (ownedIds.length > 0) {
        const ownedSet = new Set(ownedIds);
        setForwards((prev) => prev.filter((f) => !ownedSet.has(f.id)));
        mockDeployOwnedForwardsRef.current.delete(deployId);
      }
      appendMockDeployLog(
        deployId,
        nextStatus === 'stopped'
          ? '\x1b[33m[stop]\x1b[0m 服务已停止，已清理本部署新建的端口转发'
          : '\x1b[33m[cancel]\x1b[0m 部署已取消',
      );
      mockDeploySecretsRef.current.delete(deployId);
      setDeployments((prev) =>
        prev.map((d) =>
          d.deployId === deployId
            ? {
                ...d,
                phase: nextStatus,
                status: nextStatus,
                forwardedPorts: ownedIds.length > 0 ? d.forwardedPorts.filter((p) => !p.owned) : d.forwardedPorts,
                updatedAt: new Date().toISOString(),
              }
            : d,
        ),
      );
    },
    [appendMockDeployLog, clearMockDeployTimers],
  );

  const deployTemplate = useCallback(
    async (
      accountId: string,
      sessionName: string,
      req: DeployTemplateReq,
    ): Promise<DeploymentInfo | null> => {
      const client = apiClientRef.current;
      if (client) {
        try {
          const dep = await client.deployTemplate(accountId, sessionName, req);
          upsertDeployment(dep);
          pushToast({
            title: `已启动模板部署：${dep.templateName}`,
            detail: `${sessionName} · ${dep.deployId}`,
            tone: 'info',
          });
          return dep;
        } catch (err) {
          pushToast({ title: `启动模板部署失败`, detail: String(err), tone: 'error' });
          return null;
        }
      }
      if (isDesktopInitial) return null;

      const tpl = templatesRef.current.find((t) => t.id === req.templateId);
      if (!tpl) {
        pushToast({ title: `未找到模板：${req.templateId}`, tone: 'error' });
        return null;
      }

      const existingActive = deploymentsRef.current.find(
        (d) =>
          d.accountId === accountId &&
          d.sessionName === sessionName &&
          !isTerminalDeploymentStatus(d.status),
      );
      if (existingActive) {
        if (req.replaceExisting) {
          cancelMockDeployment(existingActive.deployId);
        } else {
          pushToast({
            title: `会话 ${sessionName} 已有活跃部署`,
            detail: '请先停止当前部署或使用重新部署（replaceExisting）',
            tone: 'warning',
          });
          return null;
        }
      }

      const secretKeys = new Set(
        (tpl.params ?? []).filter((p) => p.type === 'secret').map((p) => p.key),
      );
      const secretValues: string[] = [];
      let publicParams: Record<string, unknown> | undefined;
      if (req.params) {
        const pub: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(req.params)) {
          if (secretKeys.has(k)) {
            if (typeof v === 'string' && v.length >= 4) {
              secretValues.push(v);
            }
          } else {
            pub[k] = v;
          }
        }
        if (Object.keys(pub).length > 0) publicParams = pub;
      }

      const acct = accountsRef.current.find((a) => a.id === accountId);
      const sess = acct?.sessions.find((s) => s.name === sessionName);
      const deployId = nextId('deploy');
      const runMode = tpl.lifecycle.runMode ?? 'service';
      const now = new Date().toISOString();

      mockDeploySecretsRef.current.set(deployId, secretValues);
      mockDeployLogsRef.current.set(deployId, []);
      appendMockDeployLog(
        deployId,
        `\x1b[36m[deploy]\x1b[0m 开始部署模板 \x1b[1m${tpl.name}\x1b[0m (${tpl.id}) 到 ${sessionName}`,
      );

      const initialDep: DeploymentInfo = {
        deployId,
        accountId,
        sessionName,
        templateId: tpl.id,
        templateName: tpl.name,
        runMode,
        phase: 'pending',
        status: 'pending',
        snapshotEnabled: Boolean(tpl.snapshot?.enabled),
        forwardedPorts: [],
        params: publicParams,
        updatedAt: now,
      };
      upsertDeployment(initialDep);

      const mountPath = tpl.runtime?.mountPath || settings.defaultMountPath || '/content/drive';
      const driveRoot = `${mountPath.replace(/\/+$/, '')}/MyDrive`;
      const archiveDir = (tpl.snapshot?.archiveDir || `${driveRoot}/colab-apps/${tpl.id}/snapshots`)
        .replace(/\{\{driveRoot\}\}/g, driveRoot)
        .replace(/\{\{mountPath\}\}/g, mountPath);
      const archivePrefix = tpl.snapshot?.archivePrefix || 'env';
      const fingerprint = 'py311-cu124';
      const snapshotPath = `${archiveDir}/${archivePrefix}-${fingerprint}.tar.zst`;

      type Stage = {
        phase: string;
        status: DeploymentInfo['status'];
        log: string;
        snapshotUsed?: boolean;
        snapshotFingerprint?: string;
        snapshotPath?: string;
        forwardPorts?: boolean;
      };

      const stages: Stage[] = [];
      if (tpl.runtime?.requireDrive && !sess?.driveMounted) {
        stages.push({
          phase: 'awaiting_drive',
          status: 'awaiting_drive',
          log: `\x1b[33m[drive]\x1b[0m 等待 Google Drive 挂载至 ${mountPath}（Demo 模式自动通过）…`,
        });
      }
      if (tpl.snapshot?.enabled && !req.skipSnapshot) {
        stages.push({
          phase: 'restoring_snapshot',
          status: 'restoring_snapshot',
          snapshotUsed: true,
          snapshotFingerprint: fingerprint,
          snapshotPath,
          log: `\x1b[36m[snapshot]\x1b[0m 命中快照 ${snapshotPath}，正在流式解压恢复…`,
        });
      } else {
        stages.push({
          phase: 'installing',
          status: 'installing',
          log: '\x1b[36m[install]\x1b[0m 未命中快照或已跳过快照，正在执行安装脚本…',
        });
      }
      stages.push({
        phase: 'linking',
        status: 'linking',
        log: '\x1b[36m[drive]\x1b[0m 创建 Drive 软链接与渲染配置文件…',
      });
      stages.push({
        phase: 'starting',
        status: 'starting',
        log: `\x1b[34m[start]\x1b[0m 正在启动 ${tpl.name} (${runMode})…`,
      });
      if (runMode === 'service') {
        if (tpl.healthcheck?.type && tpl.healthcheck.type !== 'none') {
          stages.push({
            phase: 'waiting_ready',
            status: 'waiting_ready',
            log: `\x1b[36m[health]\x1b[0m 正在等待健康检查就绪…`,
          });
        }
        if (tpl.ports && tpl.ports.length > 0) {
          stages.push({
            phase: 'forwarding_ports',
            status: 'forwarding_ports',
            forwardPorts: true,
            log: '\x1b[36m[ports]\x1b[0m 正在建立本地端口转发…',
          });
        }
        stages.push({
          phase: 'running',
          status: 'running',
          log: `\x1b[32m[ready]\x1b[0m ${tpl.name} 已就绪并运行中`,
        });
      } else {
        stages.push({
          phase: 'completed',
          status: 'completed',
          log: '\x1b[32m[done]\x1b[0m 任务执行完成 (exit code 0)',
        });
      }

      const timerIds: number[] = [];
      stages.forEach((stage, idx) => {
        const timerId = window.setTimeout(() => {
          const current = deploymentsRef.current.find((d) => d.deployId === deployId);
          if (!current || isTerminalDeploymentStatus(current.status)) return;

          let nextForwarded: ForwardedPortInfo[] = current.forwardedPorts;
          if (stage.forwardPorts && tpl.ports && tpl.ports.length > 0) {
            const existingRules = forwardsRef.current;
            const usedPorts = new Set(existingRules.map((r) => r.localPort));
            const newRules: ForwardRule[] = [];
            const ownedIds: string[] = [];
            const forwardedList: ForwardedPortInfo[] = [];

            for (const spec of tpl.ports) {
              const reuse = existingRules.find(
                (r) =>
                  r.accountId === accountId &&
                  r.sessionName === sessionName &&
                  r.remotePort === spec.remotePort,
              );
              const protocol = spec.protocol ?? 'http';
              if (reuse) {
                forwardedList.push({
                  id: reuse.id,
                  remotePort: reuse.remotePort,
                  localPort: reuse.localPort,
                  bindAddress: reuse.bindAddress,
                  label: spec.label || reuse.label,
                  protocol,
                  localUrl: `${protocol === 'http' ? 'http' : 'tcp'}://${reuse.bindAddress}:${reuse.localPort}`,
                  owned: false,
                });
              } else {
                const desired = spec.localPort > 0 ? spec.localPort : spec.remotePort;
                let chosen = desired;
                while (usedPorts.has(chosen)) chosen += 1;
                usedPorts.add(chosen);
                const bindAddress = spec.bindAddress ?? '127.0.0.1';
                const ruleId = nextId('fwd');
                const label = spec.label || `port-${spec.remotePort}`;
                newRules.push({
                  id: ruleId,
                  accountId,
                  sessionName,
                  remotePort: spec.remotePort,
                  localPort: chosen,
                  bindAddress,
                  label,
                  status: 'active',
                });
                ownedIds.push(ruleId);
                forwardedList.push({
                  id: ruleId,
                  remotePort: spec.remotePort,
                  localPort: chosen,
                  bindAddress,
                  label,
                  protocol,
                  localUrl: `${protocol === 'http' ? 'http' : 'tcp'}://${bindAddress}:${chosen}`,
                  owned: true,
                });
              }
            }
            if (newRules.length > 0) {
              setForwards((prev) => [...newRules, ...prev]);
              mockDeployOwnedForwardsRef.current.set(deployId, [
                ...(mockDeployOwnedForwardsRef.current.get(deployId) ?? []),
                ...ownedIds,
              ]);
            }
            nextForwarded = forwardedList;
            appendMockDeployLog(
              deployId,
              `${stage.log} ${forwardedList.map((p) => `${p.label}: ${p.localUrl}`).join(', ')}`,
            );
          } else {
            appendMockDeployLog(deployId, stage.log);
          }

          if (isTerminalDeploymentStatus(stage.status)) {
            mockDeploySecretsRef.current.delete(deployId);
          }

          setDeployments((prev) =>
            prev.map((d) => {
              if (d.deployId !== deployId || isTerminalDeploymentStatus(d.status)) return d;
              return {
                ...d,
                phase: stage.phase,
                status: stage.status,
                snapshotUsed: stage.snapshotUsed ?? d.snapshotUsed,
                snapshotFingerprint: stage.snapshotFingerprint ?? d.snapshotFingerprint,
                snapshotPath: stage.snapshotPath ?? d.snapshotPath,
                forwardedPorts: stage.forwardPorts ? nextForwarded : d.forwardedPorts,
                updatedAt: new Date().toISOString(),
              };
            }),
          );
        }, 450 * (idx + 1));
        timerIds.push(timerId);
      });
      mockDeployTimersRef.current.set(deployId, timerIds);

      return initialDep;
    },
    [
      appendMockDeployLog,
      cancelMockDeployment,
      isDesktopInitial,
      pushToast,
      settings.defaultMountPath,
      upsertDeployment,
    ],
  );

  const cancelDeployment = useCallback(
    async (deployId: string): Promise<void> => {
      const client = apiClientRef.current;
      if (client) {
        try {
          await client.cancelDeployment(deployId);
        } catch (err) {
          pushToast({ title: '停止/取消部署失败', detail: String(err), tone: 'error' });
        }
        return;
      }
      if (isDesktopInitial) return;
      cancelMockDeployment(deployId);
    },
    [cancelMockDeployment, isDesktopInitial, pushToast],
  );

  const saveDeploymentSnapshot = useCallback(
    async (deployId: string): Promise<void> => {
      const client = apiClientRef.current;
      if (client) {
        try {
          const updated = await client.saveDeploymentSnapshot(deployId);
          upsertDeployment(updated);
          pushToast({ title: '环境快照已更新保存至 Drive', tone: 'success' });
        } catch (err) {
          pushToast({ title: '保存快照失败', detail: String(err), tone: 'error' });
        }
        return;
      }
      if (isDesktopInitial) return;
      const current = deploymentsRef.current.find((d) => d.deployId === deployId);
      if (!current) return;
      if (!current.snapshotEnabled || current.status !== 'running' || current.phase !== 'running') {
        const busy =
          current.status === 'installing' ||
          current.status === 'restoring_snapshot' ||
          current.status === 'saving_snapshot' ||
          current.phase === 'saving_snapshot';
        pushToast({
          title: busy ? '快照操作正在进行中，请稍候' : '仅在部署运行中且已启用快照时可更新快照',
          tone: 'warning',
        });
        return;
      }
      const fingerprint = current.snapshotFingerprint || 'py311-cu124';
      const snapshotPath =
        current.snapshotPath || `/content/drive/MyDrive/colab-apps/${current.templateId}/snapshots/env-${fingerprint}.tar.zst`;
      appendMockDeployLog(
        deployId,
        `\x1b[36m[snapshot]\x1b[0m Saving snapshot to ${snapshotPath}…`,
      );
      appendMockDeployLog(
        deployId,
        `\x1b[32m[snapshot]\x1b[0m Snapshot saved successfully (${fingerprint}).`,
      );
      setDeployments((prev) =>
        prev.map((d) =>
          d.deployId === deployId
            ? {
                ...d,
                snapshotFingerprint: fingerprint,
                snapshotPath,
                updatedAt: new Date().toISOString(),
              }
            : d,
        ),
      );
      pushToast({ title: '环境快照已更新保存至 Drive', tone: 'success' });
    },
    [appendMockDeployLog, isDesktopInitial, pushToast, upsertDeployment],
  );

  const stopSession = useCallback(
    (accountId: string, sessionName: string) => {
      if (apiClient) {
        void apiClient
          .stopSession(accountId, sessionName)
          .then(async () => {
            await reloadLiveStateWith(apiClient);
            pushToast({ title: `已停止会话 ${sessionName}`, tone: 'info' });
          })
          .catch((err) => pushToast({ title: `停止会话失败`, detail: String(err), tone: 'error' }));
        return;
      }
      setAccounts((prev) =>
        prev.map((a) => {
          if (a.id !== accountId) return a;
          const sessions = a.sessions.filter((s) => s.name !== sessionName);
          const rate = sessions.reduce((sum, s) => sum + ACCELERATOR_BURN_RATE[s.accelerator], 0);
          return {
            ...a,
            sessions,
            usage: { ...a.usage, consumptionRateHourly: Number(rate.toFixed(2)), assignmentsCount: sessions.length },
          };
        }),
      );
      setTerminals((prev) => prev.filter((t) => !(t.accountId === accountId && t.sessionName === sessionName)));
      setForwards((prev) => prev.filter((f) => !(f.accountId === accountId && f.sessionName === sessionName)));
      for (const d of deploymentsRef.current) {
        if (d.accountId === accountId && d.sessionName === sessionName && !isTerminalDeploymentStatus(d.status)) {
          cancelMockDeployment(d.deployId);
        }
      }
      pushToast({ title: `已停止会话 ${sessionName}`, detail: 'SSH 复用通道与本地端口转发已释放', tone: 'info' });
    },
    [apiClient, cancelMockDeployment, pushToast, reloadLiveStateWith],
  );

  const adoptSession = useCallback(
    (accountId: string, endpoint: string, name?: string) => {
      const targetName = (name || endpoint).trim();
      if (apiClient) {
        pushToast({ title: `正在接管会话 ${targetName}…`, tone: 'info' });
        void apiClient
          .adoptSession(accountId, endpoint, targetName)
          .then(async () => {
            await reloadLiveStateWith(apiClient);
            setActiveAccountId(accountId);
            setActiveSessionName(targetName);
            pushToast({ title: `已接管会话 ${targetName}`, tone: 'success' });
          })
          .catch((err) => pushToast({ title: `接管会话失败：${targetName}`, detail: String(err), tone: 'error' }));
        return;
      }
      setAccounts((prev) =>
        prev.map((a) =>
          a.id !== accountId
            ? a
            : {
                ...a,
                sessions: a.sessions.map((s) =>
                  s.endpoint === endpoint || s.name === endpoint ? { ...s, remoteOnly: false } : s,
                ),
              },
        ),
      );
      pushToast({ title: `已接管会话 ${targetName}`, tone: 'success' });
    },
    [apiClient, pushToast, reloadLiveStateWith],
  );

  const restartKernel = useCallback(
    (accountId: string, sessionName: string) => {
      if (apiClient) {
        void apiClient
          .restartKernel(accountId, sessionName)
          .then(() => pushToast({ title: `已重启内核：${sessionName}`, tone: 'success' }))
          .catch((err) => pushToast({ title: `重启内核失败`, detail: String(err), tone: 'error' }));
        return;
      }
      pushToast({ title: `正在重启内核：${sessionName}`, detail: '已发送 colab restart-kernel 指令', tone: 'warning' });
    },
    [apiClient, pushToast],
  );

  const startDriveMount = useCallback(
    (accountId: string, sessionName: string, mountPath?: string) => {
      const acct = accounts.find((a) => a.id === accountId);
      if (!acct) return;
      const targetPath = mountPath || settings.defaultMountPath || '/content/drive';
      if (apiClient) {
        void apiClient
          .startDriveMount(accountId, sessionName, targetPath)
          .then(({ mountJobId }) => {
            setMountJob({
              jobId: mountJobId,
              accountId,
              sessionName,
              email: acct.email,
              mountPath: targetPath,
              authUrl: '',
              stage: 'connecting',
              browserMode: 'chrome',
              browser: acct.browser,
              browserProfileDirectory: acct.browserProfileDirectory,
              logs: [`$ colab --auth=adc drivemount -s ${sessionName} ${targetPath}`],
            });
          })
          .catch((err) => pushToast({ title: '启动挂载失败', detail: String(err), tone: 'error' }));
        return;
      }
      const job: DriveMountJob = {
        jobId: nextId('mount'),
        accountId,
        sessionName,
        email: acct.email,
        mountPath: targetPath,
        authUrl: `https://accounts.google.com/o/oauth2/auth?login_hint=${encodeURIComponent(acct.email)}&scope=drive`,
        stage: 'auth_required',
        browserMode: 'chrome',
        browser: acct.browser,
        browserProfileDirectory: acct.browserProfileDirectory,
        logs: [
          `$ colab --auth=adc --config accounts/${accountId}/sessions.json drivemount -s ${sessionName} ${targetPath}`,
          `[colab] Mounting Google Drive to '${targetPath}' on ${sessionName}...`,
          '[colab] Intercepted Drive Auth Request (authType=dfs_ephemeral).',
          `[colab] REQUIRED: Google Drive Authorization needed for ${acct.email}.`,
          '[colab] 已拦截授权链接，准备在系统默认浏览器中打开…',
        ],
      };
      setMountJob(job);
    },
    [accounts, apiClient, pushToast, settings.defaultMountPath],
  );

  const switchMountBrowserMode = useCallback((mode: 'electron' | 'chrome') => {
    setMountJob((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        browserMode: mode,
        logs: [
          ...prev.logs,
          mode === 'chrome'
            ? `[desktop] 已切换独立外部 Chrome 配置: browser-profile/`
            : `[desktop] 已切换 Electron 隔离分区: persist:account-${prev.accountId}`,
        ],
      };
    });
  }, []);

  const confirmDriveMount = useCallback(() => {
    if (!mountJob) return;
    const job = mountJob;
    if (apiClient) {
      setMountJob({
        ...job,
        stage: 'propagating',
        logs: [...job.logs, '[colab] 正在继续凭证传递 (dryrun=false)...'],
      });
      void apiClient
        .confirmDriveMount(job.jobId)
        .catch((err) => pushToast({ title: '确认挂载失败', detail: String(err), tone: 'error' }));
      return;
    }
    setMountJob({
      ...job,
      stage: 'propagating',
      logs: [...job.logs, '[colab] Authorizing VM (dryrun=false)...', '[colab] Credentials propagated. Resuming mount...'],
    });
    window.setTimeout(() => {
      setAccounts((prev) =>
        prev.map((a) =>
          a.id !== job.accountId
            ? a
            : {
                ...a,
                sessions: a.sessions.map((s) =>
                  s.name === job.sessionName ? { ...s, driveMounted: true, mountPath: job.mountPath } : s,
                ),
              },
        ),
      );
      setFilesBySession((prev) => {
        const key = sessionKey(job.accountId, job.sessionName);
        const existing = prev[key] ?? makeBaseFiles(false);
        if (existing.some((e) => e.path === '/content/drive')) return prev;
        return { ...prev, [key]: makeBaseFiles(true) };
      });
      setMountJob((prev) =>
        prev && prev.jobId === job.jobId
          ? { ...prev, stage: 'mounted', logs: [...prev.logs, `Mounted at ${job.mountPath}`] }
          : prev,
      );
      pushToast({
        title: `Google Drive 已挂载至 ${job.mountPath}`,
        detail: `${job.email} / ${job.sessionName} · 文件树已自动刷新`,
        tone: 'success',
      });
    }, 650);
  }, [apiClient, mountJob, pushToast]);

  const closeDriveMountModal = useCallback(() => setMountJob(null), []);

  // Load root directory and active port forwards whenever active session changes in Live Mode
  useEffect(() => {
    if (!apiClient || !activeAccount || !activeSession || activeSession.remoteOnly) return;
    const acctId = activeAccount.id;
    const sessName = activeSession.name;
    const key = sessionKey(acctId, sessName);
    let cancelled = false;

    void apiClient
      .listFiles(acctId, sessName, '/content')
      .then((entries) => {
        if (cancelled) return;
        setFilesBySession((prev) => ({
          ...prev,
          [key]: mergeDirChildren(prev[key] ?? [], '/content', entries),
        }));
      })
      .catch(() => {});

    void apiClient
      .listPorts(acctId, sessName)
      .then(({ forwards: liveRules, detected }) => {
        if (cancelled) return;
        setForwards((prev) => [
          ...liveRules,
          ...prev.filter((f) => !(f.accountId === acctId && f.sessionName === sessName)),
        ]);
        setDetectedBySession((prev) => ({ ...prev, [key]: detected }));
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [apiClient, activeAccount?.id, activeSession?.name, activeSession?.remoteOnly]);

  const loadDir = useCallback(
    async (dirPath: string) => {
      const client = apiClientRef.current;
      if (!client || !activeAccount || !activeSession || activeSession.remoteOnly) return;
      const key = sessionKey(activeAccount.id, activeSession.name);
      try {
        const entries = await client.listFiles(activeAccount.id, activeSession.name, dirPath);
        setFilesBySession((prev) => ({
          ...prev,
          [key]: mergeDirChildren(prev[key] ?? [], dirPath, entries),
        }));
      } catch (err) {
        pushToast({ title: `加载目录失败：${dirPath}`, detail: String(err), tone: 'error' });
      }
    },
    [activeAccount, activeSession, pushToast],
  );

  const createTerminal = useCallback(
    async (accountId: string, sessionName: string): Promise<TerminalInfo | null> => {
      const client = apiClientRef.current;
      if (client) {
        pushToast({
          title: `正在连接 ${sessionName} SSH 终端…`,
          detail: '首次连接需完成 SSH 握手，请稍候',
          tone: 'info',
        });
        try {
          const term = await client.createTerminal(accountId, sessionName, 120, 32);
          setTerminals((prev) => [...prev.filter((t) => t.id !== term.id), term]);
          pushToast({
            title: `终端已连接：${sessionName}`,
            detail: '复用 SSH 通道 · 256 KB 环形缓冲已启用',
            tone: 'success',
          });
          return term;
        } catch (err) {
          pushToast({
            title: `打开终端失败：${sessionName}`,
            detail: String(err),
            tone: 'error',
          });
          return null;
        }
      }
      if (isDesktopInitial) {
        pushToast({
          title: '本地 Go 后端尚未就绪',
          detail: '请稍候 1 秒后重试打开终端',
          tone: 'warning',
        });
        return null;
      }
      const term: TerminalInfo = {
        id: nextId('term'),
        accountId,
        sessionName,
        title: `${sessionName} (${settings.terminalShell})`,
        status: 'connected',
        bufferBytes: 1240,
        maxBufferBytes: 262144,
      };
      setTerminals((prev) => [...prev, term]);
      pushToast({ title: `已新建终端：${sessionName}`, detail: '复用现有 SSH 多路连接，避免 HTTP 429', tone: 'info' });
      return term;
    },
    [isDesktopInitial, pushToast, settings.terminalShell],
  );

  const terminateTerminal = useCallback(
    (terminalId: string) => {
      const client = apiClientRef.current;
      if (client) {
        void client
          .terminateTerminal(terminalId)
          .catch((err) => pushToast({ title: '终止终端失败', detail: String(err), tone: 'error' }));
      }
      setTerminals((prev) => prev.filter((t) => t.id !== terminalId));
      pushToast({ title: '已终止远端终端进程', tone: 'info' });
    },
    [pushToast],
  );

  const terminateSessionTerminals = useCallback(
    (accountId: string, sessionName: string) => {
      const targets = terminalsRef.current.filter(
        (t) => t.accountId === accountId && t.sessionName === sessionName,
      );
      if (targets.length === 0) return;
      const client = apiClientRef.current;
      if (client) {
        for (const term of targets) {
          void client
            .terminateTerminal(term.id)
            .catch((err) => pushToast({ title: '终止终端失败', detail: String(err), tone: 'error' }));
        }
      }
      setTerminals((prev) =>
        prev.filter((t) => !(t.accountId === accountId && t.sessionName === sessionName)),
      );
    },
    [pushToast],
  );

  const simulateTerminalReconnect = useCallback(
    (terminalId: string) => {
      const client = apiClientRef.current;
      if (client) {
        setTerminals((prev) =>
          prev.map((t) =>
            t.id === terminalId
              ? { ...t, status: 'reconnecting', reconnectSeq: (t.reconnectSeq ?? 0) + 1 }
              : t,
          ),
        );
        pushToast({ title: '正在重连终端…', detail: '将从后端 256 KB 环形缓冲区回放输出', tone: 'info' });
        return;
      }
      if (isDesktopInitial) return;
      setTerminals((prev) => prev.map((t) => (t.id === terminalId ? { ...t, status: 'reconnecting' } : t)));
      window.setTimeout(() => {
        setTerminals((prev) => prev.map((t) => (t.id === terminalId ? { ...t, status: 'connected' } : t)));
        pushToast({ title: '终端已无缝重连', detail: '已从 256 KB 环形缓冲区回放输出', tone: 'success' });
      }, 700);
    },
    [isDesktopInitial, pushToast],
  );

  const forwardPort = useCallback(
    async (
      remotePort: number,
      localPort?: number,
      bindAddress: '127.0.0.1' | '0.0.0.0' = '127.0.0.1',
      label?: string,
    ): Promise<boolean> => {
      if (!activeAccount || !activeSession) return false;
      const client = apiClientRef.current;
      if (client) {
        try {
          const rule = await client.forwardPort(activeAccount.id, activeSession.name, {
            remotePort,
            localPort,
            bindAddress,
            label,
          });
          setForwards((prev) => [rule, ...prev.filter((f) => f.id !== rule.id)]);
          pushToast({
            title: `端口 ${remotePort} 已转发至 ${rule.bindAddress}:${rule.localPort}`,
            detail: '复用当前 SSH 连接动态透传',
            tone: 'success',
          });
          return true;
        } catch (err) {
          pushToast({ title: `端口 ${remotePort} 转发失败`, detail: String(err), tone: 'error' });
          return false;
        }
      }
      if (isDesktopInitial) return false;
      const desired = localPort && localPort > 0 ? localPort : remotePort;
      const usedPorts = new Set(forwards.map((f) => f.localPort));
      if (localPort && usedPorts.has(localPort)) {
        pushToast({ title: `本地端口 ${localPort} 已被占用`, detail: '请指定其他端口或留空自动顺延', tone: 'error' });
        return false;
      }
      let chosenLocal = desired;
      while (usedPorts.has(chosenLocal)) {
        chosenLocal += 1;
      }
      const rule: ForwardRule = {
        id: nextId('fwd'),
        accountId: activeAccount.id,
        sessionName: activeSession.name,
        remotePort,
        localPort: chosenLocal,
        bindAddress,
        label: label || `port-${remotePort}`,
        status: 'active',
      };
      setForwards((prev) => [rule, ...prev]);
      pushToast({
        title: `端口 ${remotePort} 已转发至 ${bindAddress}:${chosenLocal}`,
        detail: chosenLocal !== desired ? `原端口 ${desired} 占用，已自动顺延` : '复用当前 SSH 连接动态透传',
        tone: 'success',
      });
      return true;
    },
    [activeAccount, activeSession, forwards, isDesktopInitial, pushToast],
  );

  const unforwardPort = useCallback(
    (forwardId: string) => {
      const client = apiClientRef.current;
      if (client) {
        const rule = forwards.find((f) => f.id === forwardId);
        if (rule) {
          void client
            .unforwardPort(rule.accountId, rule.sessionName, forwardId)
            .catch((err) => pushToast({ title: '停止端口转发失败', detail: String(err), tone: 'error' }));
        }
      }
      setForwards((prev) => prev.filter((f) => f.id !== forwardId));
      pushToast({ title: '已停止端口转发', tone: 'info' });
    },
    [forwards, pushToast],
  );

  const togglePortBind = useCallback(
    (forwardId: string) => {
      const client = apiClientRef.current;
      if (client) {
        void client
          .togglePortBind(forwardId)
          .then((updated) => {
            setForwards((prev) => prev.map((f) => (f.id === forwardId ? updated : f)));
          })
          .catch((err) => pushToast({ title: '切换绑定地址失败', detail: String(err), tone: 'error' }));
        return;
      }
      if (isDesktopInitial) return;
      setForwards((prev) =>
        prev.map((f) => (f.id === forwardId ? { ...f, bindAddress: f.bindAddress === '127.0.0.1' ? '0.0.0.0' : '127.0.0.1' } : f)),
      );
    },
    [isDesktopInitial, pushToast],
  );

  const addDetectedPort = useCallback(
    (port: number, process: string) => {
      if (!currentKey) return;
      setDetectedBySession((prev) => {
        const list = prev[currentKey] ?? [];
        if (list.some((p) => p.port === port)) return prev;
        return { ...prev, [currentKey]: [{ port, process, protocol: 'tcp', source: 'ss -tlnp' }, ...list] };
      });
      pushToast({ title: `发现新监听端口 ${port} (${process})`, detail: '可在端口转发面板一键映射到本地', tone: 'info' });
    },
    [currentKey, pushToast],
  );

  const uploadFiles = useCallback(
    (targetDir: string, files: Array<{ name: string; size: number }>, rawFiles?: File[]) => {
      const client = apiClientRef.current;
      if (client && activeAccount && activeSession && rawFiles && rawFiles.length > 0) {
        rawFiles.forEach((file) => {
          const uid = nextId('up');
          setUploads((prev) => [...prev, { id: uid, fileName: file.name, targetDir, percent: 5 }]);
          void client
            .uploadFile(activeAccount.id, activeSession.name, targetDir, file, (percent) => {
              setUploads((prev) => prev.map((u) => (u.id === uid ? { ...u, percent } : u)));
            })
            .then(() => {
              setUploads((prev) => prev.filter((u) => u.id !== uid));
              void loadDir(targetDir);
              pushToast({ title: `已上传 ${file.name}`, detail: `目标目录：${targetDir}`, tone: 'success' });
            })
            .catch((err) => {
              setUploads((prev) => prev.filter((u) => u.id !== uid));
              pushToast({ title: `上传失败：${file.name}`, detail: String(err), tone: 'error' });
            });
        });
        return;
      }
      if (isDesktopInitial || !currentKey || files.length === 0) return;
      files.forEach((f) => {
        const uid = nextId('up');
        setUploads((prev) => [...prev, { id: uid, fileName: f.name, targetDir, percent: 18 }]);
        const step1 = window.setTimeout(() => {
          setUploads((prev) => prev.map((u) => (u.id === uid ? { ...u, percent: 64 } : u)));
        }, 260);
        const step2 = window.setTimeout(() => {
          setUploads((prev) => prev.map((u) => (u.id === uid ? { ...u, percent: 100 } : u)));
          const newEntry: FileEntry = {
            name: f.name,
            path: `${targetDir.replace(/\/$/, '')}/${f.name}`,
            type: 'file',
            size: f.size,
            modifiedAt: '刚刚',
          };
          setFilesBySession((prev) => ({
            ...prev,
            [currentKey]: addFilesToTree(prev[currentKey] ?? [], targetDir, [newEntry]),
          }));
          window.setTimeout(() => {
            setUploads((prev) => prev.filter((u) => u.id !== uid));
          }, 420);
          pushToast({ title: `已上传 ${f.name}`, detail: `目标目录：${targetDir}`, tone: 'success' });
        }, 620);
        return () => {
          window.clearTimeout(step1);
          window.clearTimeout(step2);
        };
      });
    },
    [activeAccount, activeSession, currentKey, isDesktopInitial, loadDir, pushToast],
  );

  const deleteFiles = useCallback(
    async (targetPaths: string[]) => {
      if (!currentKey) return;
      const uniquePaths = Array.from(new Set(targetPaths.filter(Boolean))).filter(
        (p) => p !== '/content' && p !== '/content/drive',
      );
      if (uniquePaths.length === 0) return;
      const client = apiClientRef.current;
      if (client && activeAccount && activeSession) {
        const results = await Promise.allSettled(
          uniquePaths.map(async (targetPath) => {
            await client.deleteFile(activeAccount.id, activeSession.name, targetPath);
            setFilesBySession((prev) => ({
              ...prev,
              [currentKey]: removeFileFromTree(prev[currentKey] ?? [], targetPath),
            }));
          }),
        );
        const failed = results
          .map((result, index) =>
            result.status === 'rejected' ? `${uniquePaths[index]}: ${String(result.reason)}` : '',
          )
          .filter(Boolean);
        const parentDirs = Array.from(
          new Set(uniquePaths.map((p) => p.slice(0, p.lastIndexOf('/')) || '/content')),
        );
        await Promise.all(parentDirs.map((dir) => loadDir(dir)));
        if (failed.length > 0) {
          pushToast({ title: `部分文件删除失败`, detail: failed.join('；'), tone: 'error' });
        } else {
          pushToast({
            title: uniquePaths.length > 1 ? `已删除 ${uniquePaths.length} 项` : '已删除远端文件',
            detail: uniquePaths.length === 1 ? uniquePaths[0] : undefined,
            tone: 'info',
          });
        }
        return;
      }
      if (isDesktopInitial) return;
      setFilesBySession((prev) => {
        let tree = prev[currentKey] ?? [];
        for (const targetPath of uniquePaths) {
          tree = removeFileFromTree(tree, targetPath);
        }
        return { ...prev, [currentKey]: tree };
      });
      pushToast({
        title: uniquePaths.length > 1 ? `已删除 ${uniquePaths.length} 项` : '已删除远端文件',
        detail: uniquePaths.length === 1 ? uniquePaths[0] : undefined,
        tone: 'info',
      });
    },
    [activeAccount, activeSession, currentKey, isDesktopInitial, loadDir, pushToast],
  );

  const deleteFile = useCallback(
    (targetPath: string) => {
      void deleteFiles([targetPath]);
    },
    [deleteFiles],
  );

  const mkdir = useCallback(
    async (parentDir: string, name: string) => {
      if (!currentKey) return;
      const cleanName = name.trim();
      if (!cleanName || cleanName === '.' || cleanName === '..' || cleanName.includes('/')) {
        throw new Error('目录名无效');
      }
      const targetPath = `${parentDir.replace(/\/$/, '')}/${cleanName}`;
      const client = apiClientRef.current;
      if (client && activeAccount && activeSession) {
        await client.mkdir(activeAccount.id, activeSession.name, targetPath);
        await loadDir(parentDir);
        pushToast({ title: `已创建目录 ${cleanName}`, detail: targetPath, tone: 'success' });
        return;
      }
      if (isDesktopInitial) return;
      setFilesBySession((prev) => ({
        ...prev,
        [currentKey]: addFilesToTree(prev[currentKey] ?? [], parentDir, [
          { name: cleanName, path: targetPath, type: 'directory' },
        ]),
      }));
      pushToast({ title: `已创建目录 ${cleanName}`, detail: targetPath, tone: 'success' });
    },
    [activeAccount, activeSession, currentKey, isDesktopInitial, loadDir, pushToast],
  );

  const moveFiles = useCallback(
    async (paths: string[], targetDir: string) => {
      if (!currentKey) return;
      const uniquePaths = Array.from(new Set(paths.filter(Boolean))).filter((p) => {
        if (p === '/content' || p === '/content/drive' || p === targetDir) return false;
        const parent = p.slice(0, p.lastIndexOf('/')) || '/content';
        if (parent === targetDir) return false;
        if (targetDir.startsWith(`${p}/`)) return false;
        return true;
      });
      if (uniquePaths.length === 0) return;
      const client = apiClientRef.current;
      if (client && activeAccount && activeSession) {
        const moved: string[] = [];
        const failed: string[] = [];
        const dirs = new Set<string>([targetDir]);
        for (const sourcePath of uniquePaths) {
          try {
            const res = await client.moveFile(
              activeAccount.id,
              activeSession.name,
              sourcePath,
              targetDir,
            );
            moved.push(sourcePath);
            const actualPath = res?.path || `${targetDir.replace(/\/$/, '')}/${sourcePath.slice(sourcePath.lastIndexOf('/') + 1)}`;
            const actualTargetDir = actualPath.slice(0, actualPath.lastIndexOf('/')) || '/content';
            dirs.add(actualTargetDir);
            setFilesBySession((prev) => ({
              ...prev,
              [currentKey]: moveEntryInTree(prev[currentKey] ?? [], sourcePath, actualTargetDir),
            }));
          } catch (err) {
            failed.push(`${sourcePath}: ${String(err)}`);
          }
        }
        for (const p of moved) dirs.add(p.slice(0, p.lastIndexOf('/')) || '/content');
        const orderedDirs = Array.from(dirs).sort((a, b) => a.length - b.length);
        for (const dir of orderedDirs) {
          await loadDir(dir);
        }
        if (failed.length > 0) {
          pushToast({ title: '部分文件移动失败', detail: failed.join('；'), tone: 'error' });
        } else {
          const actualTargets = Array.from(dirs).filter((d) => d !== targetDir);
          pushToast({
            title: moved.length > 1 ? `已移动 ${moved.length} 项` : '已移动文件',
            detail: actualTargets.length === 1 ? actualTargets[0] : targetDir,
            tone: 'success',
          });
        }
        return;
      }
      if (isDesktopInitial) return;
      setFilesBySession((prev) => {
        let tree = prev[currentKey] ?? [];
        for (const sourcePath of uniquePaths) {
          tree = moveEntryInTree(tree, sourcePath, targetDir);
        }
        return { ...prev, [currentKey]: tree };
      });
      pushToast({
        title: uniquePaths.length > 1 ? `已移动 ${uniquePaths.length} 项` : '已移动文件',
        detail: targetDir,
        tone: 'success',
      });
    },
    [activeAccount, activeSession, currentKey, isDesktopInitial, loadDir, pushToast],
  );

  const refreshFiles = useCallback(() => {
    const client = apiClientRef.current;
    if (client && activeAccount && activeSession && !activeSession.remoteOnly) {
      void loadDir('/content').then(() => {
        pushToast({ title: '文件树已同步', tone: 'info' });
      });
      return;
    }
    if (isDesktopInitial) return;
    pushToast({ title: '文件树已同步', tone: 'info' });
  }, [activeAccount, activeSession, isDesktopInitial, loadDir, pushToast]);

  const updateSettings = useCallback(
    (next: Partial<AppSettings>) => {
      setSettings((prev) => {
        const merged = { ...prev, ...next };
        if (apiClient) {
          void apiClient
            .saveSettings(merged)
            .catch((err) => pushToast({ title: '保存设置失败', detail: String(err), tone: 'error' }));
        }
        return merged;
      });
      pushToast({ title: '设置已保存', tone: 'success' });
    },
    [apiClient, pushToast],
  );

  const applyExternalSettings = useCallback((next: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...next }));
  }, []);

  const value: DemoContextValue = {
    isLiveMode,
    isDesktopMode: isDesktopInitial,
    isSyncing,
    hasCachedSettings,
    apiClient,
    accounts,
    browserProfiles,
    activeAccountId: activeAccount?.id ?? '',
    activeSessionName: activeSession?.name ?? '',
    activeAccount,
    activeSession,
    terminals,
    terminalFocus,
    forwards,
    detectedPorts: detectedBySession[currentKey] ?? [],
    fileTree: filesBySession[currentKey] ?? [],
    telemetry,
    uploads,
    settings,
    settingsLoaded,
    mountJob,
    toasts,
    templates,
    deployments,
    selectSession,
    addAccount,
    reloadLiveState,
    refreshTemplates,
    removeAccount,
    refreshUsage,
    createSession,
    stopSession,
    deployTemplate,
    cancelDeployment,
    saveDeploymentSnapshot,
    getMockDeployLogs,
    adoptSession,
    restartKernel,
    startDriveMount,
    confirmDriveMount,
    switchMountBrowserMode,
    closeDriveMountModal,
    createTerminal,
    terminateTerminal,
    terminateSessionTerminals,
    simulateTerminalReconnect,
    forwardPort,
    unforwardPort,
    togglePortBind,
    addDetectedPort,
    loadDir,
    uploadFiles,
    deleteFile,
    deleteFiles,
    mkdir,
    moveFiles,
    refreshFiles,
    updateSettings,
    applyExternalSettings,
    pushToast,
    dismissToast,
    flushPersistedState,
  };

  return <DemoContext.Provider value={value}>{children}</DemoContext.Provider>;
}

export function useDemo() {
  const ctx = useContext(DemoContext);
  if (!ctx) throw new Error('useDemo must be used inside DemoProvider');
  return ctx;
}
