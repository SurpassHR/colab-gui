import { describe, expect, test } from 'vitest';
import type {
  Account,
  AppSettings,
  AppTemplate,
  DeploymentInfo,
  FileEntry,
  PanelKind,
  TelemetrySnapshot,
} from '../api/types';
import {
  CLOSED_PANELS_STORAGE_KEY,
  LAST_STATE_STORAGE_KEY,
  loadClosedPanels,
  loadLastStateSnapshot,
  saveClosedPanels,
  saveLastStateSnapshot,
} from './stateSnapshot';

function makeMemoryStorage(opts?: { throwOnceOnKey?: string }): Storage {
  const map = new Map<string, string>();
  let threw = false;
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      if (opts?.throwOnceOnKey === key && !threw) {
        threw = true;
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      }
      map.set(key, value);
    },
  };
}

const SAMPLE_SETTINGS: AppSettings = {
  proxyUrl: 'http://127.0.0.1:7890',
  colabBinaryPath: '/usr/local/bin/colab',
  defaultMountPath: '/content/drive',
  autoForwardPorts: false,
  authBrowserMode: 'chrome',
  terminalShell: 'zsh',
  terminalAutoInstallZsh: true,
  terminalAutoInstallOhMyZsh: true,
  terminalZshSyntaxHighlighting: true,
  terminalZshAutosuggestions: true,
  terminalZshRobbyrussellTheme: true,
  terminalLocale: 'C.UTF-8',
  terminalFont: 'JetBrains Mono',
  terminalFallbackFont: 'PingFang SC',
  terminalFontSize: 12.5,
  showWelcomePage: false,
    language: 'system',
};

const SAMPLE_ACCOUNT: Account = {
  id: 'acc-1',
  email: 'dev@gmail.com',
  displayName: 'Dev User',
  initials: 'DU',
  avatarColor: '#f59e0b',
  usage: {
    paidComputeUnitsBalance: 123.45,
    consumptionRateHourly: 4.82,
    assignmentsCount: 1,
    fetchedAt: '2027-01-01T00:00:00.000Z',
  },
  sessions: [
    {
      name: 'gpu-box',
      accountId: 'acc-1',
      accelerator: 'L4',
      highMem: false,
      status: 'running',
      driveMounted: true,
      mountPath: '/content/drive',
      uptimeMinutes: 15,
      webUrl: 'https://colab.research.google.com/notebooks/empty.ipynb',
    },
  ],
};

const SAMPLE_TELEMETRY: TelemetrySnapshot = {
  cpuPercent: 25,
  memUsedGB: 12,
  memTotalGB: 50,
  gpuAvailable: true,
  gpuName: 'NVIDIA L4',
  gpuUtilPercent: 40,
  gpuMemUsedMB: 4096,
  gpuMemTotalMB: 23034,
  diskUsedGB: 20,
  diskTotalGB: 166,
  colabTxKBps: 100,
  colabRxKBps: 200,
  colabOnline: true,
  colabLatencyMs: 32,
  proxyActive: true,
};

const SAMPLE_TEMPLATE: AppTemplate = {
  schemaVersion: 1,
  id: 'comfyui',
  name: 'ComfyUI',
  builtin: true,
  lifecycle: { startScript: 'python main.py' },
};

const SAMPLE_DEPLOYMENT: DeploymentInfo = {
  deployId: 'dep-1',
  accountId: 'acc-1',
  sessionName: 'gpu-box',
  templateId: 'comfyui',
  templateName: 'ComfyUI',
  runMode: 'service',
  phase: 'running',
  status: 'running',
  snapshotEnabled: true,
  forwardedPorts: [],
  params: { HF_TOKEN: 'secret-value-1234', EXTRA_ARGS: '--lowvram' },
  updatedAt: '2027-01-01T00:00:00.000Z',
};

function countFileNodes(entries: FileEntry[]): number {
  return entries.reduce(
    (sum, entry) => sum + 1 + (entry.children ? countFileNodes(entry.children) : 0),
    0,
  );
}

