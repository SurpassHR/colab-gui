import { afterEach, describe, expect, test, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { DemoProvider, useDemo } from './mockStore';
import { loadLastStateSnapshot, saveLastStateSnapshot } from './stateSnapshot';
import type {
  Account,
  AppSettings,
  AppTemplate,
  DeploymentInfo,
  FileEntry,
  ForwardRule,
  SessionInfo,
  TelemetrySnapshot,
  TerminalInfo,
  UsageInfo,
} from '../api/types';

function jsonResp(data: unknown, status = 200) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  delete (window as { colabDesktop?: unknown }).colabDesktop;
});

describe('DemoProvider live backend wiring', () => {
  test('createTerminal, loadDir, deleteFile, and forwardPort call backend endpoints and use server IDs', async () => {
    const serverTerm: TerminalInfo = {
      id: 'term-server-99',
      accountId: 'acc-1',
      sessionName: 'gpu-box',
      title: 'gpu-box · bash',
      status: 'connected',
      bufferBytes: 0,
      maxBufferBytes: 262144,
    };

    const serverSession: SessionInfo = {
      name: 'gpu-box',
      accountId: 'acc-1',
      accelerator: 'T4',
      highMem: false,
      status: 'running',
      driveMounted: true,
      mountPath: '/content/drive',
      uptimeMinutes: 12,
      webUrl: 'https://colab.research.google.com/notebooks/empty.ipynb',
    };

    const rootEntries: FileEntry[] = [
      { name: 'notes.txt', path: '/content/notes.txt', type: 'file', size: 128 },
      { name: 'drive', path: '/content/drive', type: 'directory' },
    ];
    const driveEntries: FileEntry[] = [
      { name: 'MyDrive', path: '/content/drive/MyDrive', type: 'directory' },
    ];

    const serverRule: ForwardRule = {
      id: 'fwd-server-1',
      accountId: 'acc-1',
      sessionName: 'gpu-box',
      remotePort: 8000,
      localPort: 8000,
      bindAddress: '127.0.0.1',
      label: 'uvicorn',
      status: 'active',
    };

    const calls: Array<{ method: string; url: string; body?: string }> = [];

    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push({ method, url, body: typeof init?.body === 'string' ? init.body : undefined });

      if (url.endsWith('/api/health')) {
        return jsonResp({ ok: true, colabBinary: 'colab', colabFound: true });
      }
      if (url.endsWith('/api/accounts')) {
        return jsonResp([{ id: 'acc-1', email: 'dev@gmail.com', displayName: 'Dev' }]);
      }
      if (url.endsWith('/api/settings')) {
        return jsonResp({
          proxyUrl: '',
          colabBinaryPath: '',
          defaultMountPath: '/content/drive',
          autoForwardPorts: false,
          authBrowserMode: 'chrome',
        });
      }
      if (url.endsWith('/api/browser-import/profiles')) {
        return jsonResp([]);
      }
      if (url.endsWith('/api/terminals') && method === 'GET') {
        return jsonResp([]);
      }
      if (url.endsWith('/api/terminals') && method === 'POST') {
        return jsonResp(serverTerm, 201);
      }
      if (url.endsWith('/api/accounts/acc-1/sessions')) {
        return jsonResp([serverSession]);
      }
      if (url.includes('/api/accounts/acc-1/usage')) {
        return jsonResp({
          paidComputeUnitsBalance: 100,
          consumptionRateHourly: 1.96,
          assignmentsCount: 1,
          fetchedAt: new Date().toISOString(),
        });
      }
      if (url.includes('/api/accounts/acc-1/sessions/gpu-box/files') && method === 'GET') {
        if (url.includes('path=%2Fcontent%2Fdrive')) {
          return jsonResp(driveEntries);
        }
        return jsonResp(rootEntries);
      }
      if (url.includes('/api/accounts/acc-1/sessions/gpu-box/files') && method === 'DELETE') {
        return jsonResp({ ok: true });
      }
      if (url.endsWith('/api/accounts/acc-1/sessions/gpu-box/ports') && method === 'GET') {
        return jsonResp({ forwards: [], detected: [] });
      }
      if (url.endsWith('/api/accounts/acc-1/sessions/gpu-box/ports/forward') && method === 'POST') {
        return jsonResp(serverRule, 201);
      }
      return jsonResp({});
    });

    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('EventSource', class {
      addEventListener() {}
      close() {}
    });
    vi.stubGlobal('WebSocket', class {
      onmessage = null;
      close() {}
    });
    (window as { colabDesktop?: unknown }).colabDesktop = {
      getBackendConfig: async () => ({ apiBaseUrl: 'http://127.0.0.1:43210', token: 'tok' }),
      openAuthWindow: async () => {},
      openColabWeb: async () => {},
      openExternalUrl: () => {},
    };

    const { result } = renderHook(() => useDemo(), {
      wrapper: ({ children }) => <DemoProvider>{children}</DemoProvider>,
    });

    await waitFor(() => {
      expect(result.current.isLiveMode).toBe(true);
      expect(result.current.activeSession?.name).toBe('gpu-box');
      expect(result.current.fileTree.length).toBe(2);
    });

    // Directory root should be sorted with directory first and drive marked
    expect(result.current.fileTree[0].path).toBe('/content/drive');
    expect(result.current.fileTree[0].isDriveRoot).toBe(true);

    let created: TerminalInfo | null = null;
    await act(async () => {
      created = await result.current.createTerminal('acc-1', 'gpu-box');
    });
    expect(created).toMatchObject({ id: 'term-server-99' });
    expect(result.current.terminals.map((t) => t.id)).toEqual(['term-server-99']);
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/api/terminals'))).toBe(true);

    await act(async () => {
      await result.current.loadDir('/content/drive');
    });
    expect(result.current.fileTree[0].children?.map((c) => c.path)).toEqual(['/content/drive/MyDrive']);

    let forwarded = false;
    await act(async () => {
      forwarded = await result.current.forwardPort(8000, 8000, '127.0.0.1', 'uvicorn');
    });
    expect(forwarded).toBe(true);
    expect(result.current.forwards.map((f) => f.id)).toEqual(['fwd-server-1']);

    act(() => {
      result.current.deleteFile('/content/notes.txt');
    });
    await waitFor(() => {
      expect(
        calls.some(
          (c) =>
            c.method === 'DELETE' &&
            c.url.includes('/api/accounts/acc-1/sessions/gpu-box/files?path=%2Fcontent%2Fnotes.txt'),
        ),
      ).toBe(true);
    });
  });

  test('captured createTerminal never emits mock term-100 IDs in Desktop mode', async () => {
    let resolveCfg!: (cfg: { apiBaseUrl: string; token: string }) => void;
    const cfgPromise = new Promise<{ apiBaseUrl: string; token: string }>((r) => {
      resolveCfg = r;
    });

    const serverTerm: TerminalInfo = {
      id: 'term-real-42',
      accountId: 'acc-1',
      sessionName: 'exp-demo',
      title: 'exp-demo · bash',
      status: 'connected',
      bufferBytes: 0,
      maxBufferBytes: 262144,
    };

    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.endsWith('/api/health')) return jsonResp({ ok: true });
      if (url.endsWith('/api/accounts')) return jsonResp([]);
      if (url.endsWith('/api/settings')) {
        return jsonResp({
          proxyUrl: '',
          colabBinaryPath: '',
          defaultMountPath: '/content/drive',
          autoForwardPorts: false,
          authBrowserMode: 'chrome',
        });
      }
      if (url.endsWith('/api/browser-import/profiles')) return jsonResp([]);
      if (url.endsWith('/api/terminals') && method === 'GET') return jsonResp([]);
      if (url.endsWith('/api/terminals') && method === 'POST') return jsonResp(serverTerm, 201);
      return jsonResp({});
    });

    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('EventSource', class {
      addEventListener() {}
      close() {}
    });
    vi.stubGlobal('WebSocket', class {
      onmessage = null;
      close() {}
    });
    (window as { colabDesktop?: unknown }).colabDesktop = {
      getBackendConfig: () => cfgPromise,
      openAuthWindow: async () => {},
      openColabWeb: async () => {},
      openExternalUrl: () => {},
    };

    const { result } = renderHook(() => useDemo(), {
      wrapper: ({ children }) => <DemoProvider>{children}</DemoProvider>,
    });

    // Capture createTerminal BEFORE backend config finishes loading (simulates Dockview cached closure)
    const earlyCreateTerminal = result.current.createTerminal;

    let beforeReady: TerminalInfo | null = null;
    await act(async () => {
      beforeReady = await earlyCreateTerminal('acc-1', 'exp-demo');
    });
    expect(beforeReady).toBeNull();
    expect(result.current.terminals).toEqual([]);

    // Now finish hydration and invoke the SAME early reference
    await act(async () => {
      resolveCfg({ apiBaseUrl: 'http://127.0.0.1:43210', token: 'tok' });
    });
    await waitFor(() => expect(result.current.isLiveMode).toBe(true));

    let afterReady: TerminalInfo | null = null;
    await act(async () => {
      afterReady = await earlyCreateTerminal('acc-1', 'exp-demo');
    });
    expect(afterReady).toMatchObject({ id: 'term-real-42' });
    expect(result.current.terminals.map((t) => t.id)).toEqual(['term-real-42']);
  });

  test('loads templates and deployments on connect and merges deployment_updated SSE events', async () => {
    const sseListeners = new Map<string, (evt: MessageEvent) => void>();
    const serverTemplate: AppTemplate = {
      schemaVersion: 1,
      id: 'comfyui',
      name: 'ComfyUI',
      builtin: true,
      snapshot: { enabled: true },
      lifecycle: { runMode: 'service', startScript: 'python main.py' },
    };
    const initialDeploy: DeploymentInfo = {
      deployId: 'dep-live-1',
      accountId: 'acc-1',
      sessionName: 'gpu-box',
      templateId: 'comfyui',
      templateName: 'ComfyUI',
      runMode: 'service',
      phase: 'installing',
      status: 'installing',
      snapshotEnabled: true,
      forwardedPorts: [],
      updatedAt: '2027-01-01T00:00:00Z',
    };

    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.endsWith('/api/health')) return jsonResp({ ok: true });
      if (url.endsWith('/api/accounts')) {
        return jsonResp([{ id: 'acc-1', email: 'dev@gmail.com', displayName: 'Dev' }]);
      }
      if (url.endsWith('/api/accounts/acc-1/sessions')) {
        return jsonResp([
          {
            name: 'gpu-box',
            accountId: 'acc-1',
            accelerator: 'L4',
            highMem: false,
            status: 'running',
            driveMounted: true,
            mountPath: '/content/drive',
            uptimeMinutes: 1,
            webUrl: 'https://colab.research.google.com/notebooks/empty.ipynb',
          },
        ]);
      }
      if (url.includes('/api/accounts/acc-1/usage')) {
        return jsonResp({
          paidComputeUnitsBalance: 100,
          consumptionRateHourly: 4.82,
          assignmentsCount: 1,
          fetchedAt: new Date().toISOString(),
        });
      }
      if (url.endsWith('/api/settings')) {
        return jsonResp({
          proxyUrl: '',
          colabBinaryPath: '',
          defaultMountPath: '/content/drive',
          autoForwardPorts: false,
          authBrowserMode: 'chrome',
        });
      }
      if (url.endsWith('/api/browser-import/profiles')) return jsonResp([]);
      if (url.endsWith('/api/terminals')) return jsonResp([]);
      if (url.endsWith('/api/templates')) return jsonResp([serverTemplate]);
      if (url.endsWith('/api/deployments') && method === 'GET') return jsonResp([initialDeploy]);
      if (url.includes('/api/accounts/acc-1/sessions/gpu-box/files')) return jsonResp([]);
      if (url.endsWith('/api/accounts/acc-1/sessions/gpu-box/ports')) return jsonResp({ forwards: [], detected: [] });
      if (url.endsWith('/api/accounts/acc-1/sessions') && method === 'POST') {
        return jsonResp({
          name: 'new-sess',
          accountId: 'acc-1',
          accelerator: 'L4',
          highMem: false,
          status: 'running',
          driveMounted: false,
          mountPath: '/content/drive',
          uptimeMinutes: 0,
          webUrl: 'https://colab.research.google.com/notebooks/empty.ipynb',
        }, 201);
      }
      return jsonResp({});
    });

    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('EventSource', class {
      addEventListener(name: string, cb: (evt: MessageEvent) => void) {
        sseListeners.set(name, cb);
      }
      close() {}
    });
    vi.stubGlobal('WebSocket', class {
      onmessage = null;
      close() {}
    });
    (window as { colabDesktop?: unknown }).colabDesktop = {
      getBackendConfig: async () => ({ apiBaseUrl: 'http://127.0.0.1:43210', token: 'tok' }),
      openAuthWindow: async () => {},
      openColabWeb: async () => {},
      openExternalUrl: () => {},
    };

    const { result } = renderHook(() => useDemo(), {
      wrapper: ({ children }) => <DemoProvider>{children}</DemoProvider>,
    });

    await waitFor(() => {
      expect(result.current.isLiveMode).toBe(true);
      expect(result.current.templates.map((t) => t.id)).toEqual(['comfyui']);
      expect(result.current.deployments.map((d) => d.deployId)).toEqual(['dep-live-1']);
    });

    const updatedDeploy: DeploymentInfo = {
      ...initialDeploy,
      phase: 'running',
      status: 'running',
      forwardedPorts: [
        {
          id: 'fwd-8188',
          remotePort: 8188,
          localPort: 8188,
          bindAddress: '127.0.0.1',
          label: 'ComfyUI',
          protocol: 'http',
          localUrl: 'http://127.0.0.1:8188',
          owned: true,
        },
      ],
      updatedAt: '2027-01-01T00:01:00Z',
    };

    act(() => {
      sseListeners.get('deployment_updated')?.({ data: JSON.stringify(updatedDeploy) } as MessageEvent);
    });

    await waitFor(() => {
      expect(result.current.deployments[0].status).toBe('running');
      expect(result.current.deployments[0].forwardedPorts[0].remotePort).toBe(8188);
    });

    const newDeploy: DeploymentInfo = {
      ...updatedDeploy,
      deployId: 'dep-live-2',
      phase: 'pending',
      status: 'pending',
      forwardedPorts: [],
    };
    act(() => {
      sseListeners.get('deployment_updated')?.({ data: JSON.stringify(newDeploy) } as MessageEvent);
    });

    await waitFor(() => {
      expect(result.current.deployments.map((d) => d.deployId)).toContain('dep-live-2');
    });
  });
});

