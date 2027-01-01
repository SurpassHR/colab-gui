import { describe, expect, test, vi } from 'vitest';
import type { DockviewApi } from 'dockview';
import {
  applyPreset,
  LAYOUT_STORAGE_KEY,
  loadSavedLayout,
  PANEL_META,
  resetTerminalPanelsToWelcome,
} from './presets';

function makeFakeApi() {
  const panels: Array<{
    id: string;
    component: string;
    minimumWidth?: number;
    minimumHeight?: number;
  }> = [];
  const api = {
    panels,
    clear: vi.fn(() => {
      panels.length = 0;
    }),
    addPanel: vi.fn(
      (opts: {
        id: string;
        component: string;
        minimumWidth?: number;
        minimumHeight?: number;
      }) => {
        panels.push({
          id: opts.id,
          component: opts.component,
          minimumWidth: opts.minimumWidth,
          minimumHeight: opts.minimumHeight,
        });
        return {
          api: { setActive: vi.fn(), setConstraints: vi.fn() },
        };
      },
    ),
    fromJSON: vi.fn(() => {
      throw new Error('corrupt schema');
    }),
    toJSON: vi.fn(() => ({ grid: {} })),
  };
  return { api: api as unknown as DockviewApi, panels };
}

describe('Dockview presets', () => {
  test('TestLayoutCorruptedStorageFallsBackToPreset', () => {
    const { api, panels } = makeFakeApi();
    const map = new Map<string, string>([[LAYOUT_STORAGE_KEY, '{broken json']]);
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
      clear: () => map.clear(),
      key: () => null,
      length: map.size,
    } as Storage;

    const restored = loadSavedLayout(api, storage);
    expect(restored).toBe(false);
    expect(panels.map((p) => p.component).sort()).toEqual([
      'accounts',
      'files',
      'ports',
      'telemetry',
      'terminal',
    ]);
  });

  test('applyPreset registers all 5 panel types with minimum size constraints', () => {
    const { api, panels } = makeFakeApi();
    applyPreset(api);
    expect(panels.map((p) => p.component).sort()).toEqual([
      'accounts',
      'files',
      'ports',
      'telemetry',
      'terminal',
    ]);
    for (const panel of panels) {
      expect(panel.minimumWidth).toBeGreaterThan(0);
      if (panel.component !== 'telemetry') {
        expect(panel.minimumHeight).toBeGreaterThan(0);
      } else {
        expect(panel.minimumHeight).toBeUndefined();
      }
    }
  });

  test('resetTerminalPanelsToWelcome preserves layout while resetting terminals to welcome state', () => {
    const updateParameters = vi.fn();
    const setTitle = vi.fn();
    const removePanel = vi.fn();
    const panels = [
      {
        id: PANEL_META.accounts.id,
        view: { contentComponent: 'accounts' },
        api: { updateParameters: vi.fn(), setTitle: vi.fn() },
      },
      {
        id: PANEL_META.terminal.id,
        view: { contentComponent: 'terminal' },
        api: { updateParameters, setTitle },
      },
      {
        id: 'panel-terminal-2',
        view: { contentComponent: 'terminal' },
        api: { updateParameters: vi.fn(), setTitle: vi.fn() },
      },
    ];
    const api = { panels, removePanel } as unknown as DockviewApi;

    resetTerminalPanelsToWelcome(api);

    expect(updateParameters).toHaveBeenCalledWith({
      terminalId: '',
      accountId: undefined,
      sessionName: undefined,
    });
    expect(setTitle).toHaveBeenCalledWith(PANEL_META.terminal.title);
    expect(removePanel).toHaveBeenCalledTimes(1);
    expect(removePanel).toHaveBeenCalledWith(panels[2]);
  });
});