describe('stateSnapshot', () => {
  test('roundtrips snapshot, prunes stale session keys, strips deployment params, and caps file nodes', () => {
    const storage = makeMemoryStorage();
    const bigDirChildren: FileEntry[] = Array.from({ length: 350 }, (_, idx) => ({
      name: `file-${idx}.txt`,
      path: `/content/big/file-${idx}.txt`,
      type: 'file',
      size: idx,
    }));

    saveLastStateSnapshot(
      {
        accounts: [SAMPLE_ACCOUNT],
        activeAccountId: 'acc-1',
        activeSessionName: 'gpu-box',
        settings: SAMPLE_SETTINGS,
        forwards: [
          {
            id: 'fwd-1',
            accountId: 'acc-1',
            sessionName: 'gpu-box',
            remotePort: 8188,
            localPort: 8188,
            bindAddress: '127.0.0.1',
            label: 'ComfyUI',
            status: 'active',
          },
        ],
        detectedBySession: {
          'acc-1::gpu-box': [{ port: 8188, process: 'python', protocol: 'tcp', source: 'ss' }],
          'acc-stale::gone': [{ port: 9999, process: 'old', protocol: 'tcp', source: 'ss' }],
        },
        filesBySession: {
          'acc-1::gpu-box': [
            {
              name: 'big',
              path: '/content/big',
              type: 'directory',
              children: bigDirChildren,
            },
          ],
          'acc-stale::gone': [{ name: 'old.txt', path: '/content/old.txt', type: 'file' }],
        },
        telemetry: SAMPLE_TELEMETRY,
        templates: [SAMPLE_TEMPLATE],
        deployments: [SAMPLE_DEPLOYMENT],
      },
      storage,
    );

    const loaded = loadLastStateSnapshot(storage);
    expect(loaded).not.toBeNull();
    expect(loaded!.version).toBe(1);
    expect(typeof loaded!.savedAt).toBe('string');
    expect(loaded!.accounts).toEqual([SAMPLE_ACCOUNT]);
    expect(loaded!.settings).toEqual(SAMPLE_SETTINGS);
    expect(loaded!.telemetry).toEqual(SAMPLE_TELEMETRY);
    expect(loaded!.templates).toEqual([SAMPLE_TEMPLATE]);
    expect(Object.keys(loaded!.detectedBySession)).toEqual(['acc-1::gpu-box']);
    expect(Object.keys(loaded!.filesBySession)).toEqual(['acc-1::gpu-box']);
    expect(countFileNodes(loaded!.filesBySession['acc-1::gpu-box'])).toBe(300);
    expect(loaded!.deployments[0].params).toBeUndefined();
    expect(loaded!.deployments[0].deployId).toBe('dep-1');
  });

  test('removes corrupt or invalid version snapshots and returns null', () => {
    const storage = makeMemoryStorage();
    storage.setItem(LAST_STATE_STORAGE_KEY, '{broken json');
    expect(loadLastStateSnapshot(storage)).toBeNull();
    expect(storage.getItem(LAST_STATE_STORAGE_KEY)).toBeNull();

    storage.setItem(LAST_STATE_STORAGE_KEY, JSON.stringify({ version: 99, accounts: [] }));
    expect(loadLastStateSnapshot(storage)).toBeNull();
    expect(storage.getItem(LAST_STATE_STORAGE_KEY)).toBeNull();
  });

  test('falls back to saving without filesBySession and templates on QuotaExceededError', () => {
    const storage = makeMemoryStorage({ throwOnceOnKey: LAST_STATE_STORAGE_KEY });
    saveLastStateSnapshot(
      {
        accounts: [SAMPLE_ACCOUNT],
        activeAccountId: 'acc-1',
        activeSessionName: 'gpu-box',
        settings: SAMPLE_SETTINGS,
        forwards: [],
        detectedBySession: {},
        filesBySession: {
          'acc-1::gpu-box': [{ name: 'a.txt', path: '/content/a.txt', type: 'file' }],
        },
        telemetry: SAMPLE_TELEMETRY,
        templates: [SAMPLE_TEMPLATE],
        deployments: [SAMPLE_DEPLOYMENT],
      },
      storage,
    );

    const loaded = loadLastStateSnapshot(storage);
    expect(loaded).not.toBeNull();
    expect(loaded!.accounts).toEqual([SAMPLE_ACCOUNT]);
    expect(loaded!.settings).toEqual(SAMPLE_SETTINGS);
    expect(loaded!.filesBySession).toEqual({});
    expect(loaded!.templates).toEqual([]);
  });

  test('roundtrips and validates closed panels', () => {
    const storage = makeMemoryStorage();
    saveClosedPanels(new Set<PanelKind>(['ports', 'telemetry']), storage);
    expect([...loadClosedPanels(storage)].sort()).toEqual(['ports', 'telemetry']);

    storage.setItem(CLOSED_PANELS_STORAGE_KEY, JSON.stringify(['ports', 'invalid-panel', 42]));
    expect([...loadClosedPanels(storage)]).toEqual(['ports']);

    storage.setItem(CLOSED_PANELS_STORAGE_KEY, 'not-json');
    expect([...loadClosedPanels(storage)]).toEqual([]);
    expect(storage.getItem(CLOSED_PANELS_STORAGE_KEY)).toBeNull();
  });
});
