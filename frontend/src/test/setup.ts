import { beforeAll } from 'vitest';
import { setLanguageSetting } from '../i18n';

Object.defineProperty(navigator, 'language', { value: 'zh-CN', configurable: true });
Object.defineProperty(navigator, 'languages', { value: ['zh-CN'], configurable: true });

beforeAll(() => {
  setLanguageSetting('system');
});
