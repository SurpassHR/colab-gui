import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApiClient } from './client';
import type { AppTemplate, DeploymentInfo } from './types';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ApiClient', () => {
  test('attaches X-Colab-GUI-Token header and WS query token', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = new ApiClient({ apiBaseUrl: 'http://127.0.0.1:18765', token: 'tok-xyz' });
    await client.getSettings();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(headers.get('X-Colab-GUI-Token')).toBe('tok-xyz');

    expect(client.buildWsUrl('/api/ws/telemetry', { accountId: 'acc-1' })).toBe(
      'ws://127.0.0.1:18765/api/ws/telemetry?accountId=acc-1&token=tok-xyz',
    );
  });

  test('calls template and deployment endpoints with expected URLs, methods, and bodies', async () => {
    const mockTemplate: AppTemplate = {
      schemaVersion: 1,
      id: 'comfyui',
      name: 'ComfyUI',
      lifecycle: { startScript: 'echo start' },
    };
    const mockDeployment: DeploymentInfo = {
      deployId: 'dep-1',
      accountId: 'acc-1',
      sessionName: 'sess-1',
      templateId: 'comfyui',
      templateName: 'ComfyUI',
      runMode: 'service',
      phase: 'pending',
      status: 'pending',
      snapshotEnabled: true,
      forwardedPorts: [],
      updatedAt: '2027-01-01T00:00:00Z',
    };

    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.endsWith('/api/templates')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => [mockTemplate] });
      }
      if (url.endsWith('/api/templates/schema')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ version: 1 }) });
      }
      if (url.includes('/api/templates/comfyui')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => mockTemplate });
      }
      if (url.endsWith('/cancel')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
      }
      if (url.endsWith('/snapshot')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => mockDeployment });
      }
      if (url.endsWith('/deploy')) {
        return Promise.resolve({ ok: true, status: 202, json: async () => mockDeployment });
      }
      if (url.includes('/api/deployments/dep-1')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ ...mockDeployment, logs: 'hello\n', nextLogOffset: 6 }),
        });
      }
      if (url.includes('/api/deployments')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => [mockDeployment] });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = new ApiClient({ apiBaseUrl: 'http://127.0.0.1:18765', token: 'tok-xyz' });

    const schema = await client.getTemplateSchema();
    expect(schema).toEqual({ version: 1 });
    expect(fetchMock).toHaveBeenLastCalledWith(
      'http://127.0.0.1:18765/api/templates/schema',
      expect.objectContaining({}),
    );

    const list = await client.listTemplates();
    expect(list).toEqual([mockTemplate]);
    expect(fetchMock).toHaveBeenLastCalledWith(
      'http://127.0.0.1:18765/api/templates',
      expect.objectContaining({}),
    );

    await client.getTemplate('comfyui');
    expect(fetchMock).toHaveBeenLastCalledWith(
      'http://127.0.0.1:18765/api/templates/comfyui',
      expect.objectContaining({}),
    );

    await client.upsertTemplate(mockTemplate);
    expect(fetchMock).toHaveBeenLastCalledWith(
      'http://127.0.0.1:18765/api/templates/comfyui',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify(mockTemplate),
      }),
    );

    await client.deleteTemplate('comfyui');
    expect(fetchMock).toHaveBeenLastCalledWith(
      'http://127.0.0.1:18765/api/templates/comfyui',
      expect.objectContaining({ method: 'DELETE' }),
    );

    const deployReq = {
      templateId: 'comfyui',
      params: { EXTRA_ARGS: '--lowvram' },
      skipSnapshot: true,
      replaceExisting: true,
    };
    const dep = await client.deployTemplate('acc-1', 'sess-1', deployReq);
    expect(dep.deployId).toBe('dep-1');
    expect(fetchMock).toHaveBeenLastCalledWith(
      'http://127.0.0.1:18765/api/accounts/acc-1/sessions/sess-1/deploy',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(deployReq),
      }),
    );

    await client.listDeployments('acc-1', 'sess-1');
    expect(fetchMock).toHaveBeenLastCalledWith(
      'http://127.0.0.1:18765/api/deployments?accountId=acc-1&sessionName=sess-1',
      expect.objectContaining({}),
    );

    const detail = await client.getDeployment('dep-1', 12, 4096);
    expect(detail.logs).toBe('hello\n');
    expect(fetchMock).toHaveBeenLastCalledWith(
      'http://127.0.0.1:18765/api/deployments/dep-1?logOffset=12&maxLogBytes=4096',
      expect.objectContaining({}),
    );

    await client.cancelDeployment('dep-1');
    expect(fetchMock).toHaveBeenLastCalledWith(
      'http://127.0.0.1:18765/api/deployments/dep-1/cancel',
      expect.objectContaining({ method: 'POST' }),
    );

    await client.saveDeploymentSnapshot('dep-1');
    expect(fetchMock).toHaveBeenLastCalledWith(
      'http://127.0.0.1:18765/api/deployments/dep-1/snapshot',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  test('subscribeEvents dispatches deployment_updated SSE events', () => {
    const listeners = new Map<string, (evt: MessageEvent) => void>();
    vi.stubGlobal(
      'EventSource',
      class {
        addEventListener(name: string, cb: (evt: MessageEvent) => void) {
          listeners.set(name, cb);
        }
        close() {}
      },
    );

    const client = new ApiClient({ apiBaseUrl: 'http://127.0.0.1:18765', token: 'tok-xyz' });
    const received: Array<{ type: string; data: unknown }> = [];
    const unsubscribe = client.subscribeEvents((type, data) => received.push({ type, data }));

    expect(listeners.has('deployment_updated')).toBe(true);
    const payload = { deployId: 'dep-9', status: 'running', phase: 'running' };
    listeners.get('deployment_updated')!({ data: JSON.stringify(payload) } as MessageEvent);

    expect(received).toEqual([{ type: 'deployment_updated', data: payload }]);
    unsubscribe();
  });
});
