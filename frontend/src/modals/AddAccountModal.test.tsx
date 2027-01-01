import { beforeAll, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DemoProvider } from '../demo/mockStore';
import { AddAccountModal } from './AddAccountModal';

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});

describe('AddAccountModal', () => {
  test('launches Chrome with selected profileDirectory and reveals authorization code input', async () => {
    const startAuthMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        draftId: 'acc-test-1',
        authUrl: 'https://accounts.google.com/o/oauth2/auth?test=1',
      }),
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string) => {
        if (url.endsWith('/api/health')) {
          return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
        }
        if (url.endsWith('/api/accounts')) {
          return Promise.resolve({ ok: true, status: 200, json: async () => [] });
        }
        if (url.endsWith('/api/settings')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              proxyUrl: '',
              colabBinaryPath: '',
              defaultMountPath: '/content/drive',
              autoForwardPorts: false,
              authBrowserMode: 'chrome',
            }),
          });
        }
        if (url.endsWith('/api/terminals')) {
          return Promise.resolve({ ok: true, status: 200, json: async () => [] });
        }
        if (url.endsWith('/api/browser-import/profiles')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => [
              {
                id: 'prof-chrome-live',
                browser: 'chrome',
                profileName: 'Kevin',
                profileDirectory: 'Profile 1',
                emailHint: 'kev@gmail.com',
              },
            ],
          });
        }
        if (url.endsWith('/api/accounts/auth/start')) {
          return startAuthMock(url);
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
      }),
    );

    vi.stubGlobal('EventSource', class {
      addEventListener() {}
      close() {}
    });
    vi.stubGlobal('WebSocket', class {
      onmessage = null;
      close() {}
    });

    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    window.history.pushState({}, '', '/?api=http://127.0.0.1:18765&token=tok');

    render(
      <DemoProvider>
        <AddAccountModal open={true} onClose={() => {}} />
      </DemoProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Chrome 配置' }));
    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Kevin/ })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '打开 Chrome 获取授权码' }));

    await waitFor(() => {
      expect(startAuthMock).toHaveBeenCalledTimes(1);
      expect(screen.getByPlaceholderText('4/0A...')).toBeTruthy();
    });

    openSpy.mockRestore();
    vi.unstubAllGlobals();
  });
});
