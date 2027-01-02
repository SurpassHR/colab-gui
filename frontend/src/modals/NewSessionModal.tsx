import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertCircle, Cpu, HardDrive, Loader2, Power, Rocket } from 'lucide-react';
import type { Accelerator, AppTemplate, DeploymentInfo, TemplateParam } from '../api/types';
import { isSessionLimitError } from '../api/errors';
import { ModalDialog } from '../components/ModalDialog';
import { Select } from '../components/Select';
import { useDemo } from '../demo/mockStore';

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

const CATEGORY_LABELS: Record<NonNullable<AppTemplate['category']>, string> = {
  inference: '推理',
  training: '训练',
  dev: '开发',
  other: '其他',
};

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

function formatPortSummary(template: AppTemplate): string | null {
  if (!template.ports || template.ports.length === 0) return null;
  const ports = template.ports.map((p) => p.remotePort).join(', ');
  return `端口 ${ports}`;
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
        setError('请选择一个应用模板。');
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
              setError(`请填写必填参数：${param.label || param.key}`);
              return;
            }
            continue;
          }
          const num = Number(trimmed);
          if (!Number.isFinite(num)) {
            setError(`参数 ${param.label || param.key} 必须是有效数字`);
            return;
          }
          deployParams[param.key] = num;
          continue;
        }
        if (param.type === 'secret') {
          if (!strVal.trim()) {
            if (param.required) {
              setError(`请填写必填参数：${param.label || param.key}`);
              return;
            }
            continue;
          }
          deployParams[param.key] = strVal;
          continue;
        }
        if (!strVal.trim() && param.required) {
          setError(`请填写必填参数：${param.label || param.key}`);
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
          setSubmitLabel('正在申请会话…');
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
            setError('申请会话失败，请检查账号状态或稍后重试。');
            return;
          }
          activeSession = { accountId, name: session.name };
          setCreatedSession(activeSession);
        }

        setSubmitLabel('正在启动部署…');
        let deployment: Awaited<ReturnType<typeof deployTemplate>>;
        try {
          deployment = await deployTemplate(activeSession.accountId, activeSession.name, {
            templateId: selectedTemplate.id,
            ...(Object.keys(deployParams).length > 0 ? { params: deployParams } : {}),
          });
        } catch (err) {
          if (!isStale()) {
            setError(`会话 ${activeSession.name} 已创建，但启动模板部署失败：${formatError(err)}`);
          }
          return;
        }
        if (isStale()) return;
        if (!deployment) {
          setError(`会话 ${activeSession.name} 已创建，但启动模板部署失败。`);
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
    setSubmitLabel('正在申请会话…');
    const attemptId = submitAttemptRef.current + 1;
    submitAttemptRef.current = attemptId;
    const isStale = () => submitAttemptRef.current !== attemptId;
    try {
      const session = await createSession(accountId, name, accelerator, highMem);
      if (isStale()) return;
      if (!session) {
        setError('申请会话失败，请检查账号状态或稍后重试。');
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
      setLimitError('请选择至少一个要关闭的已有会话。');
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
      setLimitError(`关闭会话失败：${failures.join('；')}`);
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
      title="申请新的 Colab 会话"
      subtitle="调用 colab --auth=adc --config <account>/sessions.json new。"
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div
          className="grid grid-cols-2 gap-1 rounded-md bg-canvas p-1"
          role="group"
          aria-label="创建方式"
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
            空白创建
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
            模板创建
          </button>
        </div>

        {mode === 'template' && (
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-text-secondary">应用模板</label>
            {templates.length === 0 ? (
              <div className="rounded-md bg-canvas px-3 py-3 text-xs text-text-muted">
                暂无可用模板，请先通过 MCP 创建模板或刷新模板列表。
              </div>
            ) : (
              <div className="grid max-h-44 grid-cols-1 gap-2 overflow-y-auto pr-0.5">
                {templates.map((tpl) => {
                  const selected = tpl.id === selectedTemplate?.id;
                  const categoryLabel = CATEGORY_LABELS[tpl.category ?? 'other'] ?? CATEGORY_LABELS.other;
                  const portSummary = formatPortSummary(tpl);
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
                            {categoryLabel}
                          </span>
                          {tpl.runtime?.accelerator && (
                            <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-text-secondary">
                              {tpl.runtime.accelerator}
                            </span>
                          )}
                          {tpl.runtime?.requireDrive && (
                            <span className="inline-flex items-center gap-1 rounded bg-raised px-1.5 py-0.5 text-amber-accent">
                              <HardDrive className="h-2.5 w-2.5" />
                              需要 Drive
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
            <label className="block text-xs font-medium text-text-secondary">所属 Google 账号</label>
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
              placeholder="选择 Google 账号"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-text-secondary">会话名称</label>
            <input
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setNameDirty(true);
                setCreatedSession(null);
              }}
              placeholder="例如：my-session"
              className="h-9 w-full rounded-md bg-canvas px-3 font-mono text-xs text-text-primary focus:bg-raised focus:outline-none"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label className="block text-xs font-medium text-text-secondary">加速器规格</label>
            {selectedAccount?.usage.tierLabel && (
              <span className="text-[11px] text-text-muted">
                当前账户：{selectedAccount.usage.tierLabel}
                {selectedAccount.usage.eligibleGpus?.length
                  ? `（可用 ${selectedAccount.usage.eligibleGpus.join(' / ')}）`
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
                      : `当前账户档位（${selectedAccount?.usage.tierLabel ?? '受限'}）不可申请 ${item.label}`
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
                    {eligible ? item.rate : '当前档位不可用'}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <label className="flex cursor-pointer items-center justify-between rounded-md bg-canvas/70 px-3 py-2.5 text-xs">
          <div>
            <div className="font-medium text-text-primary">请求 High-RAM 高内存规格</div>
            <div className="text-[11px] text-text-muted">需要 Colab Pro / Pro+ 权益（L4 / TPU 忽略此项）</div>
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
            <div className="text-xs font-medium text-text-secondary">模板参数</div>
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
            aria-label="会话已满"
            className="space-y-3 rounded-md border border-amber-accent/40 bg-amber-soft px-3 py-3 text-xs"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-accent" />
              <div className="min-w-0">
                <div className="font-semibold text-text-primary">当前账号会话已满</div>
                <div className="mt-0.5 leading-relaxed text-text-secondary">
                  选择要关闭的已有会话，关闭后会自动继续创建新会话
                  {name.trim() ? `「${name.trim()}」` : ''}。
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
                          <span className="rounded bg-raised px-1.5 py-0.5">远端</span>
                        )}
                      </span>
                    </label>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-md bg-canvas/70 px-2.5 py-2 text-text-muted">
                未找到该账号下的运行中会话。可刷新列表后重试，或取消后手动检查会话状态。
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
                  刷新列表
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
                取消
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
                关闭选中并继续
                {limitPrompt.selectedNames.length > 0 ? ` (${limitPrompt.selectedNames.length})` : ''}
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
            取消
          </button>
          <button
            type="submit"
            disabled={submitting || limitBusy || Boolean(limitPrompt) || (mode === 'template' && !selectedTemplate)}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-amber-accent px-3.5 text-xs font-semibold text-[#111419] transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            {submitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {submitLabel || '正在申请会话…'}
              </>
            ) : mode === 'template' ? (
              <>
                <Rocket className="h-3.5 w-3.5" />
                申请并部署
              </>
            ) : (
              <>
                <Cpu className="h-3.5 w-3.5" />
                申请会话
              </>
            )}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
