import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertCircle, Cpu, HardDrive, Loader2, Power, Rocket } from 'lucide-react';
import type { Accelerator, AppTemplate, DeploymentInfo, TemplateParam } from '../api/types';
import { isSessionLimitError } from '../api/errors';
import { ModalDialog } from '../components/ModalDialog';
import { Select } from '../components/Select';
import { useDemo } from '../demo/mockStore';
import { useT, type Translate } from '../i18n';

export interface NewSessionModalProps {
  open: boolean;
  defaultAccountId: string;
  defaultTemplateId?: string;
  onClose: () => void;
  onDeploymentStarted?: (deployment: DeploymentInfo) => void;
}

type CreationMode = 'blank' | 'template';
type ParamValues = Record<string, string | boolean>;

const ACCELERATORS: Array<{ id: Accelerator; label: string; rate: string }> = [
  { id: 'CPU', label: 'CPU', rate: '0.07 CU/hr' },
  { id: 'T4', label: 'T4 GPU', rate: '1.96 CU/hr' },
  { id: 'L4', label: 'L4 GPU', rate: '4.82 CU/hr' },
  { id: 'G4', label: 'G4 GPU', rate: '6.45 CU/hr' },
  { id: 'A100', label: 'A100 GPU', rate: '11.77 CU/hr' },
  { id: 'H100', label: 'H100 GPU', rate: '18.40 CU/hr' },
  { id: 'V5E1', label: 'TPU v5e-1', rate: '3.12 CU/hr' },
  { id: 'V6E1', label: 'TPU v6e-1', rate: '6.80 CU/hr' },
];

function categoryLabel(category: NonNullable<AppTemplate['category']>, t: Translate): string {
  switch (category) {
    case 'inference':
      return t('modals.newSession.categoryInference');
    case 'training':
      return t('modals.newSession.categoryTraining');
    case 'dev':
      return t('modals.newSession.categoryDev');
    default:
      return t('modals.newSession.categoryOther');
  }
}

function buildInitialParamValues(params?: TemplateParam[]): ParamValues {
  const initial: ParamValues = {};
  for (const param of params ?? []) {
    if (param.type === 'secret') {
      initial[param.key] = '';
    } else if (param.type === 'boolean') {
      initial[param.key] = Boolean(param.default);
    } else if (param.default !== undefined && param.default !== null) {
      initial[param.key] = String(param.default);
    } else {
      initial[param.key] = '';
    }
  }
  return initial;
}

function suggestSessionName(prefix: string | undefined, existingNames: Set<string>): string {
  const cleanPrefix = (prefix ?? '').trim();
  if (!cleanPrefix) return '';
  for (let i = 1; i <= 99; i += 1) {
    const candidate = `${cleanPrefix}-${String(i).padStart(2, '0')}`;
    if (!existingNames.has(candidate)) return candidate;
  }
  return `${cleanPrefix}-${Date.now().toString().slice(-4)}`;
}

function formatPortSummary(template: AppTemplate, t: Translate): string | null {
  if (!template.ports || template.ports.length === 0) return null;
  const ports = template.ports.map((p) => p.remotePort).join(', ');
  return t('modals.newSession.portsSummary', { ports });
}

function formatError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return String(err);
}

