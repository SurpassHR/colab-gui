import { describe, expect, test, vi } from 'vitest';
import type { DockviewApi } from 'dockview';
import { applyPreset, LAYOUT_STORAGE_KEY, loadSavedLayout } from './presets';

function makeFakeApi() {
  const panels: Array<{ id: string; component: string }> = [];
  const api = {
    panels,
    clear: vi.fn(() => {
      panels.length = 0;
    }),
    addPanel: vi.fn((opts: { id: string; component: string }) => {
      panels.push({ id: opts.id, component: opts.component });
      return {
        api: { setActive: vi.fn() },
      };
    }),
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

    const restored = loadSavedLayout(api, storage, 'ide');
    expect(restored).toBe(false);
    expect(panels.map((p) => p.component).sort()).toEqual([
      'accounts',
      'files',
      'ports',
      'telemetry',
      'terminal',
    ]);
  });

  test('applyPreset registers all 5 panel types for ide, workbench, and compact', () => {
    for (const preset of ['ide', 'workbench', 'compact'] as const) {
      const { api, panels } = makeFakeApi();
      applyPreset(api, preset);
      expect(panels.map((p) => p.component).sort()).toEqual([
        'accounts',
        'files',
        'ports',
        'telemetry',
        'terminal',
      ]);
    }
  });
});
