import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AppSettings, AppTemplate, DeploymentInfo } from '../api/types';
import { DeployLogPanel } from './DeployLogPanel';

const mockOpenExternalUrl = vi.fn().mockResolvedValue(undefined);
const mockCancelDeployment = vi.fn().mockResolvedValue(undefined);
const mockSaveDeploymentSnapshot = vi.fn().mockResolvedValue(undefined);
const mockDeployTemplate = vi.fn();
const mockGetMockDeployLogs = vi.fn<() => string[]>(() => []);
const mockBuildWsUrl = vi.fn((path: string) => `ws://127.0.0.1:9999${path}?token=test`);

const mockTerminalWrite = vi.fn();
const mockTerminalWriteln = vi.fn();
const mockTerminalOpen = vi.fn();
const mockTerminalLoadAddon = vi.fn();
const mockTerminalDispose = vi.fn();
const mockTerminalOptions: Record<string, unknown> = {};
const mockFit = vi.fn();

const mockWsClose = vi.fn();
let lastWsInstance: MockWebSocket | null = null;

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  url: string;
  binaryType = 'blob';
  readyState = MockWebSocket.OPEN;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  constructor(url: string) {
    this.url = url;
    lastWsInstance = this;
  }
  close = mockWsClose;
  send = vi.fn();
}

vi.mock('@xterm/xterm', () => ({
  Terminal: class MockTerminal {
    options: Record<string, unknown>;
    constructor(opts: Record<string, unknown>) {
      this.options = opts;
      Object.assign(mockTerminalOptions, opts);
    }
    loadAddon = mockTerminalLoadAddon;
    open = mockTerminalOpen;
    write = mockTerminalWrite;
    writeln = mockTerminalWriteln;
    dispose = mockTerminalDispose;
  },
}));

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class MockFitAddon {
    fit = mockFit;
  },
}));

vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class MockWebLinksAddon {},
}));

vi.mock('../platform/bridge', () => ({
  getPlatformBridge: () => ({
    openExternalUrl: mockOpenExternalUrl,
  }),
}));

const BASE_SETTINGS: AppSettings = {
  proxyUrl: '',
  colabBinaryPath: '',
  defaultMountPath: '/content/drive',
  autoForwardPorts: false,
  authBrowserMode: 'electron',
  terminalShell: 'bash',
  terminalAutoInstallZsh: false,
  terminalAutoInstallOhMyZsh: false,
  terminalZshSyntaxHighlighting: false,
  terminalZshAutosuggestions: false,
  terminalZshRobbyrussellTheme: false,
  terminalLocale: 'en_US.UTF-8',
  terminalFont: 'JetBrains Mono',
  terminalFallbackFont: 'Menlo',
  terminalFontSize: 13,
  showWelcomePage: false,
    language: 'system',
};

const COMFYUI_TEMPLATE: AppTemplate = {
  schemaVersion: 1,
  id: 'comfyui',
  name: 'ComfyUI',
  category: 'inference',
  builtin: true,
  params: [
    { key: 'INSTALL_MANAGER', label: '安装 ComfyUI-Manager', type: 'boolean', default: true },
    { key: 'EXTRA_ARGS', label: '额外启动参数', type: 'string', default: '--preview-method auto' },
    { key: 'HF_TOKEN', label: 'Hugging Face Token', type: 'secret', required: false },
  ],
  snapshot: { enabled: true },
  lifecycle: { runMode: 'service', startScript: 'echo start' },
};

const SECRET_TEMPLATE: AppTemplate = {
  schemaVersion: 1,
  id: 'private-trainer',
  name: 'Private Trainer',
  category: 'training',
  params: [
    { key: 'EPOCHS', label: '轮数', type: 'number', default: 5, required: true },
    { key: 'API_KEY', label: 'API Key', type: 'secret', required: true },
  ],
  snapshot: { enabled: false },
  lifecycle: { runMode: 'task', startScript: 'echo train' },
};

