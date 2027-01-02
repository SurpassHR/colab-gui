import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('colabDesktop', {
  isDesktop: true,
  platform: process.platform,
  getBackendConfig: () => ipcRenderer.invoke('colab:get-backend-config'),
  openAuthWindow: (opts: {
    accountId: string;
    url: string;
    mode?: 'electron' | 'chrome';
    browser?: string;
    profileDirectory?: string;
  }) => ipcRenderer.invoke('colab:open-auth-window', opts),
  openColabWeb: (
    accountId: string,
    url: string,
    browser?: string,
    profileDirectory?: string,
  ) => ipcRenderer.invoke('colab:open-colab-web', { accountId, url, browser, profileDirectory }),
  injectBrowserCookies: (accountId: string, cookies: unknown[]) =>
    ipcRenderer.invoke('colab:inject-browser-cookies', { accountId, cookies }),
  openExternalUrl: (url: string) => ipcRenderer.invoke('colab:open-external-url', url),
  windowControl: (action: 'minimize' | 'toggle-maximize' | 'close') =>
    ipcRenderer.invoke('colab:window-control', action),
  onCloseActiveTab: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('colab:close-active-tab', listener);
    return () => ipcRenderer.removeListener('colab:close-active-tab', listener);
  },
  onQuitRequested: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('colab:quit-requested', listener);
    return () => ipcRenderer.removeListener('colab:quit-requested', listener);
  },
  confirmQuit: () => ipcRenderer.invoke('colab:confirm-quit'),
  cancelQuit: () => ipcRenderer.invoke('colab:cancel-quit'),
  onUpdateStatus: (callback: (status: unknown) => void) => {
    const listener = (_event: unknown, status: unknown) => callback(status);
    ipcRenderer.on('colab:update-status', listener);
    return () => ipcRenderer.removeListener('colab:update-status', listener);
  },
  listLocalFonts: () => ipcRenderer.invoke('colab:list-local-fonts'),
  openSettingsWindow: () => ipcRenderer.invoke('colab:open-settings-window'),
  openFileWindow: (opts: {
    accountId: string;
    sessionName: string;
    entry: { name: string; path: string; type?: string; size?: number; modifiedAt?: string };
  }) => ipcRenderer.invoke('colab:open-file-window', opts),
  openTemplateWindow: (opts: { templateId: string; name?: string }) =>
    ipcRenderer.invoke('colab:open-template-window', opts),
  notifySettingsUpdated: (nextSettings: unknown) =>
    ipcRenderer.invoke('colab:settings-updated', nextSettings),
  onSettingsUpdated: (callback: (nextSettings: unknown) => void) => {
    const listener = (_event: unknown, nextSettings: unknown) => callback(nextSettings);
    ipcRenderer.on('colab:settings-updated', listener);
    return () => ipcRenderer.removeListener('colab:settings-updated', listener);
  },
  getAppVersion: () => ipcRenderer.invoke('colab:get-app-version'),
  getHomeDir: () => ipcRenderer.invoke('colab:fs-home'),
  listLocalDir: (dirPath: string) => ipcRenderer.invoke('colab:fs-list', dirPath),
  readLocalFile: (filePath: string) => ipcRenderer.invoke('colab:fs-read-file', filePath),
  saveLocalFile: (opts: { targetDir: string; fileName: string; bytes: Uint8Array }) =>
    ipcRenderer.invoke('colab:fs-save-file', opts),
  checkForUpdates: () => ipcRenderer.invoke('colab:update-check'),
  downloadUpdate: () => ipcRenderer.invoke('colab:update-download'),
  installUpdate: () => ipcRenderer.invoke('colab:update-install'),
});
