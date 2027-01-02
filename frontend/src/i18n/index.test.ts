/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';
import { resolveLanguage, setLanguageSetting, t, translate } from './index';
import { messages } from './messages';
import type { Message } from './types';

function flatten(value: string | Message): string[] {
  return typeof value === 'string' ? [value] : [value.one, value.other];
}

describe('i18n messages', () => {
  it('has matching keys in zh-CN and en-US', () => {
    const zhKeys = Object.keys(messages.zh).sort();
    const enKeys = Object.keys(messages.en).sort();
    expect(enKeys).toEqual(zhKeys);
  });

  it('has no empty message values', () => {
    for (const [language, table] of Object.entries(messages)) {
      for (const [key, message] of Object.entries(table)) {
        for (const text of flatten(message as string | Message)) {
          expect(text.trim(), `${language}:${key}`).not.toBe('');
        }
      }
    }
  });

  it('interpolates params and rejects missing ones', () => {
    expect(translate('zh-CN', 'store.toast.sessionReady', { name: 'abc' })).toBe('会话 abc 已就绪');
    expect(translate('en-US', 'store.toast.sessionReady', { name: 'abc' })).toBe(
      'Session abc is ready',
    );
    expect(() => translate('en-US', 'store.toast.sessionReady')).toThrow(/Missing translation param/);
  });

  it('selects plural forms using count', () => {
    expect(translate('en-US', 'common.secondsShort', { count: 1 })).toBe('1 second');
    expect(translate('en-US', 'common.secondsShort', { count: 2 })).toBe('2 seconds');
    expect(translate('zh-CN', 'common.secondsShort', { count: 2 })).toBe('2 秒');
  });
});

describe('language resolution', () => {
  it('honors explicit settings', () => {
    expect(resolveLanguage('en-US')).toBe('en-US');
    expect(resolveLanguage('zh-CN')).toBe('zh-CN');
  });

  it('falls back to system language for system or unknown values', () => {
    const original = navigator.language;
    Object.defineProperty(navigator, 'language', { value: 'zh-TW', configurable: true });
    Object.defineProperty(navigator, 'languages', { value: ['zh-TW'], configurable: true });
    expect(resolveLanguage('system')).toBe('zh-CN');
    Object.defineProperty(navigator, 'language', { value: 'fr-FR', configurable: true });
    Object.defineProperty(navigator, 'languages', { value: ['fr-FR'], configurable: true });
    expect(resolveLanguage('system')).toBe('en-US');
    expect(resolveLanguage(undefined)).toBe('en-US');
    Object.defineProperty(navigator, 'language', { value: original, configurable: true });
    Object.defineProperty(navigator, 'languages', { value: [original], configurable: true });
  });

  it('switches the active language and document lang', () => {
    setLanguageSetting('en-US');
    expect(document.documentElement.lang).toBe('en-US');
    expect(t('common.cancel')).toBe('Cancel');
    setLanguageSetting('zh-CN');
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(t('common.cancel')).toBe('取消');
  });
});

describe('no hardcoded Chinese UI text', () => {
  const allowed = new Set([
    '/src/api/errors.ts',
    '/src/demo/demoTemplates.ts',
    '/src/demo/mockStore.tsx',
    '/src/test/setup.ts',
  ]);

  it('keeps translated strings in the locale files only', () => {
    const sources = import.meta.glob('/src/**/*.{ts,tsx}', {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>;
    const offenders: string[] = [];
    for (const [file, content] of Object.entries(sources)) {
      if (allowed.has(file) || file.startsWith('/src/i18n/messages/') || /\.test\./.test(file)) {
        continue;
      }
      if (/[\u4e00-\u9fff]/.test(content)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});