const BASE_DEPLOYMENT: DeploymentInfo = {
  deployId: 'dep-1',
  accountId: 'acc-alice',
  sessionName: 'comfyui-01',
  templateId: 'comfyui',
  templateName: 'ComfyUI',
  runMode: 'service',
  phase: 'running',
  status: 'running',
  snapshotEnabled: true,
  forwardedPorts: [
    {
      id: 'fwd-1',
      remotePort: 8188,
      localPort: 18188,
      bindAddress: '127.0.0.1',
      label: 'ComfyUI',
      protocol: 'http',
      localUrl: 'http://127.0.0.1:18188',
      owned: true,
    },
  ],
  params: {
    INSTALL_MANAGER: false,
    EXTRA_ARGS: '--lowvram',
  },
  updatedAt: '2027-01-01T00:00:00Z',
};

let mockState = {
  deployments: [BASE_DEPLOYMENT] as DeploymentInfo[],
  templates: [COMFYUI_TEMPLATE, SECRET_TEMPLATE] as AppTemplate[],
  settings: BASE_SETTINGS,
  isLiveMode: false,
  apiClient: null as { buildWsUrl: typeof mockBuildWsUrl } | null,
};

vi.mock('../demo/mockStore', () => ({
  useDemo: () => ({
    ...mockState,
    cancelDeployment: mockCancelDeployment,
    saveDeploymentSnapshot: mockSaveDeploymentSnapshot,
    deployTemplate: mockDeployTemplate,
    getMockDeployLogs: mockGetMockDeployLogs,
  }),
}));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  vi.stubGlobal('WebSocket', MockWebSocket);
});

beforeEach(() => {
  mockState = {
    deployments: [BASE_DEPLOYMENT],
    templates: [COMFYUI_TEMPLATE, SECRET_TEMPLATE],
    settings: BASE_SETTINGS,
    isLiveMode: false,
    apiClient: null,
  };
  lastWsInstance = null;
  mockOpenExternalUrl.mockClear();
  mockCancelDeployment.mockClear();
  mockSaveDeploymentSnapshot.mockClear();
  mockDeployTemplate.mockReset();
  mockGetMockDeployLogs.mockReset().mockReturnValue(['[deploy] line 1', '[deploy] line 2']);
  mockBuildWsUrl.mockClear();
  mockTerminalWrite.mockClear();
  mockTerminalWriteln.mockClear();
  mockTerminalOpen.mockClear();
  mockTerminalLoadAddon.mockClear();
  mockTerminalDispose.mockClear();
  mockWsClose.mockClear();
  Object.keys(mockTerminalOptions).forEach((k) => delete mockTerminalOptions[k]);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: vi.fn().mockResolvedValue(undefined),
    },
  });
});

afterEach(() => {
  cleanup();
});

