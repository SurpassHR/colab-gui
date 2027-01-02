import type { DockviewApi, SerializedDockview } from 'dockview';
import type { PanelKind } from '../api/types';
import { t } from '../i18n';

export const LAYOUT_STORAGE_KEY = 'colab-gui:demo-layout:v12';

export const PANEL_META: Record<PanelKind, { id: string; title: string; label: string }> = {
  accounts: {
    id: 'panel-accounts',
    get title() {
      return t('shell.panels.accountsTitle');
    },
    get label() {
      return t('shell.panels.accountsLabel');
    },
  },
  files: {
    id: 'panel-files',
    get title() {
      return t('shell.panels.filesTitle');
    },
    get label() {
      return t('shell.panels.filesLabel');
    },
  },
  terminal: {
    id: 'panel-terminal-1',
    get title() {
      return t('shell.panels.terminalTitle');
    },
    get label() {
      return t('shell.panels.terminalLabel');
    },
  },
  telemetry: {
    id: 'panel-telemetry',
    get title() {
      return t('shell.panels.telemetryTitle');
    },
    get label() {
      return t('shell.panels.telemetryLabel');
    },
  },
  ports: {
    id: 'panel-ports',
    get title() {
      return t('shell.panels.portsTitle');
    },
    get label() {
      return t('shell.panels.portsLabel');
    },
  },
};

export const PANEL_MIN_SIZE: Record<PanelKind, { minimumWidth: number; minimumHeight?: number }> = {
  accounts: { minimumWidth: 264, minimumHeight: 260 },
  files: { minimumWidth: 300, minimumHeight: 200 },
  terminal: { minimumWidth: 360, minimumHeight: 240 },
  telemetry: { minimumWidth: 320 },
  ports: { minimumWidth: 280, minimumHeight: 200 },
};

export function applyPreset(api: DockviewApi): void {
  api.clear();

  const accounts = api.addPanel({
    id: PANEL_META.accounts.id,
    component: 'accounts',
    title: PANEL_META.accounts.title,
    initialWidth: 280,
    tabComponent: 'panelTab',
    ...PANEL_MIN_SIZE.accounts,
  });
  const files = api.addPanel({
    id: PANEL_META.files.id,
    component: 'files',
    title: PANEL_META.files.title,
    position: { referencePanel: accounts, direction: 'right' },
    initialWidth: 300,
    tabComponent: 'panelTab',
    ...PANEL_MIN_SIZE.files,
  });
  const terminal = api.addPanel({
    id: PANEL_META.terminal.id,
    component: 'terminal',
    title: PANEL_META.terminal.title,
    tabComponent: 'panelTab',
    params: { terminalId: '' },
    position: { referencePanel: files, direction: 'right' },
    ...PANEL_MIN_SIZE.terminal,
  });
  const telemetry = api.addPanel({
    id: PANEL_META.telemetry.id,
    component: 'telemetry',
    title: PANEL_META.telemetry.title,
    position: { referencePanel: accounts, direction: 'below' },
    initialHeight: 500,
    tabComponent: 'panelTab',
    ...PANEL_MIN_SIZE.telemetry,
  });
  api.addPanel({
    id: PANEL_META.ports.id,
    component: 'ports',
    title: PANEL_META.ports.title,
    position: { referencePanel: terminal, direction: 'below' },
    initialHeight: 200,
    tabComponent: 'panelTab',
    ...PANEL_MIN_SIZE.ports,
  });
  terminal.api.setActive();
  telemetry.api.setActive();
}

export function saveLayout(api: DockviewApi, storage: Storage = window.localStorage): void {
  try {
    const serialized = api.toJSON();
    storage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(serialized));
  } catch {
    // Ignore storage quota errors in demo mode
  }
}

export function resetTerminalPanelsToWelcome(api: DockviewApi): void {
  const terminalPanels = api.panels.filter(
    (panel) => panel.view.contentComponent === 'terminal',
  );
  if (terminalPanels.length === 0) return;

  const primary =
    terminalPanels.find((panel) => panel.id === PANEL_META.terminal.id) ??
    terminalPanels[0];

  primary.api.updateParameters({
    terminalId: '',
    accountId: undefined,
    sessionName: undefined,
  });
  primary.api.setTitle(PANEL_META.terminal.title);

  for (const panel of terminalPanels) {
    if (panel.id !== primary.id) {
      api.removePanel(panel);
    }
  }
}

export function loadSavedLayout(
  api: DockviewApi,
  storage: Storage = window.localStorage,
): boolean {
  try {
    const raw = storage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) {
      applyPreset(api);
      return false;
    }
    const parsed = JSON.parse(raw) as SerializedDockview;
    api.fromJSON(parsed);
    if (api.panels.length === 0) {
      applyPreset(api);
      return false;
    }
    return true;
  } catch {
    try {
      storage.removeItem(LAYOUT_STORAGE_KEY);
    } catch {
      // Ignore
    }
    applyPreset(api);
    return false;
  }
}
