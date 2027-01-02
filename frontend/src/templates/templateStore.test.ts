import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyDemoTemplateOverrides,
  loadTemplate,
  readDemoTemplateOverrides,
  saveTemplate,
} from './templateStore';

const OVERRIDES_KEY = 'colab-gui:demo-template-overrides:v1';

beforeEach(() => {
  window.localStorage.removeItem(OVERRIDES_KEY);
});

describe('templateStore (demo mode)', () => {
  it('loads the built-in demo template', async () => {
    const template = await loadTemplate('comfyui');
    expect(template.id).toBe('comfyui');
    expect(template.lifecycle.startScript.length).toBeGreaterThan(0);
  });

  it('rejects unknown templates', async () => {
    await expect(loadTemplate('missing-id')).rejects.toThrow(/missing-id/);
  });

  it('persists edits as demo overrides and applies them to the list', async () => {
    const template = await loadTemplate('comfyui');
    const edited = { ...template, name: 'ComfyUI Edited' };
    const saved = await saveTemplate('comfyui', edited);
    expect(saved.name).toBe('ComfyUI Edited');

    expect(readDemoTemplateOverrides().comfyui.name).toBe('ComfyUI Edited');
    const reloaded = await loadTemplate('comfyui');
    expect(reloaded.name).toBe('ComfyUI Edited');

    const merged = applyDemoTemplateOverrides([template]);
    expect(merged.map((tpl) => tpl.name)).toEqual(['ComfyUI Edited']);
  });

  it('validates the template payload', async () => {
    await expect(saveTemplate('comfyui', null)).rejects.toThrow();
    await expect(saveTemplate('comfyui', { id: 'other' })).rejects.toThrow(/id/);
    const template = await loadTemplate('comfyui');
    await expect(saveTemplate('comfyui', { ...template, schemaVersion: 2 })).rejects.toThrow(
      /schemaVersion/,
    );
    await expect(
      saveTemplate('comfyui', { ...template, lifecycle: { ...template.lifecycle, startScript: 1 } }),
    ).rejects.toThrow(/startScript/);
  });
});
