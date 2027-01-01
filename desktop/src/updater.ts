import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { app, ipcMain, type BrowserWindow } from 'electron';
import { autoUpdater } from 'electron-updater';

const GITHUB_RELEASES_BASE = 'https://github.com/SurpassHR/colab-gui/releases';
const AUTO_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const FOCUS_CHECK_COOLDOWN_MS = 10 * 60 * 1000;

export function buildReleaseUrl(version: string): string {
  const trimmed = version.trim();
  if (!trimmed) return `${GITHUB_RELEASES_BASE}/latest`;
  const tag = trimmed.startsWith('v') ? trimmed : `v${trimmed}`;
  return `${GITHUB_RELEASES_BASE}/tag/${tag}`;
}

export function hasMacDeveloperIdSignature(codesignOutput: string): boolean {
  if (/^Signature=adhoc$/m.test(codesignOutput)) return false;
  return /^TeamIdentifier=(?!not set\b)\S+/m.test(codesignOutput);
}

let cachedCanAutoInstall: boolean | null = null;

function detectCanAutoInstall(): boolean {
  if (cachedCanAutoInstall !== null) return cachedCanAutoInstall;
  if (process.platform !== 'darwin') {
    cachedCanAutoInstall = true;
    return true;
  }
  if (!app.isPackaged) {
    cachedCanAutoInstall = false;
    return false;
  }
  try {
    const appBundlePath = path.resolve(process.execPath, '../../..');
    const res = spawnSync('codesign', ['-dv', appBundlePath], { encoding: 'utf8' });
    cachedCanAutoInstall = res.status === 0 && hasMacDeveloperIdSignature(res.stderr ?? '');
  } catch {
    cachedCanAutoInstall = false;
  }
  return cachedCanAutoInstall;
}

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|nbsp|lt|gt|quot|apos|amp);/gi, (match, entity) => {
    const key = String(entity).toLowerCase();
    if (key === 'nbsp') return ' ';
    if (key === 'lt') return '<';
    if (key === 'gt') return '>';
    if (key === 'quot') return '"';
    if (key === 'apos') return "'";
    if (key === 'amp') return '&';
    if (key.startsWith('#x')) {
      const code = Number.parseInt(key.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (key.startsWith('#')) {
      const code = Number.parseInt(key.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return match;
  });
}

function htmlToPlainText(raw: string): string {
  const withoutNoise = raw
    .replace(/\r\n/g, '\n')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

  const withBreaks = withoutNoise
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<\/li>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|ul|ol|blockquote|pre|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '');

  const decoded = decodeHtmlEntities(withBreaks);
  return decoded
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function formatReleaseNotes(
  notes: string | Array<{ version: string; note: string | null }> | null | undefined,
): string {
  if (!notes) return '';
  if (typeof notes === 'string') return htmlToPlainText(notes);
  return notes
    .map((item) => (item.note ? htmlToPlainText(item.note) : ''))
    .filter(Boolean)
    .join('\n\n');
}

export function setupAutoUpdater(
  getWindow: () => BrowserWindow | null,
  onBeforeInstall: () => Promise<void>,
): () => void {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  let downloading = false;
  let installing = false;
  let checking = false;
  let lastCheckAt = 0;
  let latestAvailableVersion: string | null = null;
  let foundVersionInCurrentCheck: string | null = null;

  const isUpdateCheckEnabled = () =>
    app.isPackaged || process.env.COLAB_GUI_FORCE_UPDATE_CHECK === '1';

  const send = (payload: unknown) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('colab:update-status', payload);
    }
  };

  autoUpdater.on('update-available', (info) => {
    latestAvailableVersion = info.version;
    foundVersionInCurrentCheck = info.version;
    send({
      state: 'available',
      version: info.version,
      releaseName: info.releaseName ?? '',
      releaseNotes: formatReleaseNotes(info.releaseNotes),
      releaseDate: info.releaseDate ?? '',
      canAutoInstall: detectCanAutoInstall(),
      releaseUrl: buildReleaseUrl(info.version),
    });
  });

  autoUpdater.on('update-not-available', (info) => {
    latestAvailableVersion = null;
    send({ state: 'not-available', version: info.version });
  });

  autoUpdater.on('download-progress', (progress) => {
    send({
      state: 'downloading',
      percent: Math.max(0, Math.min(100, Math.round(progress.percent))),
      transferred: progress.transferred,
      total: progress.total,
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    downloading = false;
    send({ state: 'downloaded', version: info.version });
  });

  autoUpdater.on('error', (err) => {
    if (!downloading && !installing) return;
    downloading = false;
    installing = false;
    send({ state: 'error', message: err?.message ?? String(err) });
  });

  ipcMain.handle('colab:get-app-version', () => app.getVersion());

  ipcMain.handle('colab:update-check', async () => {
    const currentVersion = app.getVersion();
    if (!isUpdateCheckEnabled()) {
      return { status: 'disabled', currentVersion };
    }
    if (checking) {
      return latestAvailableVersion
        ? { status: 'available', currentVersion, version: latestAvailableVersion }
        : { status: 'up-to-date', currentVersion };
    }
    checking = true;
    lastCheckAt = Date.now();
    foundVersionInCurrentCheck = null;
    try {
      await autoUpdater.checkForUpdates();
      if (foundVersionInCurrentCheck) {
        return { status: 'available', currentVersion, version: foundVersionInCurrentCheck };
      }
      return { status: 'up-to-date', currentVersion };
    } catch (err) {
      return {
        status: 'error',
        currentVersion,
        message: err instanceof Error ? err.message : String(err),
      };
    } finally {
      checking = false;
    }
  });

  ipcMain.handle('colab:update-download', async () => {
    try {
      downloading = true;
      await autoUpdater.downloadUpdate();
      return true;
    } catch (err) {
      downloading = false;
      send({ state: 'error', message: err instanceof Error ? err.message : String(err) });
      return false;
    }
  });

  ipcMain.handle('colab:update-install', async () => {
    installing = true;
    try {
      await onBeforeInstall();
      autoUpdater.quitAndInstall(false, true);
      return true;
    } catch (err) {
      installing = false;
      send({ state: 'error', message: err instanceof Error ? err.message : String(err) });
      return false;
    }
  });

  const runBackgroundCheck = async () => {
    if (!isUpdateCheckEnabled() || checking || downloading) return;
    checking = true;
    lastCheckAt = Date.now();
    try {
      await autoUpdater.checkForUpdates();
    } catch {
      // Ignore background check failures
    } finally {
      checking = false;
    }
  };

  const onWindowFocus = () => {
    if (Date.now() - lastCheckAt >= FOCUS_CHECK_COOLDOWN_MS) {
      void runBackgroundCheck();
    }
  };

  const startupTimer = setTimeout(() => {
    void runBackgroundCheck();
  }, 2500);
  const interval = setInterval(() => {
    void runBackgroundCheck();
  }, AUTO_CHECK_INTERVAL_MS);
  interval.unref?.();
  app.on('browser-window-focus', onWindowFocus);

  return () => {
    clearTimeout(startupTimer);
    clearInterval(interval);
    app.off('browser-window-focus', onWindowFocus);
  };
}