export function NewSessionModal({
  open,
  defaultAccountId,
  defaultTemplateId,
  onClose,
  onDeploymentStarted,
}: NewSessionModalProps) {
  const t = useT();
  const { accounts, templates, createSession, deployTemplate, apiClient, stopSession, reloadLiveState } = useDemo();
  const fieldIdPrefix = useId();
  const [mode, setMode] = useState<CreationMode>('blank');
  const [accountId, setAccountId] = useState(defaultAccountId || accounts[0]?.id || '');
  const [name, setName] = useState('');
  const [nameDirty, setNameDirty] = useState(false);
  const [accelerator, setAccelerator] = useState<Accelerator>('T4');
  const [highMem, setHighMem] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [paramValues, setParamValues] = useState<ParamValues>({});
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitLabel, setSubmitLabel] = useState('');
  const [createdSession, setCreatedSession] = useState<{ accountId: string; name: string } | null>(null);
  const [limitPrompt, setLimitPrompt] = useState<{ accountId: string; selectedNames: string[] } | null>(null);
  const [limitBusy, setLimitBusy] = useState(false);
  const [limitError, setLimitError] = useState<string | null>(null);
  const submitAttemptRef = useRef(0);
  const openedKeyRef = useRef('');

  const selectedTemplate = useMemo(() => {
    if (templates.length === 0) return undefined;
    return templates.find((t) => t.id === selectedTemplateId) ?? templates[0];
  }, [templates, selectedTemplateId]);

  const selectedAccount = useMemo(
    () => accounts.find((a) => a.id === accountId),
    [accounts, accountId],
  );

  const isAcceleratorEligible = useCallback(
    (accelId: Accelerator): boolean => {
      if (accelId === 'CPU') return true;
      const usage = selectedAccount?.usage;
      if (!usage) return true;
      const isTpu = accelId === 'V5E1' || accelId === 'V6E1';
      if (isTpu) {
        if (usage.ineligibleTpus?.includes(accelId)) return false;
        if (usage.eligibleTpus && usage.eligibleTpus.length > 0) {
          return usage.eligibleTpus.includes(accelId);
        }
        return true;
      }
      if (usage.ineligibleGpus?.includes(accelId)) return false;
      if (usage.eligibleGpus && usage.eligibleGpus.length > 0) {
        return usage.eligibleGpus.includes(accelId);
      }
      return true;
    },
    [selectedAccount],
  );

  useEffect(() => {
    if (!open || isAcceleratorEligible(accelerator)) return;
    const fallback = ACCELERATORS.find((item) => isAcceleratorEligible(item.id));
    if (fallback) setAccelerator(fallback.id);
  }, [open, accelerator, isAcceleratorEligible]);

  const existingSessionNames = useMemo(() => {
    return new Set((selectedAccount?.sessions ?? []).map((s) => s.name));
  }, [selectedAccount]);

  const applyTemplateDefaults = useCallback(
    (tpl: AppTemplate, keepCustomName: boolean) => {
      setSelectedTemplateId(tpl.id);
      setAccelerator(tpl.runtime?.accelerator ?? 'T4');
      setHighMem(Boolean(tpl.runtime?.highMem));
      setParamValues(buildInitialParamValues(tpl.params));
      if (!keepCustomName) {
        const suggested = suggestSessionName(tpl.runtime?.sessionNamePrefix, existingSessionNames);
        if (suggested) setName(suggested);
      }
      setError(null);
    },
    [existingSessionNames],
  );

  useEffect(() => {
    if (open && defaultAccountId) {
      setAccountId(defaultAccountId);
    }
  }, [open, defaultAccountId]);

  useEffect(() => {
    if (!open) return;
    setAccountId((prev) => prev || accounts[0]?.id || '');
  }, [open, accounts]);

  useEffect(() => {
    if (!open) return;
    if (defaultTemplateId && templates.length === 0) return;
    const openKey = `${defaultAccountId}|${defaultTemplateId ?? ''}`;
    if (openedKeyRef.current === openKey) return;
    openedKeyRef.current = openKey;
    if (!defaultTemplateId) return;
    const target = templates.find((tpl) => tpl.id === defaultTemplateId) ?? templates[0];
    if (target) {
      setMode('template');
      applyTemplateDefaults(target, false);
    }
  }, [open, defaultAccountId, defaultTemplateId, templates, applyTemplateDefaults]);

  useEffect(() => {
    if (!open) {
      openedKeyRef.current = '';
      submitAttemptRef.current += 1;
      setMode('blank');
      setName('');
      setNameDirty(false);
      setAccelerator('T4');
      setHighMem(false);
      setSelectedTemplateId('');
      setParamValues({});
      setError(null);
      setSubmitting(false);
      setSubmitLabel('');
      setCreatedSession(null);
      setLimitPrompt(null);
      setLimitBusy(false);
      setLimitError(null);
    }
  }, [open]);

  useEffect(() => {
    return () => {
      submitAttemptRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (open && mode === 'template' && selectedTemplate && !selectedTemplateId) {
      applyTemplateDefaults(selectedTemplate, nameDirty);
    }
  }, [open, mode, selectedTemplate, selectedTemplateId, nameDirty, applyTemplateDefaults]);

  const handleModeChange = (nextMode: CreationMode) => {
    if (nextMode === mode) return;
    setMode(nextMode);
    setError(null);
    if (nextMode === 'template') {
      const target = selectedTemplate ?? templates[0];
      if (target) {
        applyTemplateDefaults(target, nameDirty);
      }
    } else {
      setParamValues({});
      setCreatedSession(null);
    }
  };

  const handleSelectTemplate = (tpl: AppTemplate) => {
    if (tpl.id === selectedTemplate?.id) return;
    setCreatedSession(null);
    applyTemplateDefaults(tpl, nameDirty);
  };

  const handleParamChange = (key: string, value: string | boolean) => {
    setParamValues((prev) => ({ ...prev, [key]: value }));
    if (error) setError(null);
  };

  const promptSessionLimit = (targetAccountId: string) => {
    const targetAccount = accounts.find((a) => a.id === targetAccountId);
    const firstSession = targetAccount?.sessions[0]?.name;
    setLimitPrompt({
      accountId: targetAccountId,
      selectedNames: firstSession ? [firstSession] : [],
    });
    setLimitError(null);
    setError(null);
    if (apiClient) void reloadLiveState();
  };

  const runSubmit = async () => {
    if (!accountId || submitting) return;

    if (mode === 'template') {
      if (!selectedTemplate) {
        setError(t('modals.newSession.selectTemplateError'));
        return;
      }

      const deployParams: Record<string, unknown> = {};
      for (const param of selectedTemplate.params ?? []) {
        const raw = paramValues[param.key];
        if (param.type === 'boolean') {
          deployParams[param.key] = Boolean(raw);
          continue;
        }
        const strVal = typeof raw === 'string' ? raw : '';
        if (param.type === 'number') {
          const trimmed = strVal.trim();
          if (!trimmed) {
            if (param.required) {
              setError(t('modals.newSession.requiredParam', { label: param.label || param.key }));
              return;
            }
            continue;
          }
          const num = Number(trimmed);
          if (!Number.isFinite(num)) {
            setError(t('modals.newSession.invalidNumber', { label: param.label || param.key }));
            return;
          }
          deployParams[param.key] = num;
          continue;
        }
        if (param.type === 'secret') {
          if (!strVal.trim()) {
            if (param.required) {
              setError(t('modals.newSession.requiredParam', { label: param.label || param.key }));
              return;
            }
            continue;
          }
          deployParams[param.key] = strVal;
          continue;
        }
        if (!strVal.trim() && param.required) {
          setError(t('modals.newSession.requiredParam', { label: param.label || param.key }));
          return;
        }
        deployParams[param.key] = strVal;
      }

      setError(null);
      setLimitPrompt(null);
      setLimitError(null);
      setSubmitting(true);
      const attemptId = submitAttemptRef.current + 1;
      submitAttemptRef.current = attemptId;
      const isStale = () => submitAttemptRef.current !== attemptId;

      try {
        let activeSession =
          createdSession && createdSession.accountId === accountId ? createdSession : null;

        if (!activeSession) {
          setSubmitLabel(t('modals.newSession.requestingSession'));
          let session: Awaited<ReturnType<typeof createSession>>;
          try {
            session = await createSession(accountId, name, accelerator, highMem);
          } catch (err) {
            if (isStale()) return;
            if (isSessionLimitError(err)) {
              promptSessionLimit(accountId);
              return;
            }
            setError(formatError(err));
            return;
          }
          if (isStale()) return;
          if (!session) {
            setError(t('modals.newSession.requestFailed'));
            return;
          }
          activeSession = { accountId, name: session.name };
          setCreatedSession(activeSession);
        }

        setSubmitLabel(t('modals.newSession.startingDeploy'));
        let deployment: Awaited<ReturnType<typeof deployTemplate>>;
        try {
          deployment = await deployTemplate(activeSession.accountId, activeSession.name, {
            templateId: selectedTemplate.id,
            ...(Object.keys(deployParams).length > 0 ? { params: deployParams } : {}),
          });
        } catch (err) {
          if (!isStale()) {
            setError(
              t('modals.newSession.deployFailedWithReason', {
                name: activeSession.name,
                error: formatError(err),
              }),
            );
          }
          return;
        }
        if (isStale()) return;
        if (!deployment) {
          setError(t('modals.newSession.deployFailed', { name: activeSession.name }));
          return;
        }
        setCreatedSession(null);
        onDeploymentStarted?.(deployment);
        onClose();
      } finally {
        if (!isStale()) {
          setSubmitting(false);
          setSubmitLabel('');
        }
      }
      return;
    }

    setError(null);
    setLimitPrompt(null);
    setLimitError(null);
    setSubmitting(true);
    setSubmitLabel(t('modals.newSession.requestingSession'));
    const attemptId = submitAttemptRef.current + 1;
    submitAttemptRef.current = attemptId;
    const isStale = () => submitAttemptRef.current !== attemptId;
    try {
      const session = await createSession(accountId, name, accelerator, highMem);
      if (isStale()) return;
      if (!session) {
        setError(t('modals.newSession.requestFailed'));
        return;
      }
      onClose();
    } catch (err) {
      if (isStale()) return;
      if (isSessionLimitError(err)) {
        promptSessionLimit(accountId);
        return;
      }
      setError(formatError(err));
    } finally {
      if (!isStale()) {
        setSubmitting(false);
        setSubmitLabel('');
      }
    }
  };

  const confirmCloseAndRetry = async () => {
    if (!limitPrompt || limitBusy) return;
    if (limitPrompt.selectedNames.length === 0) {
      setLimitError(t('modals.newSession.selectAtLeastOne'));
      return;
    }
    const targetAccountId = limitPrompt.accountId;
    const selectedNames = [...limitPrompt.selectedNames];
    setLimitBusy(true);
    setLimitError(null);
    const failures: string[] = [];
    try {
      if (apiClient) {
        const results = await Promise.allSettled(
          selectedNames.map((sessionName) => apiClient.stopSession(targetAccountId, sessionName)),
        );
        results.forEach((result, index) => {
          if (result.status === 'rejected') {
            failures.push(`${selectedNames[index]}: ${formatError(result.reason)}`);
          }
        });
        await reloadLiveState();
      } else {
        for (const sessionName of selectedNames) {
          stopSession(targetAccountId, sessionName);
        }
      }
    } catch (err) {
      failures.push(formatError(err));
    }
    if (failures.length > 0) {
      setLimitError(t('modals.newSession.closeFailed', { failures: failures.join('；') }));
      setLimitBusy(false);
      return;
    }
    setCreatedSession(null);
    setLimitPrompt(null);
    setLimitBusy(false);
    setError(null);
    await runSubmit();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await runSubmit();
  };

  const toggleLimitSession = (sessionName: string) => {
    setLimitPrompt((prev) => {
      if (!prev) return prev;
      const exists = prev.selectedNames.includes(sessionName);
      return {
        ...prev,
        selectedNames: exists
          ? prev.selectedNames.filter((item) => item !== sessionName)
          : [...prev.selectedNames, sessionName],
      };
    });
    setLimitError(null);
  };

  const limitAccount = limitPrompt ? accounts.find((a) => a.id === limitPrompt.accountId) : undefined;
  const limitSessions = limitAccount?.sessions ?? [];

  return (
    <ModalDialog
      open={open}
      title={t('modals.newSession.title')}
      subtitle={t('modals.newSession.subtitle')}
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div
          className="grid grid-cols-2 gap-1 rounded-md bg-canvas p-1"
          role="group"
          aria-label={t('modals.newSession.creationMode')}
        >
          <button
            type="button"
            aria-pressed={mode === 'blank'}
            onClick={() => handleModeChange('blank')}
            className={`h-8 rounded text-xs font-medium transition-colors ${
              mode === 'blank'
                ? 'bg-amber-soft text-text-primary'
                : 'text-text-secondary hover:bg-hover hover:text-text-primary'
            }`}
          >
            {t('modals.newSession.modeBlank')}
          </button>
          <button
            type="button"
            aria-pressed={mode === 'template'}
            onClick={() => handleModeChange('template')}
            className={`h-8 rounded text-xs font-medium transition-colors ${
              mode === 'template'
                ? 'bg-amber-soft text-text-primary'
                : 'text-text-secondary hover:bg-hover hover:text-text-primary'
            }`}
          >
            {t('modals.newSession.modeTemplate')}
          </button>
        </div>

        {mode === 'template' && (
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-text-secondary">{t('modals.newSession.appTemplate')}</label>
            {templates.length === 0 ? (
              <div className="rounded-md bg-canvas px-3 py-3 text-xs text-text-muted">
                {t('modals.newSession.noTemplates')}
              </div>
            ) : (
              <div className="grid max-h-44 grid-cols-1 gap-2 overflow-y-auto pr-0.5">
                {templates.map((tpl) => {
                  const selected = tpl.id === selectedTemplate?.id;
                  const categoryLabelText = categoryLabel(
                    tpl.category ?? 'other',
                    t,
                  );
                  const portSummary = formatPortSummary(tpl, t);
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => handleSelectTemplate(tpl)}
                      className={`rounded-md px-3 py-2.5 text-left transition-colors ${
                        selected
                          ? 'bg-amber-soft text-text-primary'
                          : 'bg-canvas text-text-secondary hover:bg-hover hover:text-text-primary'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-text-primary">{tpl.name}</span>
                        <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                          <span className="rounded bg-raised px-1.5 py-0.5 text-text-secondary">
                            {categoryLabelText}
                          </span>
                          {tpl.runtime?.accelerator && (
                            <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-text-secondary">
                              {tpl.runtime.accelerator}
                            </span>
                          )}
                          {tpl.runtime?.requireDrive && (
                            <span className="inline-flex items-center gap-1 rounded bg-raised px-1.5 py-0.5 text-amber-accent">
                              <HardDrive className="h-2.5 w-2.5" />
                              {t('modals.newSession.requireDrive')}
                            </span>
                          )}
                          {portSummary && (
                            <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-text-muted">
                              {portSummary}
                            </span>
                          )}
                        </div>
                      </div>
                      {tpl.description && (
                        <div className="mt-1 line-clamp-2 text-[11px] text-text-muted">
                          {tpl.description}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-text-secondary">{t('modals.newSession.googleAccount')}</label>
            <Select
              value={accountId}
              onChange={(nextAccountId) => {
                setAccountId(nextAccountId);
                setCreatedSession(null);
                setLimitPrompt(null);
                setLimitError(null);
              }}
              options={accounts.map((a) => ({
                value: a.id,
                label: `${a.email}${a.usage.tierLabel ? ` · ${a.usage.tierLabel}` : ''} (${a.usage.paidComputeUnitsBalance.toFixed(1)} CU)`,
              }))}
              filterable
              placeholder={t('modals.newSession.selectAccount')}
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-text-secondary">{t('modals.newSession.sessionName')}</label>
            <input
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setNameDirty(true);
                setCreatedSession(null);
              }}
              placeholder={t('modals.newSession.sessionNamePlaceholder')}
              className="h-9 w-full rounded-md bg-canvas px-3 font-mono text-xs text-text-primary focus:bg-raised focus:outline-none"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label className="block text-xs font-medium text-text-secondary">{t('modals.newSession.accelerator')}</label>
            {selectedAccount?.usage.tierLabel && (
              <span className="text-[11px] text-text-muted">
                {t('modals.newSession.currentAccount', { tier: selectedAccount.usage.tierLabel })}
                {selectedAccount.usage.eligibleGpus?.length
                  ? t('modals.newSession.eligibleGpus', {
                      gpus: selectedAccount.usage.eligibleGpus.join(' / '),
                    })
                  : ''}
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {ACCELERATORS.map((item) => {
              const eligible = isAcceleratorEligible(item.id);
              const selected = accelerator === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={!eligible}
                  aria-pressed={selected}
                  title={
                    eligible
                      ? `${item.label} · ${item.rate}`
                      : t('modals.newSession.acceleratorUnavailable', {
                          tier: selectedAccount?.usage.tierLabel ?? t('modals.newSession.tierRestricted'),
                          label: item.label,
                        })
                  }
                  onClick={() => {
                    if (!eligible) return;
                    setAccelerator(item.id);
                    setCreatedSession(null);
                  }}
                  className={`rounded-md px-2.5 py-2 text-left transition-colors ${
                    !eligible
                      ? 'cursor-not-allowed bg-canvas/45 text-text-muted opacity-50'
                      : selected
                        ? 'bg-amber-soft text-text-primary'
                        : 'bg-canvas text-text-secondary hover:bg-hover hover:text-text-primary'
                  }`}
                >
                  <div className="font-mono text-xs font-semibold">{item.label}</div>
                  <div className="mt-0.5 text-[10.5px] tabular-nums text-text-muted">
                    {eligible ? item.rate : t('modals.newSession.unavailableForTier')}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <label className="flex cursor-pointer items-center justify-between rounded-md bg-canvas/70 px-3 py-2.5 text-xs">
          <div>
            <div className="font-medium text-text-primary">{t('modals.newSession.highMemTitle')}</div>
            <div className="text-[11px] text-text-muted">{t('modals.newSession.highMemDesc')}</div>
          </div>
          <input
            type="checkbox"
            checked={highMem}
            onChange={(e) => {
              setHighMem(e.target.checked);
              setCreatedSession(null);
            }}
            className="h-4 w-4 accent-amber-accent"
          />
        </label>

        {mode === 'template' && selectedTemplate?.params && selectedTemplate.params.length > 0 && (
          <div className="space-y-2.5 rounded-md bg-canvas/50 p-3">
            <div className="text-xs font-medium text-text-secondary">{t('modals.newSession.templateParams')}</div>
            {selectedTemplate.params.map((param) => {
              const inputId = `${fieldIdPrefix}-${param.key}`;
              const labelText = param.label || param.key;
              if (param.type === 'boolean') {
                return (
                  <label
                    key={param.key}
                    htmlFor={inputId}
                    className="flex cursor-pointer items-center justify-between gap-3 rounded-md bg-canvas/80 px-3 py-2 text-xs"
                  >
                    <div>
                      <div className="font-medium text-text-primary">
                        {labelText}
                        {param.required && <span className="ml-1 text-amber-accent">*</span>}
                      </div>
                      {param.description && (
                        <div className="text-[11px] text-text-muted">{param.description}</div>
                      )}
                    </div>
                    <input
                      id={inputId}
                      type="checkbox"
                      checked={Boolean(paramValues[param.key])}
                      onChange={(e) => handleParamChange(param.key, e.target.checked)}
                      className="h-4 w-4 accent-amber-accent"
                    />
                  </label>
                );
              }
              return (
                <div key={param.key} className="space-y-1">
                  <label htmlFor={inputId} className="block text-xs font-medium text-text-secondary">
                    {labelText}
                    {param.required && <span className="ml-1 text-amber-accent">*</span>}
                  </label>
                  <input
                    id={inputId}
                    type={param.type === 'secret' ? 'password' : param.type === 'number' ? 'number' : 'text'}
                    autoComplete={param.type === 'secret' ? 'off' : undefined}
                    value={typeof paramValues[param.key] === 'string' ? (paramValues[param.key] as string) : ''}
                    onChange={(e) => handleParamChange(param.key, e.target.value)}
                    placeholder={param.description || param.key}
                    className="h-9 w-full rounded-md bg-canvas px-3 font-mono text-xs text-text-primary focus:bg-raised focus:outline-none"
                  />
                  {param.description && (
                    <div className="text-[11px] text-text-muted">{param.description}</div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {limitPrompt && (
          <div
            role="alertdialog"
            aria-label={t('modals.newSession.sessionFullAria')}
            className="space-y-3 rounded-md border border-amber-accent/40 bg-amber-soft px-3 py-3 text-xs"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-accent" />
              <div className="min-w-0">
                <div className="font-semibold text-text-primary">{t('modals.newSession.sessionFullTitle')}</div>
                <div className="mt-0.5 leading-relaxed text-text-secondary">
                  {name.trim()
                    ? t('modals.newSession.sessionFullBodyNamed', { name: name.trim() })
                    : t('modals.newSession.sessionFullBody')}
                </div>
              </div>
            </div>
            {limitSessions.length > 0 ? (
              <div className="space-y-1.5">
                {limitSessions.map((session) => {
                  const checked = limitPrompt.selectedNames.includes(session.name);
                  return (
                    <label
                      key={session.name}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-md bg-canvas/70 px-2.5 py-2"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleLimitSession(session.name)}
                          className="h-3.5 w-3.5 accent-amber-accent"
                        />
                        <span className="truncate font-mono text-text-primary">{session.name}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5 text-[10.5px] text-text-secondary">
                        <span className="rounded bg-raised px-1.5 py-0.5 font-mono">
                          {session.accelerator}
                        </span>
                        {session.remoteOnly && (
                          <span className="rounded bg-raised px-1.5 py-0.5">{t('modals.newSession.remoteOnly')}</span>
                        )}
                      </span>
                    </label>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-md bg-canvas/70 px-2.5 py-2 text-text-muted">
                {t('modals.newSession.noRunningSessions')}
              </div>
            )}
            {limitError && (
              <div role="alert" className="rounded-md bg-red-500/10 px-2.5 py-2 text-red-400">
                {limitError}
              </div>
            )}
            <div className="flex items-center justify-end gap-2">
              {apiClient && (
                <button
                  type="button"
                  disabled={limitBusy}
                  onClick={() => void reloadLiveState()}
                  className="h-7 rounded-md px-2.5 text-[11px] text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:opacity-50"
                >
                  {t('modals.newSession.refreshList')}
                </button>
              )}
              <button
                type="button"
                disabled={limitBusy}
                onClick={() => {
                  setLimitPrompt(null);
                  setLimitError(null);
                }}
                className="h-7 rounded-md px-2.5 text-[11px] text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:opacity-50"
              >
                {t('modals.newSession.cancel')}
              </button>
              <button
                type="button"
                disabled={limitBusy || limitPrompt.selectedNames.length === 0}
                onClick={() => void confirmCloseAndRetry()}
                className="inline-flex h-7 items-center gap-1.5 rounded-md bg-amber-accent px-2.5 text-[11px] font-semibold text-[#111419] transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {limitBusy ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Power className="h-3 w-3" />
                )}
                {limitPrompt.selectedNames.length > 0
                  ? t('modals.newSession.closeSelectedAndContinueCount', {
                      count: limitPrompt.selectedNames.length,
                    })
                  : t('modals.newSession.closeSelectedAndContinue')}
              </button>
            </div>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md bg-red-500/10 px-3 py-2 text-xs text-red-400"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 break-words">{error}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={submitting || limitBusy}
            onClick={onClose}
            className="h-8 rounded-md px-3 text-xs text-text-secondary transition-colors hover:bg-hover hover:text-text-primary disabled:opacity-50"
          >
            {t('modals.newSession.cancel')}
          </button>
          <button
            type="submit"
            disabled={submitting || limitBusy || Boolean(limitPrompt) || (mode === 'template' && !selectedTemplate)}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-amber-accent px-3.5 text-xs font-semibold text-[#111419] transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            {submitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {submitLabel || t('modals.newSession.requestingSession')}
              </>
            ) : mode === 'template' ? (
              <>
                <Rocket className="h-3.5 w-3.5" />
                {t('modals.newSession.createAndDeploy')}
              </>
            ) : (
              <>
                <Cpu className="h-3.5 w-3.5" />
                {t('modals.newSession.createSession')}
              </>
            )}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