describe('DemoProvider standalone mock templates & deployments', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test('seeds comfyui template, creates session returning SessionInfo, progresses deployment to running with port 8188, saves snapshot, and cancels', async () => {
    vi.useFakeTimers();

    const { result } = renderHook(() => useDemo(), {
      wrapper: ({ children }) => <DemoProvider>{children}</DemoProvider>,
    });

    expect(result.current.isLiveMode).toBe(false);
    expect(result.current.templates.some((t) => t.id === 'comfyui')).toBe(true);

    let createdSession: SessionInfo | null = null;
    await act(async () => {
      createdSession = await result.current.createSession('acc-alice', 'comfyui-test', 'L4', false);
    });
    expect(createdSession).toMatchObject({
      accountId: 'acc-alice',
      name: 'comfyui-test',
      accelerator: 'L4',
      highMem: false,
    });

    let dep: DeploymentInfo | null = null;
    await act(async () => {
      dep = await result.current.deployTemplate('acc-alice', 'comfyui-test', {
        templateId: 'comfyui',
        params: { EXTRA_ARGS: '--preview-method auto', HF_TOKEN: 'hf_supersecret123' },
      });
    });
    expect(dep).not.toBeNull();
    const deployId = dep!.deployId;
    expect(dep!.params?.HF_TOKEN).toBeUndefined();
    expect(result.current.deployments.some((d) => d.deployId === deployId)).toBe(true);

    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });

    const runningDep = result.current.deployments.find((d) => d.deployId === deployId);
    expect(runningDep?.status).toBe('running');
    expect(runningDep?.forwardedPorts.some((p) => p.remotePort === 8188)).toBe(true);
    expect(result.current.forwards.some((f) => f.accountId === 'acc-alice' && f.sessionName === 'comfyui-test' && f.remotePort === 8188)).toBe(true);

    const logsBeforeSnap = result.current.getMockDeployLogs(deployId);
    expect(logsBeforeSnap.length).toBeGreaterThan(0);
    expect(logsBeforeSnap.join('\n')).not.toContain('hf_supersecret123');

    await act(async () => {
      await result.current.saveDeploymentSnapshot(deployId);
    });
    const logsAfterSnap = result.current.getMockDeployLogs(deployId);
    expect(logsAfterSnap.length).toBeGreaterThan(logsBeforeSnap.length);
    expect(logsAfterSnap.slice(logsBeforeSnap.length).join('\n').toLowerCase()).toContain('snapshot');

    await act(async () => {
      await result.current.cancelDeployment(deployId);
    });
    const stoppedDep = result.current.deployments.find((d) => d.deployId === deployId);
    expect(['canceled', 'stopped']).toContain(stoppedDep?.status);
    expect(result.current.forwards.some((f) => f.accountId === 'acc-alice' && f.sessionName === 'comfyui-test' && f.remotePort === 8188)).toBe(false);
  });

  test('canceling an in-progress mock deployment sets status to canceled and stops progression', async () => {
    vi.useFakeTimers();

    const { result } = renderHook(() => useDemo(), {
      wrapper: ({ children }) => <DemoProvider>{children}</DemoProvider>,
    });

    let dep: DeploymentInfo | null = null;
    await act(async () => {
      dep = await result.current.deployTemplate('acc-alice', 'train-a100', {
        templateId: 'comfyui',
      });
    });
    expect(dep).not.toBeNull();
    const deployId = dep!.deployId;

    await act(async () => {
      await result.current.cancelDeployment(deployId);
      vi.advanceTimersByTime(10_000);
    });

    const canceledDep = result.current.deployments.find((d) => d.deployId === deployId);
    expect(canceledDep?.status).toBe('canceled');
  });
});

