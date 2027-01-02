import type { BackendConfig, BrowserCookie } from '../api/client';
import { t } from '../i18n';
import type { FileEntry, UpdateCheckResult, UpdateStatus } from '../api/types';

export interface AuthWindowResult {
  completed: boolean;
  authCode?: string;
  usedFallback?: boolean;
}

export interface LocalFsEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size: number;
  modifiedAt: string;
}

export interface LocalDirListing {
  path: string;
  parent: string | null;
  entries: LocalFsEntry[];
}

export interface PlatformBridge {
  isDesktop: boolean;
  platform: string;
  getBackendConfig: () => Promise<BackendConfig | null>;
  openAuthWindow: (opts: {
    accountId: string;
    url: string;
    mode?: 'electron' | 'chrome';
    browser?: string;
    profileDirectory?: string;
  }) => Promise<AuthWindowResult>;
  openColabWeb: (
    accountId: string,
    url: string,
    browser?: string,
    profileDirectory?: string,
  ) => Promise<void>;
  injectBrowserCookies: (
    accountId: string,
    cookies: BrowserCookie[] | string,
  ) => Promise<{ imported: number }>;
  openExternalUrl: (url: string) => Promise<void>;
  minimizeWindow: () => Promise<void>;
  toggleMaximizeWindow: () => Promise<boolean>;
  closeWindow: () => Promise<void>;
  onCloseActiveTab: (callback: () => void) => () => void;
  onQuitRequested: (callback: () => void) => () => void;
  confirmQuit: () => Promise<void>;
  cancelQuit: () => Promise<void>;
  onUpdateStatus: (callback: (status: UpdateStatus) => void) => () => void;
  listLocalFonts: () => Promise<string[]>;
  openSettingsWindow: () => Promise<boolean>;
  openFileWindow: (opts: {
    accountId: string;
    sessionName: string;
    entry: FileEntry;
  }) => Promise<boolean>;
  openTemplateWindow: (opts: { templateId: string; name?: string }) => Promise<boolean>;
  notifySettingsUpdated: (nextSettings: Record<string, unknown>) => Promise<void>;
  onSettingsUpdated: (callback: (nextSettings: Record<string, unknown>) => void) => () => void;
  getAppVersion: () => Promise<string>;
  getHomeDir: () => Promise<string>;
  listLocalDir: (dirPath: string) => Promise<LocalDirListing>;
  readLocalFile: (filePath: string) => Promise<{ name: string; size: number; bytes: Uint8Array }>;
  saveLocalFile: (opts: {
    targetDir: string;
    fileName: string;
    bytes: Uint8Array;
  }) => Promise<{ path: string }>;
  checkForUpdates: () => Promise<UpdateCheckResult>;
  downloadUpdate: () => Promise<boolean>;
  installUpdate: () => Promise<boolean>;
}

