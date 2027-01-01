import { app, ipcMain, type BrowserWindow } from 'electron';
import { autoUpdater } from 'electron-updater';

function formatReleaseNotes(
  notes: string | Array<{ version: string; note: string | null }> | null | undefined,
): string {
  if (!notes) return '';
  if (typeof notes === 'string') return notes;
  return notes
    .map((item) => item.note ?? '')
    .filter(Boolean)
    .join('\n');
}

export function setupAutoUpdater(
  getWindow: () => BrowserWindow | null,
  onBeforeInstall: () => Promise<void>,
): () => void {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  let downloading = false;

  const send = (payload: unknown) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('colab:update-status', payload);
    }
  };

  autoUpdater.on('update-available', (info) => {
    send({
      state: 'available',
      version: info.version,
      releaseName: info.releaseName ?? '',
      releaseNotes: formatReleaseNotes(info.releaseNotes),
      releaseDate: info.releaseDate ?? '',
    });
  });

  autoUpdater.on('update-not-available', (info) => {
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
    if (!downloading) return;
    downloading = false;
    send({ state: 'error', message: err?.message ?? String(err) });
  });

  ipcMain.handle('colab:update-check', async () => {
    try {
      await autoUpdater.checkForUpdates();
      return true;
    } catch {
      return false;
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
    await onBeforeInstall();
    autoUpdater.quitAndInstall(false, true);
    return true;
  });

  const checkForUpdates = () => {
    if (!app.isPackaged && process.env.COLAB_GUI_FORCE_UPDATE_CHECK !== '1') return;
    void autoUpdater.checkForUpdates().catch(() => {});
  };

  const startupTimer = setTimeout(checkForUpdates, 2500);
  const interval = setInterval(checkForUpdates, 6 * 60 * 60 * 1000);
  interval.unref?.();

  return () => {
    clearTimeout(startupTimer);
    clearInterval(interval);
  };
}
