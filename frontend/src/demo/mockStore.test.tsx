import { afterEach, describe, expect, test, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { DemoProvider, useDemo } from './mockStore';
import type { FileEntry, ForwardRule, SessionInfo, TerminalInfo } from '../api/types';

function jsonResp(data: unknown, status = 200) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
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
});
