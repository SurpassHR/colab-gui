import type { Message } from '../../types';
import { commonEn } from './common';
import { desktopEn } from './desktop';
import { modalsEn } from './modals';
import { panelsEn } from './panels';
import { settingsEn } from './settings';
import { shellEn } from './shell';
import { storeEn } from './store';
import { templateEn } from './template';
import type { zh } from '../zh';

export const en: Record<keyof typeof zh, Message> = {
  ...commonEn,
  ...shellEn,
  ...storeEn,
  ...templateEn,
  ...panelsEn,
  ...modalsEn,
  ...settingsEn,
  ...desktopEn,
};