declare global {
  interface Window {
    colabDesktop?: {
      isDesktop: boolean;
      platform: string;
      getBackendConfig: () => Promise<BackendConfig>;
      openAuthWindow: (opts: {
        accountId: string;
        url: string;
        mode?: 'electron' | 'chrome';
        browser?: string;
        profileDirectory?: string;
      }) => Promise<AuthWindowResult>;
      openColabWeb: (
        accountId: string,
        url: string,
        browser?: string,
        profileDirectory?: string,
      ) => Promise<void>;
      injectBrowserCookies: (
        accountId: string,
        cookies: BrowserCookie[],
      ) => Promise<{ imported: number }>;
      openExternalUrl: (url: string) => Promise<void>;
      windowControl: (action: 'minimize' | 'toggle-maximize' | 'close') => Promise<boolean>;
      onCloseActiveTab: (callback: () => void) => () => void;
      onQuitRequested: (callback: () => void) => () => void;
      confirmQuit: () => Promise<boolean>;
      cancelQuit: () => Promise<boolean>;
      onUpdateStatus: (callback: (status: UpdateStatus) => void) => () => void;
      listLocalFonts?: () => Promise<string[]>;
      openSettingsWindow?: () => Promise<boolean>;
      openFileWindow?: (opts: {
        accountId: string;
        sessionName: string;
        entry: FileEntry;
      }) => Promise<boolean>;
      openTemplateWindow?: (opts: { templateId: string; name?: string }) => Promise<boolean>;
      notifySettingsUpdated?: (nextSettings: Record<string, unknown>) => Promise<boolean>;
      onSettingsUpdated?: (callback: (nextSettings: Record<string, unknown>) => void) => () => void;
      getAppVersion: () => Promise<string>;
      getHomeDir?: () => Promise<string>;
      listLocalDir?: (dirPath: string) => Promise<LocalDirListing>;
      readLocalFile?: (filePath: string) => Promise<{ name: string; size: number; bytes: Uint8Array }>;
      saveLocalFile?: (opts: {
        targetDir: string;
        fileName: string;
        bytes: Uint8Array;
      }) => Promise<{ path: string }>;
      checkForUpdates: () => Promise<UpdateCheckResult>;
      downloadUpdate: () => Promise<boolean>;
      installUpdate: () => Promise<boolean>;
    };
  }
}

const browserFallbackBridge: PlatformBridge = {
  isDesktop: false,
  platform: 'web',
  async getBackendConfig() {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const api = params.get('api');
    if (api) {
      return { apiBaseUrl: api, token: params.get('token') ?? '' };
    }
    return null;
  },
  async openAuthWindow({ url }) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return { completed: true };
  },
  async openColabWeb(_accountId, url) {
    window.open(url, '_blank', 'noopener,noreferrer');
  },
  async injectBrowserCookies() {
    return { imported: 0 };
  },
  async openExternalUrl(url) {
    window.open(url, '_blank', 'noopener,noreferrer');
  },
  async minimizeWindow() {},
  async toggleMaximizeWindow() {
    return false;
  },
  async closeWindow() {},
  onCloseActiveTab() {
    return () => {};
  },
  onQuitRequested() {
    return () => {};
  },
  async confirmQuit() {},
  async cancelQuit() {},
  onUpdateStatus() {
    return () => {};
  },
  async listLocalFonts() {
    const api = (window as unknown as {
      queryLocalFonts?: () => Promise<Array<{ family: string }>>;
    }).queryLocalFonts;
    if (typeof api !== 'function') return [];
    try {
      const fonts = await api();
      return Array.from(new Set(fonts.map((f) => f.family).filter(Boolean)));
    } catch {
      return [];
    }
  },
  async openSettingsWindow() {
    return false;
  },
  async openFileWindow({ accountId, sessionName, entry }) {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    params.set('window', 'file');
    params.set('accountId', accountId);
    params.set('sessionName', sessionName);
    params.set('path', entry.path);
    params.set('name', entry.name);
    if (entry.size !== undefined) params.set('size', String(entry.size));
    if (entry.modifiedAt) params.set('modifiedAt', entry.modifiedAt);
    const opened = window.open(
      `${window.location.pathname}?${params.toString()}`,
      '_blank',
      'width=1100,height=800',
    );
    return Boolean(opened);
  },
  async openTemplateWindow({ templateId }) {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    params.set('window', 'template');
    params.set('templateId', templateId);
    const opened = window.open(
      `${window.location.pathname}?${params.toString()}`,
      `colab-template-${templateId}`,
      'width=1000,height=800',
    );
    return Boolean(opened);
  },
  async notifySettingsUpdated() {},
  onSettingsUpdated() {
    return () => {};
  },
  async getAppVersion() {
    return '';
  },
  async getHomeDir() {
    return '';
  },
  async listLocalDir() {
    return { path: '', parent: null, entries: [] };
  },
  async readLocalFile() {
    throw new Error(t('bridge.desktopOnlyReadDir'));
  },
  async saveLocalFile() {
    throw new Error(t('bridge.desktopOnlyWriteDir'));
  },
  async checkForUpdates() {
    return { status: 'disabled' };
  },
  async downloadUpdate() {
    return false;
  },
  async installUpdate() {
    return false;
  },
};

