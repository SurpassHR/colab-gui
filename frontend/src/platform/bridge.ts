import type { BackendConfig, BrowserCookie } from '../api/client';

export interface AuthWindowResult {
  completed: boolean;
  authCode?: string;
  usedFallback?: boolean;
}

export interface PlatformBridge {
  isDesktop: boolean;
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
}

declare global {
  interface Window {
    colabDesktop?: {
      isDesktop: boolean;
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
    };
  }
}

const browserFallbackBridge: PlatformBridge = {
  isDesktop: false,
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
};

export function getPlatformBridge(): PlatformBridge {
  if (typeof window !== 'undefined' && window.colabDesktop) {
    const d = window.colabDesktop;
    return {
      isDesktop: true,
      getBackendConfig: () => d.getBackendConfig(),
      openAuthWindow: (opts) => d.openAuthWindow(opts),
      openColabWeb: (accountId, url, browser, profileDirectory) =>
        d.openColabWeb(accountId, url, browser, profileDirectory),
      injectBrowserCookies: (accountId, cookies) =>
        Array.isArray(cookies) ? d.injectBrowserCookies(accountId, cookies) : Promise.resolve({ imported: 0 }),
      openExternalUrl: (url) => d.openExternalUrl(url),
    };
  }
  return browserFallbackBridge;
}
