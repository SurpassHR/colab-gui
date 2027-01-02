import { ApiClient } from '../api/client';
import type { AppTemplate } from '../api/types';
import { DEFAULT_COMFYUI_TEMPLATE } from '../demo/demoTemplates';
import { t } from '../i18n';
import { getPlatformBridge } from '../platform/bridge';

const OVERRIDES_KEY = 'colab-gui:demo-template-overrides:v1';
const CHANNEL_NAME = 'colab-gui:templates';

export function readDemoTemplateOverrides(): Record<string, AppTemplate> {
  try {
    const raw = window.localStorage.getItem(OVERRIDES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, AppTemplate>;
  } catch {
    return {};
  }
}

function writeDemoTemplateOverrides(overrides: Record<string, AppTemplate>): void {
  try {
    window.localStorage.setItem(OVERRIDES_KEY, JSON.stringify(overrides));
  } catch {
    // Ignore storage quota errors
  }
}

export function applyDemoTemplateOverrides(templates: AppTemplate[]): AppTemplate[] {
  const overrides = readDemoTemplateOverrides();
  const seen = new Set<string>();
  const merged = templates.map((tpl) => {
    const override = overrides[tpl.id];
    if (!override) return tpl;
    seen.add(tpl.id);
    return override;
  });
  for (const [id, tpl] of Object.entries(overrides)) {
    if (!seen.has(id)) merged.push(tpl);
  }
  return merged;
}

export function notifyTemplateUpdated(templateId: string): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(CHANNEL_NAME);
    channel.postMessage({ type: 'template-updated', templateId });
    channel.close();
  } catch {
    // Ignore channel errors
  }
}

export function subscribeTemplateUpdated(onUpdate: (templateId: string) => void): () => void {
  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(CHANNEL_NAME);
      channel.onmessage = (event: MessageEvent) => {
        const data = event.data as { type?: string; templateId?: string } | null;
        if (data?.type === 'template-updated') onUpdate(data.templateId ?? '');
      };
    } catch {
      channel = null;
    }
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === OVERRIDES_KEY) onUpdate('');
  };
  window.addEventListener('storage', onStorage);
  return () => {
    channel?.close();
    window.removeEventListener('storage', onStorage);
  };
}

async function createLiveClient(): Promise<ApiClient | null> {
  const cfg = await getPlatformBridge().getBackendConfig();
  return cfg ? new ApiClient(cfg) : null;
}

function isTemplateObject(value: unknown): value is AppTemplate {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validateTemplate(template: unknown, expectedId: string): AppTemplate {
  if (!isTemplateObject(template)) {
    throw new Error(t('templateWindow.invalidTemplate'));
  }
  if (template.id && template.id !== expectedId) {
    throw new Error(t('templateWindow.idMismatch', { id: template.id, expected: expectedId }));
  }
  const normalized: AppTemplate = { ...template, id: expectedId };
  if (normalized.schemaVersion !== 1) {
    throw new Error(t('templateWindow.invalidSchemaVersion'));
  }
  if (!normalized.name || typeof normalized.name !== 'string') {
    throw new Error(t('templateWindow.missingName'));
  }
  if (!normalized.lifecycle || typeof normalized.lifecycle.startScript !== 'string') {
    throw new Error(t('templateWindow.missingStartScript'));
  }
  return normalized;
}

export async function loadTemplate(templateId: string): Promise<AppTemplate> {
  const client = await createLiveClient();
  if (client) return client.getTemplate(templateId);
  const demo = applyDemoTemplateOverrides([DEFAULT_COMFYUI_TEMPLATE]).find(
    (tpl) => tpl.id === templateId,
  );
  if (!demo) throw new Error(t('templateWindow.notFound', { id: templateId }));
  return demo;
}

export async function saveTemplate(templateId: string, template: unknown): Promise<AppTemplate> {
  const validated = validateTemplate(template, templateId);
  const client = await createLiveClient();
  let saved: AppTemplate;
  if (client) {
    saved = await client.upsertTemplate(validated);
  } else {
    const overrides = readDemoTemplateOverrides();
    overrides[validated.id] = validated;
    writeDemoTemplateOverrides(overrides);
    saved = validated;
  }
  notifyTemplateUpdated(saved.id);
  return saved;
}
