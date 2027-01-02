import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import type { LanguageSetting, Message, MessageParams, ResolvedLanguage } from './types';
import { messages } from './messages';

export type TranslationKey = keyof typeof messages.zh;

export type Translate = (key: TranslationKey, params?: MessageParams) => string;

const CACHE_KEY = 'colab-gui:language';

function isResolvedLanguage(value: unknown): value is ResolvedLanguage {
  return value === 'zh-CN' || value === 'en-US';
}

export function detectSystemLanguage(): ResolvedLanguage {
  if (typeof navigator !== 'undefined') {
    const primary = navigator.languages?.[0] ?? navigator.language ?? '';
    if (/^zh/i.test(primary)) return 'zh-CN';
    if (primary) return 'en-US';
  }
  return 'zh-CN';
}

export function resolveLanguage(setting: LanguageSetting | string | undefined): ResolvedLanguage {
  if (isResolvedLanguage(setting)) return setting;
  return detectSystemLanguage();
}

function readCachedLanguage(): ResolvedLanguage | null {
  try {
    const cached = window.localStorage.getItem(CACHE_KEY);
    return isResolvedLanguage(cached) ? cached : null;
  } catch {
    return null;
  }
}

function writeCachedLanguage(language: ResolvedLanguage): void {
  try {
    window.localStorage.setItem(CACHE_KEY, language);
  } catch {
    // Ignore storage quota errors
  }
}

const listeners = new Set<() => void>();

let activeLanguage: ResolvedLanguage = readCachedLanguage() ?? detectSystemLanguage();

function applyDocumentLanguage(): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = activeLanguage;
  }
}

applyDocumentLanguage();

export function getLanguage(): ResolvedLanguage {
  return activeLanguage;
}

export function setLanguageSetting(setting: LanguageSetting | string | undefined): ResolvedLanguage {
  const next = resolveLanguage(setting);
  if (next !== activeLanguage) {
    activeLanguage = next;
    listeners.forEach((listener) => listener());
  }
  applyDocumentLanguage();
  writeCachedLanguage(next);
  return next;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function selectMessage(message: Message, count: number | undefined, language: ResolvedLanguage): string {
  if (typeof message === 'string') return message;
  const category =
    count === undefined ? 'other' : new Intl.PluralRules(language).select(count);
  return category === 'one' ? message.one : message.other;
}

function interpolate(template: string, params: MessageParams | undefined, key: string): string {
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => {
    if (!params || !(name in params)) {
      throw new Error(`Missing translation param "${name}" for key "${key}"`);
    }
    return String(params[name]);
  });
}

export function translate(
  language: ResolvedLanguage,
  key: TranslationKey,
  params?: MessageParams,
): string {
  const table = language === 'zh-CN' ? messages.zh : messages.en;
  const message = table[key];
  if (message === undefined) return key;
  const count = params && typeof params.count === 'number' ? params.count : undefined;
  return interpolate(selectMessage(message, count, language), params, key);
}

export function t(key: TranslationKey, params?: MessageParams): string {
  return translate(activeLanguage, key, params);
}

export function useT(): Translate {
  useSyncExternalStore(subscribe, getLanguage, getLanguage);
  return t;
}

export function useLanguage(): ResolvedLanguage {
  return useSyncExternalStore(subscribe, getLanguage, getLanguage);
}

export function I18nProvider({
  language,
  children,
}: {
  language: LanguageSetting | string | undefined;
  children: ReactNode;
}) {
  useEffect(() => {
    setLanguageSetting(language);
  }, [language]);
  return <>{children}</>;
}
