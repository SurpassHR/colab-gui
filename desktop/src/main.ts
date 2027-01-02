import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, ipcMain, nativeImage, session, shell } from 'electron';
import {
  type CookieInput,
  isAllowedAuthUrl,
  launchChromeForAccount,
  sanitizeChromeUserAgent,
} from './authWindow';
import { type BackendHandle, startLocalBackend } from './backendManager';
import { resolveLanguage, translateDesktop, type UiLanguage } from './i18n';
import { setupAutoUpdater } from './updater';

// Enable native Wayland support on Linux (including Niri compositor)
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
  app.commandLine.appendSwitch('enable-features', 'UseOzonePlatform,WaylandWindowDecorations');
}

let backend: BackendHandle | null = null;
let backendPromise: Promise<BackendHandle> | null = null;
let mainWindow: BrowserWindow | null = null;
let settingsWindow: BrowserWindow | null = null;
const fileWindows = new Map<string, BrowserWindow>();
const templateWindows = new Map<string, BrowserWindow>();
let allowQuit = false;
let languageSetting: UiLanguage | 'system' = 'system';

function uiLanguage(): UiLanguage {
  return resolveLanguage(languageSetting === 'system' ? undefined : languageSetting, app.getLocale());
}

function dt(key: Parameters<typeof translateDesktop>[1]): string {
  return translateDesktop(uiLanguage(), key);
}
let quitPromptOpen = false;
const recentAuthLaunches = new Map<string, number>();

async function stopBackendIfStarted(): Promise<void> {
  if (backend) {
    const current = backend;
    backend = null;
    backendPromise = null;
    await current.stop();
    return;
  }
  if (backendPromise) {
    const pending = backendPromise;
    backendPromise = null;
    try {
      const handle = await Promise.race<BackendHandle | null>([
        pending.catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
      ]);
      if (handle) {
        backend = null;
        await handle.stop();
      }
    } catch {
      // Ignore startup errors during shutdown
    }
  }
}

function requestQuitPrompt() {
  if (quitPromptOpen) return;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  quitPromptOpen = true;
  mainWindow.webContents.send('colab:quit-requested');
}

function getAppIconPath(): string | undefined {
  const candidates =
    process.platform === 'darwin'
      ? [
          path.resolve(__dirname, '../assets/icon.png'),
          path.resolve(__dirname, '../assets/icon-256.png'),
        ]
      : [
          path.resolve(__dirname, '../assets/icon-512.png'),
          path.resolve(__dirname, '../assets/icon-256.png'),
          path.resolve(__dirname, '../assets/icon.png'),
        ];
  return candidates.find((p) => fs.existsSync(p));
}

function partitionForAccount(accountId: string): string {
  const safe = accountId.replace(/[^a-zA-Z0-9_-]/g, '');
  return `persist:account-${safe || 'default'}`;
}

