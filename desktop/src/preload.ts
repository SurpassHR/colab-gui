import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('colabDesktop', {
  isDesktop: true,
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
});
