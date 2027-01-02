export type Accelerator = 'CPU' | 'T4' | 'L4' | 'G4' | 'A100' | 'H100' | 'V5E1' | 'V6E1';

export type PanelKind = 'accounts' | 'terminal' | 'files' | 'ports' | 'telemetry';

export type AccountTier = 'free' | 'pro' | 'ultra' | 'unknown';

export interface UsageInfo {
  paidComputeUnitsBalance: number;
  consumptionRateHourly: number;
  assignmentsCount: number;
  tier?: AccountTier;
  tierLabel?: string;
  eligibleGpus?: string[];
  ineligibleGpus?: string[];
  eligibleTpus?: string[];
  ineligibleTpus?: string[];
  freeQuotaRemaining?: number;
  freeQuotaRefillAt?: string;
  fetchedAt: string;
}

export interface SessionInfo {
  name: string;
  accountId: string;
  accelerator: Accelerator;
  highMem: boolean;
  status: 'running' | 'starting' | 'stopping';
  driveMounted: boolean;
  mountPath: string;
  uptimeMinutes: number;
  webUrl: string;
  remoteOnly?: boolean;
  endpoint?: string;
}

export interface Account {
  id: string;
  email: string;
  displayName: string;
  initials: string;
  avatarColor: string;
  browser?: string;
  browserProfileDirectory?: string;
  usage: UsageInfo;
  sessions: SessionInfo[];
}

export interface TerminalInfo {
  id: string;
  accountId: string;
  sessionName: string;
  title: string;
  status: 'connected' | 'reconnecting' | 'exited';
  origin?: 'user' | 'mcp';
  bufferBytes: number;
  maxBufferBytes: number;
  reconnectSeq?: number;
}

export interface DetectedPort {
  port: number;
  process: string;
  protocol: 'tcp';
  source: string;
}

export interface ForwardRule {
  id: string;
  accountId: string;
  sessionName: string;
  remotePort: number;
  localPort: number;
  bindAddress: '127.0.0.1' | '0.0.0.0';
  label: string;
  status: 'active' | 'error';
}

export interface FileEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size?: number;
  modifiedAt?: string;
  isDriveRoot?: boolean;
  children?: FileEntry[];
}

export interface McpClientStatus {
  name: string;
  version: string;
  lastSeen: string;
}

export interface McpStatus {
  enabled: boolean;
  endpoint: string;
  transport: string;
  discoveryFile: string;
  discoveryReady: boolean;
  binaryPath?: string;
  toolCount: number;
  requestCount: number;
  initialized: boolean;
  clients: McpClientStatus[];
  lastMethod?: string;
  lastRequestAt?: string;
}

export interface TelemetrySnapshot {
  cpuPercent: number;
  memUsedGB: number;
  memTotalGB: number;
  gpuAvailable: boolean;
  gpuName: string;
  gpuCount?: number;
  cudaVersion?: string;
  gpuUtilPercent: number;
  gpuMemUsedMB: number;
  gpuMemTotalMB: number;
  tpuAvailable?: boolean;
  tpuName?: string;
  hostname?: string;
  pythonVersion?: string;
  diskUsedGB: number;
  diskTotalGB: number;
  colabTxKBps: number;
  colabRxKBps: number;
  colabOnline: boolean;
  colabLatencyMs: number;
  proxyActive: boolean;
  requestedAccelerator?: string;
  acceleratorMatch?: boolean;
  mcp?: McpStatus;
}

export interface BrowserProfile {
  id: string;
  browser: 'chrome' | 'chromium' | 'brave' | 'edge' | 'firefox';
  profileName: string;
  profileDirectory?: string;
  emailHint: string;
  cookieCount?: number;
}

export interface DriveMountJob {
  jobId: string;
  accountId: string;
  sessionName: string;
  email: string;
  mountPath: string;
  authUrl: string;
  stage: 'connecting' | 'auth_required' | 'propagating' | 'mounted';
  logs: string[];
  browserMode: 'electron' | 'chrome';
  browser?: string;
  browserProfileDirectory?: string;
}

