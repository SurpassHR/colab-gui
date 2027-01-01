import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface CookieInput {
  url: string;
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite?: string;
  expirationDate?: number;
}

const ALLOWED_AUTH_HOSTS = [
  'accounts.google.com',
  'myaccount.google.com',
  'colab.research.google.com',
  'drive.google.com',
  'sdk.cloud.google.com',
  'oauth2.googleapis.com',
];

export function sanitizeChromeUserAgent(ua: string): string {
  return ua
    .replace(/\s+Electron\/[\d.]+/g, '')
    .replace(/\s+colab-gui-desktop\/[\d.]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function isAllowedAuthUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_AUTH_HOSTS.some((h) => host === h || host.endsWith('.google.com'));
  } catch {
    return false;
  }
}

export function findBrowserBinary(
  preferred?: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const env = process.env;
  const winPath = (base: string | undefined, ...parts: string[]) =>
    base ? path.win32.join(base, ...parts) : '';
  const byBrowser: Record<string, string[]> =
    platform === 'darwin'
      ? {
          chrome: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
          chromium: ['/Applications/Chromium.app/Contents/MacOS/Chromium'],
          brave: ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
          edge: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
        }
      : platform === 'win32'
        ? {
            chrome: [
              winPath(env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
              winPath(env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
              winPath(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            ].filter(Boolean),
            chromium: [
              winPath(env.PROGRAMFILES, 'Chromium', 'Application', 'chrome.exe'),
              winPath(env.LOCALAPPDATA, 'Chromium', 'Application', 'chrome.exe'),
            ].filter(Boolean),
            brave: [
              winPath(env.PROGRAMFILES, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
              winPath(env.LOCALAPPDATA, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
            ].filter(Boolean),
            edge: [
              winPath(env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
              winPath(env.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            ].filter(Boolean),
          }
        : {
            chrome: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'],
            chromium: ['/usr/bin/chromium', '/usr/bin/chromium-browser'],
            brave: ['/usr/bin/brave-browser'],
            edge: ['/usr/bin/microsoft-edge'],
          };

  if (preferred && byBrowser[preferred.toLowerCase()]) {
    for (const c of byBrowser[preferred.toLowerCase()]) {
      if (fs.existsSync(c)) return c;
    }
  }
  const all = Object.values(byBrowser).flat();
  for (const c of all) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

export function findChromeBinary(platform: NodeJS.Platform = process.platform): string | null {
  return findBrowserBinary('chrome', platform);
}

export function buildChromeProfileArgs(
  profileDirectory: string,
  targetUrl: string,
  proxyUrl?: string,
): string[] {
  const args = [`--profile-directory=${profileDirectory}`, targetUrl];
  if (proxyUrl && proxyUrl.trim()) {
    args.unshift(`--proxy-server=${proxyUrl.trim()}`);
  }
  return args;
}

export function buildExternalChromeArgs(
  profileDir: string,
  targetUrl: string,
  proxyUrl?: string,
): string[] {
  const args = [
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    `--app=${targetUrl}`,
  ];
  if (proxyUrl && proxyUrl.trim()) {
    args.push(`--proxy-server=${proxyUrl.trim()}`);
  }
  return args;
}

export function getAccountBrowserProfileDir(accountId: string): string {
  const root =
    process.env.COLAB_GUI_CONFIG_DIR || path.join(os.homedir(), '.config', 'colab-gui');
  const safeId = path.basename(accountId);
  const dir = path.join(root, 'accounts', safeId, 'browser-profile');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function launchChromeForAccount(opts: {
  accountId: string;
  url: string;
  browser?: string;
  profileDirectory?: string;
  proxyUrl?: string;
}): boolean {
  const bin = findBrowserBinary(opts.browser);
  if (!bin) return false;
  const args =
    opts.profileDirectory && opts.profileDirectory.trim()
      ? buildChromeProfileArgs(opts.profileDirectory.trim(), opts.url, opts.proxyUrl)
      : buildExternalChromeArgs(
          getAccountBrowserProfileDir(opts.accountId),
          opts.url,
          opts.proxyUrl,
        );
  const proc = spawn(bin, args, { detached: true, stdio: 'ignore' });
  proc.unref();
  return true;
}

export function launchExternalChrome(
  accountId: string,
  url: string,
  proxyUrl?: string,
): boolean {
  return launchChromeForAccount({ accountId, url, proxyUrl });
}
