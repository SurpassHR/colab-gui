export type Message = string | { one: string; other: string };

export type MessageParams = Record<string, string | number>;

export type LanguageSetting = 'system' | 'zh-CN' | 'en-US';

export type ResolvedLanguage = 'zh-CN' | 'en-US';

export const LANGUAGE_SETTINGS: LanguageSetting[] = ['system', 'zh-CN', 'en-US'];