describe('DeployLogPanel', () => {
  it('renders status badge, warnings banner, portErrors, and clickable/copyable forwarded URLs', async () => {
    mockState.deployments = [
      {
        ...BASE_DEPLOYMENT,
        warnings: ['自动保存快照失败：磁盘空间不足'],
        portErrors: [{ remotePort: 8189, label: 'Metrics', error: 'port in use' }],
      },
    ];

    render(<DeployLogPanel deployId="dep-1" />);

    expect(screen.getByText('运行中')).toBeTruthy();
    expect(screen.getByText(/自动保存快照失败：磁盘空间不足/)).toBeTruthy();
    expect(screen.getByText(/8189.*port in use/)).toBeTruthy();

    const urlBtn = screen.getByRole('button', { name: /^http:\/\/127\.0\.0\.1:18188$/ });
    fireEvent.click(urlBtn);
    expect(mockOpenExternalUrl).toHaveBeenCalledWith('http://127.0.0.1:18188');

    const copyBtn = screen.getByRole('button', { name: /复制链接 http:\/\/127\.0\.0\.1:18188/ });
    fireEvent.click(copyBtn);
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('http://127.0.0.1:18188');

    expect(mockTerminalOptions.disableStdin).toBe(true);
    expect((mockTerminalOptions.theme as { background?: string })?.background).toBe('#101318');
    expect(mockTerminalOptions.fontSize).toBe(13);
    expect(String(mockTerminalOptions.fontFamily)).toContain('JetBrains Mono');
    expect(mockTerminalWriteln).toHaveBeenCalledWith('[deploy] line 1');
    expect(mockTerminalWriteln).toHaveBeenCalledWith('[deploy] line 2');
  });

  it('calls saveDeploymentSnapshot when clicking 更新快照 and hides it when snapshotEnabled is false', async () => {
    const { rerender } = render(<DeployLogPanel deployId="dep-1" />);

    fireEvent.click(screen.getByRole('button', { name: /更新快照/ }));
    await waitFor(() => {
      expect(mockSaveDeploymentSnapshot).toHaveBeenCalledWith('dep-1');
    });

    mockState.deployments = [{ ...BASE_DEPLOYMENT, snapshotEnabled: false }];
    rerender(<DeployLogPanel deployId="dep-1" />);
    expect(screen.queryByRole('button', { name: /更新快照/ })).toBeNull();
  });

  it('disables 更新快照 outside running/running and displays saving_snapshot badge for manual snapshot saves', () => {
    mockState.deployments = [
      { ...BASE_DEPLOYMENT, status: 'completed', phase: 'completed' },
    ];
    const { rerender } = render(<DeployLogPanel deployId="dep-1" />);
    expect((screen.getByRole('button', { name: /更新快照/ }) as HTMLButtonElement).disabled).toBe(true);

    mockState.deployments = [
      { ...BASE_DEPLOYMENT, status: 'failed', phase: 'failed' },
    ];
    rerender(<DeployLogPanel deployId="dep-1" />);
    expect((screen.getByRole('button', { name: /更新快照/ }) as HTMLButtonElement).disabled).toBe(true);

    mockState.deployments = [
      { ...BASE_DEPLOYMENT, status: 'running', phase: 'saving_snapshot' },
    ];
    rerender(<DeployLogPanel deployId="dep-1" />);
    expect(screen.getByText('正在保存快照')).toBeTruthy();
    expect((screen.getByRole('button', { name: /更新快照/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('renders tcp forwarded ports as non-link text while keeping the copy button', () => {
    mockState.deployments = [
      {
        ...BASE_DEPLOYMENT,
        forwardedPorts: [
          {
            id: 'fwd-tcp',
            remotePort: 9000,
            localPort: 19000,
            bindAddress: '127.0.0.1',
            label: 'SSH-Tunnel',
            protocol: 'tcp',
            localUrl: 'tcp://127.0.0.1:19000',
            owned: true,
          },
        ],
      },
    ];

    render(<DeployLogPanel deployId="dep-1" />);

    expect(screen.getByText('tcp://127.0.0.1:19000')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^tcp:\/\/127\.0\.0\.1:19000$/ })).toBeNull();
    expect(mockOpenExternalUrl).not.toHaveBeenCalled();

    const copyBtn = screen.getByRole('button', { name: /复制链接 tcp:\/\/127\.0\.0\.1:19000/ });
    fireEvent.click(copyBtn);
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('tcp://127.0.0.1:19000');
  });

  it('calls cancelDeployment when clicking 停止 (running) or 取消 (in-progress)', async () => {
    const { rerender } = render(<DeployLogPanel deployId="dep-1" />);

    fireEvent.click(screen.getByRole('button', { name: /停止/ }));
    await waitFor(() => {
      expect(mockCancelDeployment).toHaveBeenCalledWith('dep-1');
    });

    mockCancelDeployment.mockClear();
    mockState.deployments = [
      { ...BASE_DEPLOYMENT, status: 'installing', phase: 'installing' },
    ];
    rerender(<DeployLogPanel deployId="dep-1" />);

    expect(screen.getByText('正在安装依赖')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /取消/ }));
    await waitFor(() => {
      expect(mockCancelDeployment).toHaveBeenCalledWith('dep-1');
    });
  });

  it('redeploys with replaceExisting: true and prior non-secret params', async () => {
    const redeployed: DeploymentInfo = { ...BASE_DEPLOYMENT, deployId: 'dep-2' };
    mockDeployTemplate.mockResolvedValue(redeployed);
    const onRedeployed = vi.fn();

    mockState.deployments = [
      {
        ...BASE_DEPLOYMENT,
        params: {
          INSTALL_MANAGER: false,
          EXTRA_ARGS: '--lowvram',
          HF_TOKEN: 'should-never-be-forwarded',
        },
      },
    ];

    render(<DeployLogPanel deployId="dep-1" onRedeployed={onRedeployed} />);

    fireEvent.click(screen.getByRole('button', { name: /重新部署/ }));
    await waitFor(() => {
      expect(mockDeployTemplate).toHaveBeenCalledWith('acc-alice', 'comfyui-01', {
        templateId: 'comfyui',
        replaceExisting: true,
        params: {
          INSTALL_MANAGER: false,
          EXTRA_ARGS: '--lowvram',
        },
      });
      expect(onRedeployed).toHaveBeenCalledWith(redeployed);
    });
  });

  it('prompts for required secret params before redeploying', async () => {
    const redeployed: DeploymentInfo = {
      ...BASE_DEPLOYMENT,
      deployId: 'dep-secret-2',
      templateId: 'private-trainer',
      templateName: 'Private Trainer',
    };
    mockDeployTemplate.mockResolvedValue(redeployed);
    const onRedeployed = vi.fn();

    mockState.deployments = [
      {
        ...BASE_DEPLOYMENT,
        deployId: 'dep-secret-1',
        templateId: 'private-trainer',
        templateName: 'Private Trainer',
        runMode: 'task',
        snapshotEnabled: false,
        params: { EPOCHS: 12 },
      },
    ];

    render(<DeployLogPanel deployId="dep-secret-1" onRedeployed={onRedeployed} />);

    fireEvent.click(screen.getByRole('button', { name: /重新部署/ }));
    expect(mockDeployTemplate).not.toHaveBeenCalled();

    const secretInput = screen.getByLabelText(/API Key/) as HTMLInputElement;
    expect(secretInput.type).toBe('password');
    expect(secretInput.getAttribute('autocomplete')).toBe('off');

    fireEvent.click(screen.getByRole('button', { name: /确认重新部署/ }));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(mockDeployTemplate).not.toHaveBeenCalled();

    fireEvent.change(secretInput, { target: { value: 'sk-redeploy-999' } });
    fireEvent.click(screen.getByRole('button', { name: /确认重新部署/ }));

    await waitFor(() => {
      expect(mockDeployTemplate).toHaveBeenCalledWith('acc-alice', 'comfyui-01', {
        templateId: 'private-trainer',
        replaceExisting: true,
        params: {
          EPOCHS: 12,
          API_KEY: 'sk-redeploy-999',
        },
      });
      expect(onRedeployed).toHaveBeenCalledWith(redeployed);
    });
  });

  it('opens session terminal via onOpenTerminal callback', () => {
    const onOpenTerminal = vi.fn();
    render(<DeployLogPanel deployId="dep-1" onOpenTerminal={onOpenTerminal} />);

    fireEvent.click(screen.getByRole('button', { name: /打开终端/ }));
    expect(onOpenTerminal).toHaveBeenCalledWith('acc-alice', 'comfyui-01');
  });

  it('connects live WebSocket and closes only the socket on unmount without canceling deployment', () => {
    mockState.isLiveMode = true;
    mockState.apiClient = { buildWsUrl: mockBuildWsUrl };

    const { unmount } = render(<DeployLogPanel deployId="dep-1" />);

    expect(mockBuildWsUrl).toHaveBeenCalledWith('/api/ws/deployments/dep-1');
    expect(lastWsInstance).not.toBeNull();
    expect(lastWsInstance?.binaryType).toBe('arraybuffer');

    const bytes = new Uint8Array([104, 101, 108, 108, 111, 10]);
    const payload = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(payload).set(bytes);
    lastWsInstance?.onmessage?.({ data: payload } as MessageEvent);
    expect(mockTerminalWrite).toHaveBeenCalledWith(new Uint8Array(payload));

    unmount();
    expect(mockWsClose).toHaveBeenCalledTimes(1);
    expect(mockCancelDeployment).not.toHaveBeenCalled();
  });
});
