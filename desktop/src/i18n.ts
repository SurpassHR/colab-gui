export type UiLanguage = 'zh-CN' | 'en-US';

const messages = {
  'zh-CN': {
    'authWindow.title': 'Google 账号隔离授权窗口',
    'settingsWindow.title': '设置 — Colab GUI',
    'error.onlyRegularFile': '只能上传普通文件',
    'error.fileTooLarge': '文件超过 200 MB，请使用终端工具传输',
    'error.invalidFileName': '无效的文件名',
  },
  'en-US': {
    'authWindow.title': 'Google Account Isolated Sign-in',
    'settingsWindow.title': 'Settings — Colab GUI',
    'error.onlyRegularFile': 'Only regular files can be uploaded',
    'error.fileTooLarge': 'File exceeds 200 MB; use the terminal to transfer it',
    'error.invalidFileName': 'Invalid file name',
  },
} as const;

type DesktopKey = keyof (typeof messages)['zh-CN'];

export function resolveLanguage(setting: unknown, systemLocale: string): UiLanguage {
  if (setting === 'zh-CN' || setting === 'en-US') return setting;
  return systemLocale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
}

export function translateDesktop(language: UiLanguage, key: DesktopKey): string {
  return messages[language][key];
}
