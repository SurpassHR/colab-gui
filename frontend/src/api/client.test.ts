import { describe, expect, test, vi } from 'vitest';
import { ApiClient } from './client';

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
    vi.unstubAllGlobals();
  });
});
