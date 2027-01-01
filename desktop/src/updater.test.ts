import { afterEach, describe, expect, test, vi } from 'vitest';

const mocked = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  updaterEvents: new Map<string, (...args: unknown[]) => unknown>(),
  appOn: vi.fn(),
  appOff: vi.fn(),
}));

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getVersion: () => '1.1.2',
    on: mocked.appOn,
    off: mocked.appOff,
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      mocked.handlers.set(channel, handler);
    }),
  },
}));

vi.mock('electron-updater', () => ({
  autoUpdater: {
    autoDownload: false,
    autoInstallOnAppQuit: true,
    on: vi.fn((event: string, handler: (...args: unknown[]) => unknown) => {
      mocked.updaterEvents.set(event, handler);
    }),
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(),
    quitAndInstall: vi.fn(),
  },
}));

import {
  buildReleaseUrl,
  formatReleaseNotes,
  hasMacDeveloperIdSignature,
  setupAutoUpdater,
} from './updater';

afterEach(() => {
  mocked.handlers.clear();
  mocked.updaterEvents.clear();
  mocked.appOn.mockClear();
  mocked.appOff.mockClear();
});

describe('formatReleaseNotes', () => {
  test('converts GitHub Atom HTML changelog link to clean plain text', () => {
    const html =
      '<p><strong>Full Changelog</strong>: <a class="commit-link" href="https://github.com/SurpassHR/colab-gui/compare/v1.1.1...v1.1.2"><tt>v1.1.1...v1.1.2</tt></a></p>';
    expect(formatReleaseNotes(html)).toBe('Full Changelog: v1.1.1...v1.1.2');
  });

  test('formats headings, lists, breaks, and decodes entities without double-unescaping', () => {
    const html =
      '<h2>Changes</h2><ul><li>Fix &amp; improve<br/>line 2</li><li>Check &lt;tag&gt; &amp;lt;escaped&amp;gt; &#39;ok&#39; &quot;yes&quot;&nbsp;!</li></ul><script>alert(1)</script><style>.x{}</style>';
    expect(formatReleaseNotes(html)).toBe(
      'Changes\n- Fix & improve\nline 2\n- Check <tag> &lt;escaped&gt; \'ok\' "yes" !',
    );
  });

  test('handles array release notes and skips null entries', () => {
    expect(
      formatReleaseNotes([
        { version: '1.1.2', note: '<p>Item A</p>' },
        { version: '1.1.1', note: null },
        { version: '1.1.0', note: '<p>Item B</p>' },
      ]),
    ).toBe('Item A\n\nItem B');
  });

  test('returns empty string for null, undefined, or empty string', () => {
    expect(formatReleaseNotes(null)).toBe('');
    expect(formatReleaseNotes(undefined)).toBe('');
    expect(formatReleaseNotes('')).toBe('');
  });
});

describe('buildReleaseUrl', () => {
  test('normalizes version tags and falls back to latest when empty', () => {
    expect(buildReleaseUrl('1.1.2')).toBe(
      'https://github.com/SurpassHR/colab-gui/releases/tag/v1.1.2',
    );
    expect(buildReleaseUrl('v1.1.2')).toBe(
      'https://github.com/SurpassHR/colab-gui/releases/tag/v1.1.2',
    );
    expect(buildReleaseUrl('')).toBe('https://github.com/SurpassHR/colab-gui/releases/latest');
  });
});

describe('hasMacDeveloperIdSignature', () => {
  test('returns false for ad-hoc or unsigned output', () => {
    expect(hasMacDeveloperIdSignature('Signature=adhoc\nTeamIdentifier=not set\n')).toBe(false);
    expect(hasMacDeveloperIdSignature('')).toBe(false);
  });

  test('returns true for signed Developer ID output with team identifier', () => {
    const out =
      'Authority=Developer ID Application: Example Corp (ABCDE12345)\nTeamIdentifier=ABCDE12345\n';
    expect(hasMacDeveloperIdSignature(out)).toBe(true);
  });
});

describe('setupAutoUpdater', () => {
  test('registers and cleans up browser-window-focus listener and reports disabled when unpackaged', async () => {
    const dispose = setupAutoUpdater(() => null, async () => {});

    expect(mocked.appOn).toHaveBeenCalledWith('browser-window-focus', expect.any(Function));
    const checkHandler = mocked.handlers.get('colab:update-check');
    expect(checkHandler).toBeDefined();
    await expect(checkHandler!()).resolves.toEqual({
      status: 'disabled',
      currentVersion: '1.1.2',
    });

    const versionHandler = mocked.handlers.get('colab:get-app-version');
    expect(versionHandler!()).toBe('1.1.2');

    dispose();
    expect(mocked.appOff).toHaveBeenCalledWith('browser-window-focus', expect.any(Function));
  });

  test('forwards autoUpdater error emitted during install phase after update-downloaded', async () => {
    const send = vi.fn();
    const fakeWindow = {
      isDestroyed: () => false,
      webContents: { send },
    };

    const dispose = setupAutoUpdater(() => fakeWindow as never, async () => {});

    mocked.updaterEvents.get('update-downloaded')?.({ version: '1.1.2' });
    const installHandler = mocked.handlers.get('colab:update-install');
    await expect(installHandler!()).resolves.toBe(true);

    mocked.updaterEvents.get('error')?.(new Error('Code signature invalid'));
    expect(send).toHaveBeenCalledWith('colab:update-status', {
      state: 'error',
      message: 'Code signature invalid',
    });

    dispose();
  });
});
