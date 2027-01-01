import type {
  Account,
  AppSettings,
  AppTemplate,
  DeploymentInfo,
  DetectedPort,
  FileEntry,
  ForwardRule,
  PanelKind,
  TelemetrySnapshot,
} from '../api/types';

export const LAST_STATE_STORAGE_KEY = 'colab-gui:last-state:v1';
export const CLOSED_PANELS_STORAGE_KEY = 'colab-gui:closed-panels:v1';

const MAX_FILE_NODES_PER_SESSION = 300;
const VALID_PANEL_KINDS = new Set<PanelKind>([
  'accounts',
  'terminal',
  'files',
  'ports',
  'telemetry',
]);

export interface PersistedWorkbenchState {
  version: 1;
  savedAt: string;
  accounts: Account[];
  activeAccountId: string;
  activeSessionName: string;
  settings: AppSettings;
  forwards: ForwardRule[];
  detectedBySession: Record<string, DetectedPort[]>;
  filesBySession: Record<string, FileEntry[]>;
  telemetry: TelemetrySnapshot;
  templates: AppTemplate[];
  deployments: DeploymentInfo[];
}

function getDefaultStorage(storage?: Storage): Storage | null {
  if (storage) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function pruneFileEntries(entries: FileEntry[], maxNodes: number): FileEntry[] {
  const budget = { remaining: maxNodes };
  const visit = (list: FileEntry[]): FileEntry[] => {
    const out: FileEntry[] = [];
    for (const entry of list) {
      if (budget.remaining <= 0) break;
      budget.remaining -= 1;
      if (entry.type === 'directory' && Array.isArray(entry.children)) {
        out.push({
          ...entry,
          children: budget.remaining > 0 ? visit(entry.children) : undefined,
        });
      } else {
        out.push(entry.children ? { ...entry, children: undefined } : entry);
      }
    }
    return out;
  };
  return visit(entries);
}

function sanitizeState(
  state: Omit<PersistedWorkbenchState, 'version' | 'savedAt'>,
): PersistedWorkbenchState {
  const validKeys = new Set<string>();
  const accounts = Array.isArray(state.accounts) ? state.accounts : [];
  for (const account of accounts) {
    for (const session of Array.isArray(account.sessions) ? account.sessions : []) {
      validKeys.add(`${account.id}::${session.name}`);
    }
  }
  if (state.activeAccountId && state.activeSessionName) {
    validKeys.add(`${state.activeAccountId}::${state.activeSessionName}`);
  }

  const detectedBySession: Record<string, DetectedPort[]> = {};
  for (const [key, ports] of Object.entries(state.detectedBySession ?? {})) {
    if (validKeys.has(key)) {
      detectedBySession[key] = ports;
    }
  }

  const filesBySession: Record<string, FileEntry[]> = {};
  for (const [key, entries] of Object.entries(state.filesBySession ?? {})) {
    if (validKeys.has(key) && Array.isArray(entries)) {
      filesBySession[key] = pruneFileEntries(entries, MAX_FILE_NODES_PER_SESSION);
    }
  }

  const deployments: DeploymentInfo[] = Array.isArray(state.deployments)
    ? state.deployments.map((dep) => {
        if (!('params' in dep) || dep.params === undefined) return dep;
        const { params: _omitted, ...rest } = dep;
        return rest;
      })
    : [];

  return {
    version: 1,
    savedAt: new Date().toISOString(),
    accounts,
    activeAccountId: state.activeAccountId,
    activeSessionName: state.activeSessionName,
    settings: state.settings,
    forwards: state.forwards,
    detectedBySession,
    filesBySession,
    telemetry: state.telemetry,
    templates: state.templates,
    deployments,
  };
}

export function loadLastStateSnapshot(storage?: Storage): PersistedWorkbenchState | null {
  const target = getDefaultStorage(storage);
  if (!target) return null;
  try {
    const raw = target.getItem(LAST_STATE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedWorkbenchState> | null;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.accounts)) {
      target.removeItem(LAST_STATE_STORAGE_KEY);
      return null;
    }
    return parsed as PersistedWorkbenchState;
  } catch {
    try {
      target.removeItem(LAST_STATE_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    return null;
  }
}

export function saveLastStateSnapshot(
  state: Omit<PersistedWorkbenchState, 'version' | 'savedAt'>,
  storage?: Storage,
): void {
  const target = getDefaultStorage(storage);
  if (!target) return;
  const payload = sanitizeState(state);
  try {
    target.setItem(LAST_STATE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    try {
      target.setItem(
        LAST_STATE_STORAGE_KEY,
        JSON.stringify({ ...payload, filesBySession: {}, templates: [] }),
      );
    } catch {
      // Ignore storage quota errors
    }
  }
}

export function loadClosedPanels(storage?: Storage): Set<PanelKind> {
  const target = getDefaultStorage(storage);
  if (!target) return new Set();
  try {
    const raw = target.getItem(CLOSED_PANELS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      target.removeItem(CLOSED_PANELS_STORAGE_KEY);
      return new Set();
    }
    const result = new Set<PanelKind>();
    for (const item of parsed) {
      if (typeof item === 'string' && VALID_PANEL_KINDS.has(item as PanelKind)) {
        result.add(item as PanelKind);
      }
    }
    return result;
  } catch {
    try {
      target.removeItem(CLOSED_PANELS_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    return new Set();
  }
}

export function saveClosedPanels(panels: Set<PanelKind>, storage?: Storage): void {
  const target = getDefaultStorage(storage);
  if (!target) return;
  try {
    const valid = [...panels].filter((kind) => VALID_PANEL_KINDS.has(kind));
    target.setItem(CLOSED_PANELS_STORAGE_KEY, JSON.stringify(valid));
  } catch {
    // Ignore storage quota errors
  }
}
