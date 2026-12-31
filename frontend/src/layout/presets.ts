import type { DockviewApi, SerializedDockview } from 'dockview';
import type { LayoutPreset, PanelKind } from '../api/types';

export const LAYOUT_STORAGE_KEY = 'colab-gui:demo-layout:v1';

export const PANEL_META: Record<PanelKind, { id: string; title: string; label: string }> = {
  accounts: { id: 'panel-accounts', title: '账号与会话', label: '账号与会话' },
  files: { id: 'panel-files', title: '远端文件', label: '远端文件树' },
  terminal: { id: 'panel-terminal-1', title: 'SSH 终端', label: '交互式终端' },
  telemetry: { id: 'panel-telemetry', title: '资源与网络', label: '状态监控' },
  ports: { id: 'panel-ports', title: '端口转发', label: '端口转发' },
};

export function applyPreset(api: DockviewApi, preset: LayoutPreset): void {
  api.clear();

  if (preset === 'ide') {
    const accounts = api.addPanel({
      id: PANEL_META.accounts.id,
      component: 'accounts',
      title: PANEL_META.accounts.title,
      initialWidth: 252,
    });
    const files = api.addPanel({
      id: PANEL_META.files.id,
      component: 'files',
      title: PANEL_META.files.title,
      position: { referencePanel: accounts, direction: 'right' },
      initialWidth: 224,
    });
    const terminal = api.addPanel({
      id: PANEL_META.terminal.id,
      component: 'terminal',
      title: 'train-a100 · bash',
      params: { terminalId: 'term-1' },
      position: { referencePanel: files, direction: 'right' },
    });
    const telemetry = api.addPanel({
      id: PANEL_META.telemetry.id,
      component: 'telemetry',
      title: PANEL_META.telemetry.title,
      position: { referencePanel: terminal, direction: 'below' },
      initialHeight: 228,
    });
    api.addPanel({
      id: PANEL_META.ports.id,
      component: 'ports',
      title: PANEL_META.ports.title,
      position: { referencePanel: telemetry, direction: 'within' },
    });
    terminal.api.setActive();
    telemetry.api.setActive();
    return;
  }

  if (preset === 'workbench') {
    const accounts = api.addPanel({
      id: PANEL_META.accounts.id,
      component: 'accounts',
      title: PANEL_META.accounts.title,
      initialWidth: 275,
    });
    api.addPanel({
      id: PANEL_META.telemetry.id,
      component: 'telemetry',
      title: PANEL_META.telemetry.title,
      position: { referencePanel: accounts, direction: 'below' },
      initialHeight: 245,
    });
    const terminal = api.addPanel({
      id: PANEL_META.terminal.id,
      component: 'terminal',
      title: 'train-a100 · bash',
      params: { terminalId: 'term-1' },
      position: { referencePanel: accounts, direction: 'right' },
    });
    api.addPanel({
      id: PANEL_META.ports.id,
      component: 'ports',
      title: PANEL_META.ports.title,
      position: { referencePanel: terminal, direction: 'below' },
      initialHeight: 210,
    });
    api.addPanel({
      id: PANEL_META.files.id,
      component: 'files',
      title: PANEL_META.files.title,
      position: { referencePanel: terminal, direction: 'right' },
      initialWidth: 265,
    });
    terminal.api.setActive();
    return;
  }

  // compact preset: tuned for laptops & Niri half-screen tiling
  const files = api.addPanel({
    id: PANEL_META.files.id,
    component: 'files',
    title: PANEL_META.files.title,
    initialWidth: 235,
  });
  const telemetry = api.addPanel({
    id: PANEL_META.telemetry.id,
    component: 'telemetry',
    title: PANEL_META.telemetry.title,
    position: { referencePanel: files, direction: 'right' },
    initialHeight: 165,
  });
  const terminal = api.addPanel({
    id: PANEL_META.terminal.id,
    component: 'terminal',
    title: 'train-a100 · bash',
    params: { terminalId: 'term-1' },
    position: { referencePanel: telemetry, direction: 'below' },
  });
  api.addPanel({
    id: PANEL_META.ports.id,
    component: 'ports',
    title: PANEL_META.ports.title,
    position: { referencePanel: terminal, direction: 'within' },
  });
  api.addPanel({
    id: PANEL_META.accounts.id,
    component: 'accounts',
    title: PANEL_META.accounts.title,
    position: { referencePanel: files, direction: 'within' },
  });
  files.api.setActive();
  terminal.api.setActive();
}

export function saveLayout(api: DockviewApi, storage: Storage = window.localStorage): void {
  try {
    const serialized = api.toJSON();
    storage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(serialized));
  } catch {
    // Ignore storage quota errors in demo mode
  }
}

export function loadSavedLayout(
  api: DockviewApi,
  storage: Storage = window.localStorage,
  fallbackPreset: LayoutPreset = 'ide',
): boolean {
  try {
    const raw = storage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) {
      applyPreset(api, fallbackPreset);
      return false;
    }
    const parsed = JSON.parse(raw) as SerializedDockview;
    api.fromJSON(parsed);
    if (api.panels.length === 0) {
      applyPreset(api, fallbackPreset);
      return false;
    }
    return true;
  } catch {
    try {
      storage.removeItem(LAYOUT_STORAGE_KEY);
    } catch {
      // Ignore
    }
    applyPreset(api, fallbackPreset);
    return false;
  }
}
