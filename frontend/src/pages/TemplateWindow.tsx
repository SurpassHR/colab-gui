import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Braces, Loader2, RefreshCw, Save } from 'lucide-react';
import { DemoProvider } from '../demo/mockStore';
import { useT } from '../i18n';
import { loadTemplate, saveTemplate } from '../templates/templateStore';

const CodeMirrorTextEditor = lazy(() => import('../components/CodeMirrorTextEditor'));

function serializeTemplate(template: unknown): string {
  return `${JSON.stringify(template, null, 2)}\n`;
}

function parseJsonError(text: string): string | null {
  try {
    JSON.parse(text);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

function TemplateWindowContent() {
  const t = useT();
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const templateId = params.get('templateId') ?? '';
  const isMac = /Mac/i.test(navigator.platform);
  const shortcut = isMac ? '⌘S' : 'Ctrl+S';

  const [text, setText] = useState('');
  const [originalText, setOriginalText] = useState('');
  const [templateName, setTemplateName] = useState('');
  const [loading, setLoading] = useState(Boolean(templateId));
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    if (!templateId) return;
    setLoading(true);
    setLoadError(null);
    setSaveError(null);
    setSaved(false);
    try {
      const template = await loadTemplate(templateId);
      const nextText = serializeTemplate(template);
      setText(nextText);
      setOriginalText(nextText);
      setTemplateName(template.name ?? '');
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [templateId]);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = !loading && !loadError && text !== originalText;
  const parseError = useMemo(() => (text ? parseJsonError(text) : null), [text]);

  const handleChange = useCallback((value: string) => {
    setText(value);
    setSaved(false);
    setSaveError(null);
  }, []);

  const handleSave = useCallback(async () => {
    if (!templateId || loading || loadError || saving || !dirty) return;
    if (parseError) {
      setSaveError(t('templateWindow.parseError'));
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const parsed = JSON.parse(text) as unknown;
      const result = await saveTemplate(templateId, parsed);
      setOriginalText(text);
      setTemplateName(result.name ?? templateName);
      setSaved(true);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSaveError(t('templateWindow.saveFailed', { message }));
    } finally {
      setSaving(false);
    }
  }, [dirty, loadError, loading, parseError, saving, t, templateId, templateName, text]);

  const handleFormat = () => {
    if (parseError) return;
    setText(serializeTemplate(JSON.parse(text)));
    setSaved(false);
  };

  const title = templateName ? `${templateName} · ${t('templateWindow.title')}` : t('templateWindow.title');

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#101318] text-text-primary">
      <div
        className={`app-drag flex h-8 shrink-0 items-center gap-3 border-b border-[#252c38] bg-[#151920] text-[11px] text-text-muted ${
          isMac ? 'pl-20' : 'pl-3'
        } pr-3`}
      >
        <span className="truncate font-semibold text-text-secondary">{title}</span>
        {templateId && <span className="truncate font-mono">{templateId}</span>}
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#252c38] bg-[#151920] px-3 py-1.5 text-[11px]">
        <div className="flex min-w-0 items-center gap-2">
          {dirty && (
            <span className="shrink-0 rounded bg-amber-soft px-1.5 py-0.5 text-[10px] font-medium text-amber-accent">
              {t('templateWindow.unsaved')}
            </span>
          )}
          {saved && !dirty && (
            <span className="shrink-0 rounded bg-teal-soft px-1.5 py-0.5 text-[10px] font-medium text-teal-accent">
              {t('templateWindow.saved')}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={loading || Boolean(loadError) || saving}
            onClick={() => void load()}
            className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded px-2 text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RefreshCw className="h-3 w-3" />
            {t('templateWindow.reload')}
          </button>
          <button
            type="button"
            disabled={loading || Boolean(loadError) || Boolean(parseError)}
            onClick={handleFormat}
            className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded px-2 text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Braces className="h-3 w-3" />
            {t('templateWindow.format')}
          </button>
          <button
            type="button"
            disabled={loading || Boolean(loadError) || !dirty || saving || Boolean(parseError)}
            title={t('templateWindow.saveShortcut', { shortcut })}
            onClick={() => void handleSave()}
            className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded bg-amber-accent px-2.5 font-semibold text-[#111419] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
            {saving ? t('templateWindow.saving') : t('templateWindow.save')}
          </button>
        </div>
      </div>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        {!templateId ? (
          <div className="flex h-full items-center justify-center px-4 text-xs text-text-muted">
            {t('templateWindow.missingId')}
          </div>
        ) : loading ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-text-secondary">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t('templateWindow.loading')}
          </div>
        ) : loadError ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-4 text-center">
            <div className="max-w-lg break-all rounded-md bg-danger-soft px-3 py-2 text-xs text-danger">
              {t('templateWindow.loadFailed', { message: loadError })}
            </div>
            <button
              type="button"
              onClick={() => void load()}
              className="rounded-md border border-[#323c4c] bg-raised px-3 py-1.5 text-xs text-text-primary hover:bg-hover"
            >
              {t('templateWindow.reload')}
            </button>
          </div>
        ) : (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center gap-2 text-xs text-text-secondary">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t('templateWindow.loading')}
              </div>
            }
          >
            <CodeMirrorTextEditor
              value={text}
              language="json"
              path={`template:${templateId}`}
              onChange={handleChange}
              onSave={() => void handleSave()}
            />
          </Suspense>
        )}
      </div>

      {(parseError || saveError) && (
        <div className="shrink-0 border-t border-[#3a2a2d] bg-[#291b1e] px-3 py-1.5 font-mono text-[11px] text-danger">
          {saveError ?? t('templateWindow.invalidJson', { message: parseError ?? '' })}
        </div>
      )}
    </div>
  );
}

export function TemplateWindow() {
  return (
    <DemoProvider>
      <TemplateWindowContent />
    </DemoProvider>
  );
}