export function getPlatformBridge(): PlatformBridge {
  if (typeof window !== 'undefined' && window.colabDesktop) {
    const d = window.colabDesktop;
    return {
      isDesktop: true,
      platform: d.platform,
      getBackendConfig: () => d.getBackendConfig(),
      openAuthWindow: (opts) => d.openAuthWindow(opts),
      openColabWeb: (accountId, url, browser, profileDirectory) =>
        d.openColabWeb(accountId, url, browser, profileDirectory),
      injectBrowserCookies: (accountId, cookies) =>
        Array.isArray(cookies) ? d.injectBrowserCookies(accountId, cookies) : Promise.resolve({ imported: 0 }),
      openExternalUrl: (url) => d.openExternalUrl(url),
      minimizeWindow: async () => {
        await d.windowControl('minimize');
      },
      toggleMaximizeWindow: () => d.windowControl('toggle-maximize'),
      closeWindow: async () => {
        await d.windowControl('close');
      },
      onCloseActiveTab: (callback) =>
        typeof d.onCloseActiveTab === 'function' ? d.onCloseActiveTab(callback) : () => {},
      onQuitRequested: (callback) =>
        typeof d.onQuitRequested === 'function' ? d.onQuitRequested(callback) : () => {},
      confirmQuit: async () => {
        if (typeof d.confirmQuit === 'function') await d.confirmQuit();
      },
      cancelQuit: async () => {
        if (typeof d.cancelQuit === 'function') await d.cancelQuit();
      },
      onUpdateStatus: (callback) =>
        typeof d.onUpdateStatus === 'function' ? d.onUpdateStatus(callback) : () => {},
      listLocalFonts: async () =>
        typeof d.listLocalFonts === 'function' ? d.listLocalFonts() : [],
      openSettingsWindow: async () =>
        typeof d.openSettingsWindow === 'function' ? d.openSettingsWindow() : false,
      openFileWindow: async (opts) =>
        typeof d.openFileWindow === 'function' ? d.openFileWindow(opts) : false,
      openTemplateWindow: async (opts) =>
        typeof d.openTemplateWindow === 'function' ? d.openTemplateWindow(opts) : false,
      notifySettingsUpdated: async (nextSettings) => {
        if (typeof d.notifySettingsUpdated === 'function') {
          await d.notifySettingsUpdated(nextSettings);
        }
      },
      onSettingsUpdated: (callback) =>
        typeof d.onSettingsUpdated === 'function' ? d.onSettingsUpdated(callback) : () => {},
      getAppVersion: async () =>
        typeof d.getAppVersion === 'function' ? d.getAppVersion() : '',
      getHomeDir: async () =>
        typeof d.getHomeDir === 'function' ? d.getHomeDir() : '',
      listLocalDir: async (dirPath) => {
        if (typeof d.listLocalDir !== 'function') {
          return { path: '', parent: null, entries: [] };
        }
        return d.listLocalDir(dirPath);
      },
      readLocalFile: async (filePath) => {
        if (typeof d.readLocalFile !== 'function') {
          throw new Error(t('bridge.desktopOnlyReadFile'));
        }
        return d.readLocalFile(filePath);
      },
      saveLocalFile: async (opts) => {
        if (typeof d.saveLocalFile !== 'function') {
          throw new Error(t('bridge.desktopOnlySaveFile'));
        }
        return d.saveLocalFile(opts);
      },
      checkForUpdates: async () =>
        typeof d.checkForUpdates === 'function' ? d.checkForUpdates() : { status: 'disabled' },
      downloadUpdate: async () =>
        typeof d.downloadUpdate === 'function' ? d.downloadUpdate() : false,
      installUpdate: async () =>
        typeof d.installUpdate === 'function' ? d.installUpdate() : false,
    };
  }
  return browserFallbackBridge;
}
