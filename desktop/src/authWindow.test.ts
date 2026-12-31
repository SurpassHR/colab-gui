import { describe, expect, test } from 'vitest';
import {
  buildChromeProfileArgs,
  buildExternalChromeArgs,
  isAllowedAuthUrl,
  sanitizeChromeUserAgent,
} from './authWindow';

describe('authWindow helpers', () => {
  test('sanitizeChromeUserAgent removes Electron and app name tokens', () => {
    const ua = 'Mozilla/5.0 (Macintosh) Chrome/134.0.0.0 colab-gui-desktop/0.1.0 Electron/35.2.0 Safari/537.36';
    const cleaned = sanitizeChromeUserAgent(ua);
    expect(cleaned).not.toContain('Electron/');
    expect(cleaned).not.toContain('colab-gui-desktop');
    expect(cleaned).toContain('Chrome/134.0.0.0');
  });

  test('buildChromeProfileArgs targets an existing Chrome profile directory', () => {
    const args = buildChromeProfileArgs('Profile 1', 'https://accounts.google.com/o/oauth2/auth');
    expect(args).toEqual(['--profile-directory=Profile 1', 'https://accounts.google.com/o/oauth2/auth']);
  });

  test('buildExternalChromeArgs includes --user-data-dir, --app, and optional proxy', () => {
    const args = buildExternalChromeArgs('/tmp/profile', 'https://accounts.google.com/o/oauth2/auth', 'http://127.0.0.1:7890');
    expect(args).toContain('--user-data-dir=/tmp/profile');
    expect(args).toContain('--app=https://accounts.google.com/o/oauth2/auth');
    expect(args).toContain('--proxy-server=http://127.0.0.1:7890');
  });

  test('isAllowedAuthUrl permits https Google/Colab hosts and rejects unsafe schemes', () => {
    expect(isAllowedAuthUrl('https://accounts.google.com/o/oauth2/auth?x=1')).toBe(true);
    expect(isAllowedAuthUrl('https://colab.research.google.com/notebooks/empty.ipynb')).toBe(true);
    expect(isAllowedAuthUrl('http://accounts.google.com/')).toBe(false);
    expect(isAllowedAuthUrl('file:///etc/passwd')).toBe(false);
    expect(isAllowedAuthUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedAuthUrl('https://evil.example.com/')).toBe(false);
  });
});
