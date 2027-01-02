import { commonZh } from './common';
import { desktopZh } from './desktop';
import { modalsZh } from './modals';
import { panelsZh } from './panels';
import { settingsZh } from './settings';
import { shellZh } from './shell';
import { storeZh } from './store';
import { templateZh } from './template';

export const zh = {
  ...commonZh,
  ...shellZh,
  ...storeZh,
  ...templateZh,
  ...panelsZh,
  ...modalsZh,
  ...settingsZh,
  ...desktopZh,
};