describe('DemoProvider last-exit snapshot & progressive hydration', () => {
  const CACHED_SETTINGS: AppSettings = {
    proxyUrl: 'http://127.0.0.1:7890',
    colabBinaryPath: '/usr/local/bin/colab',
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
    terminalFontSize: 13,
    showWelcomePage: false,
    language: 'system',
  };

  const CACHED_SESSION: SessionInfo = {
    name: 'cached-gpu',
    accountId: 'acc-1',
    accelerator: 'A100',
    highMem: true,
    status: 'running',
    driveMounted: true,
    mountPath: '/content/drive',
    uptimeMinutes: 42,
    webUrl: 'https://colab.research.google.com/notebooks/empty.ipynb',
  };

  const CACHED_ACCOUNT: Account = {
    id: 'acc-1',
    email: 'cached@gmail.com',
    displayName: 'Cached User',
    initials: 'CU',
    avatarColor: '#f59e0b',
    usage: {
      paidComputeUnitsBalance: 88.5,
      consumptionRateHourly: 11.77,
      assignmentsCount: 1,
      fetchedAt: '2027-01-01T00:00:00.000Z',
    },
    sessions: [CACHED_SESSION],
  };

  const CACHED_TELEMETRY: TelemetrySnapshot = {
    cpuPercent: 31,
    memUsedGB: 14.2,
    memTotalGB: 83.5,
    gpuAvailable: true,
    gpuName: 'NVIDIA A100-SXM4-40GB',
    gpuUtilPercent: 55,
    gpuMemUsedMB: 12000,
    gpuMemTotalMB: 40960,
    diskUsedGB: 22.1,
    diskTotalGB: 166.8,
    colabTxKBps: 500,
    colabRxKBps: 1200,
    colabOnline: true,
    colabLatencyMs: 28,
    proxyActive: true,
  };

  function seedSnapshot() {
    saveLastStateSnapshot({
      accounts: [CACHED_ACCOUNT],
      activeAccountId: 'acc-1',
      activeSessionName: 'cached-gpu',
      settings: CACHED_SETTINGS,
      forwards: [
        {
          id: 'fwd-cached',
          accountId: 'acc-1',
          sessionName: 'cached-gpu',
          remotePort: 8188,
          localPort: 8188,
          bindAddress: '127.0.0.1',
          label: 'ComfyUI',
          status: 'active',
        },
      ],
      detectedBySession: {
        'acc-1::cached-gpu': [{ port: 8188, process: 'python', protocol: 'tcp', source: 'ss' }],
      },
      filesBySession: {
        'acc-1::cached-gpu': [{ name: 'train.py', path: '/content/train.py', type: 'file', size: 1024 }],
      },
      telemetry: CACHED_TELEMETRY,
      templates: [],
      deployments: [],
    });
  }

  test('restores cached snapshot immediately before backend connects', () => {
    seedSnapshot();
    const neverResolves = new Promise<{ apiBaseUrl: string; token: string }>(() => {});
    (window as { colabDesktop?: unknown }).colabDesktop = {
      getBackendConfig: () => neverResolves,
      openAuthWindow: async () => {},
      openColabWeb: async () => {},
      openExternalUrl: () => {},
    };

    const { result } = renderHook(() => useDemo(), {
      wrapper: ({ children }) => <DemoProvider>{children}</DemoProvider>,
    });

    expect(result.current.isDesktopMode).toBe(true);
    expect(result.current.isLiveMode).toBe(false);
    expect(result.current.isSyncing).toBe(true);
    expect(result.current.hasCachedSettings).toBe(true);
    expect(result.current.accounts).toHaveLength(1);
    expect(result.current.accounts[0].usage.paidComputeUnitsBalance).toBe(88.5);
    expect(result.current.activeAccountId).toBe('acc-1');
    expect(result.current.activeSessionName).toBe('cached-gpu');
    expect(result.current.settings.showWelcomePage).toBe(false);
    expect(result.current.telemetry.gpuName).toBe('NVIDIA A100-SXM4-40GB');
    expect(result.current.forwards.map((f) => f.id)).toEqual(['fwd-cached']);
    expect(result.current.fileTree.map((f) => f.name)).toEqual(['train.py']);
  });

  test('progressive two-phase hydration preserves cached state while slow endpoints resolve', async () => {
    seedSnapshot();

    let resolveUsage!: (u: UsageInfo) => void;
    let resolveSessions!: (s: SessionInfo[]) => void;
    const usagePromise = new Promise<UsageInfo>((r) => {
      resolveUsage = r;
    });
    const sessionsPromise = new Promise<SessionInfo[]>((r) => {
      resolveSessions = r;
    });

    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.endsWith('/api/health')) return jsonResp({ ok: true });
      if (url.endsWith('/api/accounts')) {
        return jsonResp([{ id: 'acc-1', email: 'cached@gmail.com', displayName: 'Cached User' }]);
      }
      if (url.endsWith('/api/settings')) return jsonResp(CACHED_SETTINGS);
      if (url.endsWith('/api/browser-import/profiles')) return new Promise(() => {});
      if (url.endsWith('/api/terminals')) return jsonResp([]);
      if (url.endsWith('/api/templates')) return jsonResp([]);
      if (url.endsWith('/api/deployments')) return jsonResp([]);
      if (url.includes('/api/accounts/acc-1/usage')) {
        return usagePromise.then((u) => ({ ok: true, status: 200, json: async () => u }));
      }
      if (url.endsWith('/api/accounts/acc-1/sessions')) {
        return sessionsPromise.then((s) => ({ ok: true, status: 200, json: async () => s }));
      }
      if (url.includes('/files')) return jsonResp([]);
      if (url.includes('/ports')) return jsonResp({ forwards: [], detected: [] });
      return jsonResp({});
    });

    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('EventSource', class {
      addEventListener() {}
      close() {}
    });
    vi.stubGlobal('WebSocket', class {
      onmessage = null;
      close() {}
    });
    (window as { colabDesktop?: unknown }).colabDesktop = {
      getBackendConfig: async () => ({ apiBaseUrl: 'http://127.0.0.1:43210', token: 'tok' }),
      openAuthWindow: async () => {},
      openColabWeb: async () => {},
      openExternalUrl: () => {},
    };

    const { result } = renderHook(() => useDemo(), {
      wrapper: ({ children }) => <DemoProvider>{children}</DemoProvider>,
    });

    // Phase 1 completes immediately without waiting for browser profiles, usage, or sessions
    await waitFor(() => {
      expect(result.current.isLiveMode).toBe(true);
      expect(result.current.settingsLoaded).toBe(true);
    });
    expect(result.current.isSyncing).toBe(true);
    expect(result.current.accounts[0].usage.paidComputeUnitsBalance).toBe(88.5);
    expect(result.current.accounts[0].sessions.map((s) => s.name)).toEqual(['cached-gpu']);

    // Resolve usage independently
    await act(async () => {
      resolveUsage({
        paidComputeUnitsBalance: 77.25,
        consumptionRateHourly: 11.77,
        assignmentsCount: 1,
        fetchedAt: new Date().toISOString(),
      });
    });
    await waitFor(() => {
      expect(result.current.accounts[0].usage.paidComputeUnitsBalance).toBe(77.25);
    });
    expect(result.current.isSyncing).toBe(true);

    // Resolve sessions independently
    await act(async () => {
      resolveSessions([
        { ...CACHED_SESSION, name: 'live-gpu' },
      ]);
    });
    await waitFor(() => {
      expect(result.current.accounts[0].sessions.map((s) => s.name)).toEqual(['live-gpu']);
      expect(result.current.activeSessionName).toBe('live-gpu');
      expect(result.current.isSyncing).toBe(false);
    });
  });

  test('preserves cached usage and sessions on transient backend errors and excludes stopped sessions on flush', async () => {
    seedSnapshot();

    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.endsWith('/api/health')) return jsonResp({ ok: true });
      if (url.endsWith('/api/accounts')) {
        return jsonResp([{ id: 'acc-1', email: 'cached@gmail.com', displayName: 'Cached User' }]);
      }
      if (url.endsWith('/api/settings')) return jsonResp(CACHED_SETTINGS);
      if (url.endsWith('/api/browser-import/profiles')) return jsonResp([]);
      if (url.endsWith('/api/terminals')) return jsonResp([]);
      if (url.endsWith('/api/templates')) return jsonResp([]);
      if (url.endsWith('/api/deployments')) return jsonResp([]);
      if (url.includes('/api/accounts/acc-1/usage')) return jsonResp({ error: 'timeout' }, 502);
      if (url.endsWith('/api/accounts/acc-1/sessions')) return jsonResp({ error: 'offline' }, 500);
      if (url.includes('/files')) return jsonResp([]);
      if (url.includes('/ports')) return jsonResp({ forwards: [], detected: [] });
      return jsonResp({});
    });

    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('EventSource', class {
      addEventListener() {}
      close() {}
    });
    vi.stubGlobal('WebSocket', class {
      onmessage = null;
      close() {}
    });
    (window as { colabDesktop?: unknown }).colabDesktop = {
      getBackendConfig: async () => ({ apiBaseUrl: 'http://127.0.0.1:43210', token: 'tok' }),
      openAuthWindow: async () => {},
      openColabWeb: async () => {},
      openExternalUrl: () => {},
    };

    const { result } = renderHook(() => useDemo(), {
      wrapper: ({ children }) => <DemoProvider>{children}</DemoProvider>,
    });

    await waitFor(() => {
      expect(result.current.isLiveMode).toBe(true);
      expect(result.current.isSyncing).toBe(false);
    });
    expect(result.current.accounts[0].usage.paidComputeUnitsBalance).toBe(88.5);
    expect(result.current.accounts[0].sessions.map((s) => s.name)).toEqual(['cached-gpu']);

    act(() => {
      result.current.flushPersistedState({
        excludeSessions: [{ accountId: 'acc-1', sessionName: 'cached-gpu' }],
      });
    });

    const persisted = loadLastStateSnapshot();
    expect(persisted).not.toBeNull();
    expect(persisted!.accounts[0].sessions).toEqual([]);
    expect(persisted!.activeSessionName).toBe('');
  });
});