async function openAccountBrowserWindow(
  accountId: string,
  targetUrl: string,
  captureOAuthCode: boolean,
): Promise<{ completed: boolean; authCode?: string }> {
  const sess = session.fromPartition(partitionForAccount(accountId));
  const cleanUA = sanitizeChromeUserAgent(sess.getUserAgent());
  sess.setUserAgent(cleanUA);

  return new Promise((resolve) => {
    const appIconPath = getAppIconPath();
    const win = new BrowserWindow({
      width: 560,
      height: 740,
      title: dt('authWindow.title'),
      backgroundColor: '#13161b',
      ...(appIconPath ? { icon: appIconPath } : {}),
      webPreferences: {
        session: sess,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    win.webContents.setUserAgent(cleanUA);

    let settled = false;
    const finish = (result: { completed: boolean; authCode?: string }) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    if (captureOAuthCode) {
      win.webContents.on('did-finish-load', async () => {
        const curUrl = win.webContents.getURL();
        if (!curUrl.startsWith('https://sdk.cloud.google.com/applicationdefaultauthcode.html')) {
          return;
        }
        try {
          const code = (await win.webContents.executeJavaScript(
            `(() => {
              const q = new URLSearchParams(window.location.search).get('code');
              if (q) return q;
              const el = document.querySelector('input[readonly], textarea, code, pre');
              return el ? (el.value || el.textContent || '').trim() : '';
            })()`,
          )) as string;
          if (code && code.length > 8) {
            finish({ completed: true, authCode: code.trim() });
            win.close();
          }
        } catch {
          // User can copy/paste manually
        }
      });
    }

    win.on('closed', () => finish({ completed: true }));
    void win.loadURL(targetUrl);
  });
}

function registerIPC() {
  ipcMain.handle('colab:get-backend-config', async () => {
    if (backend) {
      return { apiBaseUrl: backend.apiBaseUrl, token: backend.token };
    }
    if (backendPromise) {
      const handle = await backendPromise;
      return { apiBaseUrl: handle.apiBaseUrl, token: handle.token };
    }
    throw new Error('Backend not ready');
  });

  ipcMain.handle(
    'colab:open-auth-window',
    async (
      _evt,
      opts: {
        accountId: string;
        url: string;
        mode?: 'electron' | 'chrome';
        browser?: string;
        profileDirectory?: string;
      },
    ) => {
      if (!isAllowedAuthUrl(opts.url)) {
        throw new Error(`Disallowed auth URL: ${opts.url}`);
      }
      if (opts.mode !== 'electron') {
        const now = Date.now();
        for (const [key, launchedAt] of recentAuthLaunches) {
          if (now - launchedAt > 10000) recentAuthLaunches.delete(key);
        }
        const launchKey = `${opts.accountId}::${opts.url}`;
        if (recentAuthLaunches.has(launchKey)) {
          return { completed: true, usedFallback: true };
        }
        recentAuthLaunches.set(launchKey, now);
        const ok = launchChromeForAccount({
          accountId: opts.accountId,
          url: opts.url,
          browser: opts.browser,
          profileDirectory: opts.profileDirectory,
        });
        return { completed: ok, usedFallback: true };
      }
      const captureCode = opts.url.includes('applicationdefaultauthcode.html');
      return openAccountBrowserWindow(opts.accountId, opts.url, captureCode);
    },
  );

  ipcMain.handle(
    'colab:open-colab-web',
    async (
      _evt,
      opts: {
        accountId: string;
        url: string;
        browser?: string;
        profileDirectory?: string;
      },
    ) => {
      if (!isAllowedAuthUrl(opts.url)) {
        throw new Error(`Disallowed Colab URL: ${opts.url}`);
      }
      const launched = launchChromeForAccount({
        accountId: opts.accountId,
        url: opts.url,
        browser: opts.browser,
        profileDirectory: opts.profileDirectory,
      });
      if (!launched) {
        await shell.openExternal(opts.url);
      }
    },
  );

  ipcMain.handle(
    'colab:inject-browser-cookies',
    async (_evt, opts: { accountId: string; cookies: CookieInput[] }) => {
      const sess = session.fromPartition(partitionForAccount(opts.accountId));
      let imported = 0;
      for (const c of opts.cookies ?? []) {
        try {
          const isHostPrefixed = c.name.startsWith('__Host-');
          const details: Electron.CookiesSetDetails = {
            url: c.url,
            name: c.name,
            value: c.value,
            path: isHostPrefixed ? '/' : c.path || '/',
            secure: isHostPrefixed ? true : c.secure,
            httpOnly: c.httpOnly,
            expirationDate: c.expirationDate && c.expirationDate > 0 ? c.expirationDate : undefined,
          };
          if (!isHostPrefixed && c.domain) {
            details.domain = c.domain;
          }
          await sess.cookies.set(details);
          imported++;
        } catch {
          // Skip invalid cookies cleanly
        }
      }
      await sess.cookies.flushStore();
      return { imported };
    },
  );

  ipcMain.handle('colab:list-local-fonts', async (evt) => {
    try {
      const families = await evt.sender.executeJavaScript(
        `(async () => {
          if (typeof window.queryLocalFonts !== 'function') return [];
          try {
            const fonts = await window.queryLocalFonts();
            return [...new Set(fonts.map((f) => f.family))];
          } catch {
            return [];
          }
        })()`,
        true,
      );
      return Array.isArray(families) ? families.filter((f) => typeof f === 'string') : [];
    } catch {
      return [];
    }
  });

  ipcMain.handle('colab:open-external-url', async (_evt, rawUrl: string) => {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      await shell.openExternal(rawUrl);
    }
  });

  ipcMain.handle('colab:window-control', (evt, action: 'minimize' | 'toggle-maximize' | 'close') => {
    const win = BrowserWindow.fromWebContents(evt.sender);
    if (!win) return false;
    if (action === 'minimize') {
      win.minimize();
      return false;
    }
    if (action === 'toggle-maximize') {
      const wasMaximized = win.isMaximized();
      if (wasMaximized) win.unmaximize();
      else win.maximize();
      return !wasMaximized;
    }
    if (action === 'close') {
      win.close();
      return false;
    }
    return false;
  });

  ipcMain.handle('colab:confirm-quit', () => {
    allowQuit = true;
    quitPromptOpen = false;
    app.quit();
    return true;
  });

  ipcMain.handle('colab:cancel-quit', () => {
    quitPromptOpen = false;
    return false;
  });

  ipcMain.handle('colab:open-settings-window', async () => {
    await openSettingsWindow();
    return true;
  });

  ipcMain.handle(
    'colab:open-file-window',
    async (
      _evt,
      opts: {
        accountId: string;
        sessionName: string;
        entry: {
          name: string;
          path: string;
          type?: string;
          size?: number;
          modifiedAt?: string;
        };
      },
    ) => {
      await openFileWindow(opts);
      return true;
    },
  );

  ipcMain.handle(
    'colab:open-template-window',
    async (_evt, opts: { templateId: string; name?: string }) => {
      await openTemplateWindow(opts);
      return true;
    },
  );

  ipcMain.handle('colab:settings-updated', (_evt, nextSettings: unknown) => {
    if (nextSettings && typeof nextSettings === 'object') {
      const language = (nextSettings as { language?: unknown }).language;
      if (language === 'system' || language === 'zh-CN' || language === 'en-US') {
        languageSetting = language;
      }
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('colab:settings-updated', nextSettings);
    }
    return true;
  });

  ipcMain.handle('colab:fs-home', () => os.homedir());

  ipcMain.handle('colab:fs-list', async (_evt, rawDirPath: string) => {
    const dirPath = path.resolve(rawDirPath || os.homedir());
    const dirents = await fs.promises.readdir(dirPath, { withFileTypes: true });
    const entries = await Promise.all(
      dirents.map(async (dirent) => {
        const fullPath = path.join(dirPath, dirent.name);
        let isDir = dirent.isDirectory();
        let size = 0;
        let modifiedAt = '';
        try {
          const stat = await fs.promises.stat(fullPath);
          isDir = stat.isDirectory();
          size = isDir ? 0 : stat.size;
          const d = stat.mtime;
          const pad = (n: number) => String(n).padStart(2, '0');
          modifiedAt = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
        } catch {
          // Broken symlink or unreadable file; keep entry visible without crashing
        }
        return {
          name: dirent.name,
          path: fullPath,
          type: isDir ? ('directory' as const) : ('file' as const),
          size,
          modifiedAt,
        };
      }),
    );
    const parent = path.dirname(dirPath);
    return {
      path: dirPath,
      parent: parent !== dirPath ? parent : null,
      entries,
    };
  });

  ipcMain.handle('colab:fs-read-file', async (_evt, rawFilePath: string) => {
    const filePath = path.resolve(rawFilePath);
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) {
      throw new Error(dt('error.onlyRegularFile'));
    }
    const maxBytes = 200 * 1024 * 1024;
    if (stat.size > maxBytes) {
      throw new Error(dt('error.fileTooLarge'));
    }
    const buf = await fs.promises.readFile(filePath);
    return {
      name: path.basename(filePath),
      size: stat.size,
      bytes: new Uint8Array(buf),
    };
  });

  ipcMain.handle(
    'colab:fs-save-file',
    async (_evt, opts: { targetDir: string; fileName: string; bytes: Uint8Array }) => {
      const targetDir = path.resolve(opts.targetDir || os.homedir());
      const safeName = path.basename(opts.fileName || 'download');
      if (!safeName || safeName === '.' || safeName === '..') {
        throw new Error(dt('error.invalidFileName'));
      }
      const dest = path.join(targetDir, safeName);
      await fs.promises.writeFile(dest, Buffer.from(opts.bytes));
      return { path: dest };
    },
  );
}

async function openSettingsWindow(): Promise<void> {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (settingsWindow.isMinimized()) settingsWindow.restore();
    settingsWindow.focus();
    return;
  }

  const appIconPath = getAppIconPath();
  settingsWindow = new BrowserWindow({
    width: 800,
    height: 580,
    minWidth: 680,
    minHeight: 460,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 15 } }
      : { frame: false }),
    backgroundColor: '#13161b',
    title: dt('settingsWindow.title'),
    ...(appIconPath ? { icon: appIconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });

  settingsWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (
      (input.meta || input.control) &&
      !input.alt &&
      !input.shift &&
      input.key.toLowerCase() === 'w'
    ) {
      event.preventDefault();
      settingsWindow?.close();
    }
  });

  const devUrl = process.env.COLAB_GUI_DEV_URL;
  if (devUrl) {
    const parsed = new URL(devUrl);
    parsed.searchParams.set('window', 'settings');
    await settingsWindow.loadURL(parsed.toString());
  } else if (app.isPackaged) {
    await settingsWindow.loadFile(path.join(process.resourcesPath, 'frontend', 'index.html'), {
      query: { window: 'settings' },
    });
  } else {
    const distHtml = path.resolve(__dirname, '../../frontend/dist/index.html');
    await settingsWindow.loadFile(distHtml, {
      query: { window: 'settings' },
    });
  }
}