export interface AppSettings {
  proxyUrl: string;
  colabBinaryPath: string;
  defaultMountPath: string;
  autoForwardPorts: boolean;
  authBrowserMode: 'electron' | 'chrome';
  terminalShell: 'zsh' | 'bash';
  terminalAutoInstallZsh: boolean;
  terminalAutoInstallOhMyZsh: boolean;
  terminalZshSyntaxHighlighting: boolean;
  terminalZshAutosuggestions: boolean;
  terminalZshRobbyrussellTheme: boolean;
  terminalLocale: string;
  terminalFont: string;
  terminalFallbackFont: string;
  terminalFontSize: number;
  showWelcomePage: boolean;
  language: 'system' | 'zh-CN' | 'en-US';
}

export interface ToastMessage {
  id: string;
  title: string;
  detail?: string;
  tone: 'info' | 'success' | 'warning' | 'error';
}

export interface UpdateCheckResult {
  status: 'available' | 'up-to-date' | 'error' | 'disabled';
  currentVersion?: string;
  version?: string;
  message?: string;
}

export type UpdateStatus =
  | {
      state: 'available';
      version: string;
      releaseName?: string;
      releaseNotes?: string;
      releaseDate?: string;
      canAutoInstall?: boolean;
      releaseUrl?: string;
    }
  | {
      state: 'downloading';
      percent: number;
      transferred?: number;
      total?: number;
    }
  | { state: 'downloaded'; version: string }
  | { state: 'not-available'; version?: string }
  | { state: 'error'; message: string };

export interface TemplateParam {
  key: string;
  label: string;
  type: 'string' | 'number' | 'boolean' | 'secret';
  default?: string | number | boolean;
  required?: boolean;
  description?: string;
}

export interface TemplatePortSpec {
  remotePort: number;
  localPort: number;
  bindAddress?: '127.0.0.1' | '0.0.0.0';
  label?: string;
  protocol?: 'http' | 'tcp';
}

export interface AppTemplate {
  schemaVersion: number;
  id: string;
  name: string;
  description?: string;
  category?: 'inference' | 'training' | 'dev' | 'other';
  builtin?: boolean;
  runtime?: {
    accelerator?: Accelerator;
    highMem?: boolean;
    sessionNamePrefix?: string;
    requireDrive?: boolean;
    mountPath?: string;
  };
  params?: TemplateParam[];
  env?: Record<string, string>;
  drive?: {
    ensureDirs?: string[];
    symlinks?: Array<{ target: string; link: string }>;
    files?: Array<{ path: string; content: string }>;
  };
  snapshot?: {
    enabled: boolean;
    autoSaveOnFirstInstall?: boolean;
    archiveDir?: string;
    archivePrefix?: string;
    paths?: string[];
    excludes?: string[];
    fingerprintCmd?: string;
  };
  lifecycle: {
    workdir?: string;
    runMode?: 'service' | 'task';
    installScript?: string;
    startScript: string;
    stopScript?: string;
  };
  ports?: TemplatePortSpec[];
  healthcheck?: {
    type?: 'http' | 'tcp' | 'none';
    url?: string;
    port?: number;
    timeoutSec?: number;
    intervalSec?: number;
  };
}

export interface ForwardedPortInfo {
  id: string;
  remotePort: number;
  localPort: number;
  bindAddress: '127.0.0.1' | '0.0.0.0';
  label: string;
  protocol: 'http' | 'tcp';
  localUrl: string;
  owned: boolean;
}

export interface DeploymentPortError {
  remotePort: number;
  label?: string;
  error: string;
}

export type DeploymentStatus =
  | 'pending'
  | 'awaiting_drive'
  | 'restoring_snapshot'
  | 'installing'
  | 'saving_snapshot'
  | 'linking'
  | 'starting'
  | 'waiting_ready'
  | 'forwarding_ports'
  | 'running'
  | 'completed'
  | 'failed'
  | 'canceled'
  | 'stopped';

export interface DeploymentInfo {
  deployId: string;
  accountId: string;
  sessionName: string;
  templateId: string;
  templateName: string;
  runMode: 'service' | 'task';
  phase: string;
  status: DeploymentStatus;
  error?: string;
  warnings?: string[];
  portErrors?: DeploymentPortError[];
  snapshotEnabled: boolean;
  restored?: boolean;
  snapshotUsed?: boolean;
  snapshotFingerprint?: string;
  snapshotPath?: string;
  mountJobId?: string;
  forwardedPorts: ForwardedPortInfo[];
  params?: Record<string, unknown>;
  updatedAt: string;
}

export interface DeployTemplateReq {
  templateId: string;
  params?: Record<string, unknown>;
  skipSnapshot?: boolean;
  replaceExisting?: boolean;
}