async function openFileWindow(opts: {
  accountId: string;
  sessionName: string;
  entry: { name: string; path: string; size?: number; modifiedAt?: string };
}): Promise<void> {
  const key = `${opts.accountId}::${opts.sessionName}::${opts.entry.path}`;
  const existing = fileWindows.get(key);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return;
  }

  const appIconPath = getAppIconPath();
  const win = new BrowserWindow({
    width: 1100,
    height: 800,
    minWidth: 720,
    minHeight: 520,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 10 } }
      : {}),
    backgroundColor: '#101318',
    title: `${opts.entry.name} — Colab GUI`,
    ...(appIconPath ? { icon: appIconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  fileWindows.set(key, win);
  win.on('closed', () => {
    if (fileWindows.get(key) === win) fileWindows.delete(key);
  });

  const query: Record<string, string> = {
    window: 'file',
    accountId: opts.accountId,
    sessionName: opts.sessionName,
    path: opts.entry.path,
    name: opts.entry.name,
  };
  if (opts.entry.size !== undefined) query.size = String(opts.entry.size);
  if (opts.entry.modifiedAt) query.modifiedAt = opts.entry.modifiedAt;

  const devUrl = process.env.COLAB_GUI_DEV_URL;
  if (devUrl) {
    const parsed = new URL(devUrl);
    for (const [k, v] of Object.entries(query)) parsed.searchParams.set(k, v);
    await win.loadURL(parsed.toString());
  } else if (app.isPackaged) {
    await win.loadFile(path.join(process.resourcesPath, 'frontend', 'index.html'), { query });
  } else {
    const distHtml = path.resolve(__dirname, '../../frontend/dist/index.html');
    await win.loadFile(distHtml, { query });
  }
}

async function openTemplateWindow(opts: { templateId: string; name?: string }): Promise<void> {
  const templateId = opts.templateId;
  const existing = templateWindows.get(templateId);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return;
  }

  const appIconPath = getAppIconPath();
  const win = new BrowserWindow({
    width: 1000,
    height: 800,
    minWidth: 720,
    minHeight: 520,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 10 } }
      : {}),
    backgroundColor: '#101318',
    title: `${opts.name || templateId} — Colab GUI`,
    ...(appIconPath ? { icon: appIconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  templateWindows.set(templateId, win);
  win.on('closed', () => {
    if (templateWindows.get(templateId) === win) templateWindows.delete(templateId);
  });

  const query: Record<string, string> = { window: 'template', templateId };
  const devUrl = process.env.COLAB_GUI_DEV_URL;
  if (devUrl) {
    const parsed = new URL(devUrl);
    for (const [k, v] of Object.entries(query)) parsed.searchParams.set(k, v);
    await win.loadURL(parsed.toString());
  } else if (app.isPackaged) {
    await win.loadFile(path.join(process.resourcesPath, 'frontend', 'index.html'), { query });
  } else {
    const distHtml = path.resolve(__dirname, '../../frontend/dist/index.html');
    await win.loadFile(distHtml, { query });
  }
}

async function createMainWindow() {
  const appIconPath = getAppIconPath();
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 960,
    minWidth: 1000,
    minHeight: 900,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 15 } }
      : { frame: false }),
    backgroundColor: '#13161b',
    title: 'Colab GUI',
    ...(appIconPath ? { icon: appIconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.on('close', (event) => {
    if (!allowQuit) {
      event.preventDefault();
      requestQuitPrompt();
    }
  });

  mainWindow.on('closed', () => {
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.destroy();
      settingsWindow = null;
    }
    for (const win of fileWindows.values()) {
      if (!win.isDestroyed()) win.destroy();
    }
    fileWindows.clear();
    for (const win of templateWindows.values()) {
      if (!win.isDestroyed()) win.destroy();
    }
    templateWindows.clear();
    mainWindow = null;
  });

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (
      (input.meta || input.control) &&
      !input.alt &&
      !input.shift &&
      input.key.toLowerCase() === 'w'
    ) {
      event.preventDefault();
      mainWindow?.webContents.send('colab:close-active-tab');
    }
  });

  const devUrl = process.env.COLAB_GUI_DEV_URL;
  if (devUrl) {
    await mainWindow.loadURL(devUrl);
  } else if (app.isPackaged) {
    await mainWindow.loadFile(path.join(process.resourcesPath, 'frontend', 'index.html'));
  } else {
    const distHtml = path.resolve(__dirname, '../../frontend/dist/index.html');
    await mainWindow.loadFile(distHtml);
  }
}

app.whenReady().then(async () => {
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.xmsthc.colabgui');
  }
  await session.defaultSession.setProxy({ mode: 'direct' });
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback((permission as string) === 'local-fonts');
  });
  session.defaultSession.setPermissionCheckHandler(
    (_wc, permission) => (permission as string) === 'local-fonts',
  );
  if (process.platform === 'darwin' && app.dock && !app.isPackaged) {
    const appIconPath = getAppIconPath();
    if (appIconPath) {
      app.dock.setIcon(nativeImage.createFromPath(appIconPath));
    }
  }
  backendPromise = startLocalBackend().then((handle) => {
    backend = handle;
    return handle;
  });
  backendPromise.catch((err) => {
    console.error('[main] failed to start local backend:', err);
  });
  registerIPC();
  await createMainWindow();
  setupAutoUpdater(
    () => mainWindow,
    async () => {
      allowQuit = true;
      quitPromptOpen = false;
      await stopBackendIfStarted();
    },
  );

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow();
    }
  });
});

app.on('before-quit', async (e) => {
  if (!allowQuit) {
    e.preventDefault();
    requestQuitPrompt();
    return;
  }
  if (backend || backendPromise) {
    e.preventDefault();
    await stopBackendIfStarted();
    app.quit();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
