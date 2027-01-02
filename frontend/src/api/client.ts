import type {
  Accelerator,
  Account,
  AppSettings,
  AppTemplate,
  BrowserProfile,
  DeployTemplateReq,
  DeploymentInfo,
  DetectedPort,
  FileEntry,
  ForwardRule,
  SessionInfo,
  TerminalInfo,
  UsageInfo,
} from './types';

export interface BackendConfig {
  apiBaseUrl: string;
  token: string;
}

export interface BrowserCookie {
  url: string;
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite?: string;
  expirationDate?: number;
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly token: string;

  constructor(cfg: BackendConfig) {
    this.baseUrl = cfg.apiBaseUrl.replace(/\/+$/, '');
    this.token = cfg.token;
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  getToken(): string {
    return this.token;
  }

  buildWsUrl(path: string, params?: Record<string, string>): string {
    const wsBase = this.baseUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    const q = new URLSearchParams(params);
    if (this.token) q.set('token', this.token);
    const qs = q.toString();
    return `${wsBase}${path}${qs ? `?${qs}` : ''}`;
  }

  buildDownloadUrl(accountId: string, sessionName: string, remotePath: string): string {
    const q = new URLSearchParams({ path: remotePath });
    if (this.token) q.set('token', this.token);
    return `${this.baseUrl}/api/accounts/${encodeURIComponent(accountId)}/sessions/${encodeURIComponent(sessionName)}/files/download?${q.toString()}`;
  }

  buildPreviewUrl(accountId: string, sessionName: string, remotePath: string): string {
    const q = new URLSearchParams({ path: remotePath, inline: '1' });
    if (this.token) q.set('token', this.token);
    return `${this.baseUrl}/api/accounts/${encodeURIComponent(accountId)}/sessions/${encodeURIComponent(sessionName)}/files/download?${q.toString()}`;
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const headers = new Headers(init?.headers);
    if (this.token) headers.set('X-Colab-GUI-Token', this.token);
    if (init?.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const resp = await fetch(`${this.baseUrl}${path}`, { ...init, headers });
    if (!resp.ok) {
      let msg = `HTTP ${resp.status}`;
      try {
        const errBody = (await resp.json()) as { error?: string };
        if (errBody.error) msg = errBody.error;
      } catch {
        // Ignore JSON parse errors
      }
      throw new Error(msg);
    }
    if (resp.status === 204) return undefined as T;
    return (await resp.json()) as T;
  }

  health() {
    return this.request<{ ok: boolean; colabBinary: string; colabFound: boolean }>('/api/health');
  }

  getSettings() {
    return this.request<AppSettings>('/api/settings');
  }

  saveSettings(settings: AppSettings) {
    return this.request<AppSettings>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    });
  }

  listAccounts() {
    return this.request<Array<Omit<Account, 'usage' | 'sessions'>>>('/api/accounts');
  }

  deleteAccount(accountId: string) {
    return this.request<{ ok: boolean }>(`/api/accounts/${encodeURIComponent(accountId)}`, {
      method: 'DELETE',
    });
  }

  startAccountAuth() {
    return this.request<{ draftId: string; authUrl: string }>('/api/accounts/auth/start', {
      method: 'POST',
    });
  }

  completeAccountAuth(
    draftId: string,
    code: string,
    binding?: { browser?: string; browserProfileDirectory?: string },
  ) {
    return this.request<Omit<Account, 'usage' | 'sessions'>>('/api/accounts/auth/complete', {
      method: 'POST',
      body: JSON.stringify({
        draftId,
        code,
        browser: binding?.browser ?? '',
        browserProfileDirectory: binding?.browserProfileDirectory ?? '',
      }),
    });
  }

  getUsage(accountId: string, refresh = false) {
    return this.request<UsageInfo>(
      `/api/accounts/${encodeURIComponent(accountId)}/usage${refresh ? '?refresh=1' : ''}`,
    );
  }

  listSessions(accountId: string) {
    return this.request<SessionInfo[]>(`/api/accounts/${encodeURIComponent(accountId)}/sessions`);
  }

  createSession(accountId: string, name: string, accelerator: Accelerator, highMem: boolean) {
    return this.request<SessionInfo>(`/api/accounts/${encodeURIComponent(accountId)}/sessions`, {
      method: 'POST',
      body: JSON.stringify({ name, accelerator, highMem }),
    });
  }

  adoptSession(accountId: string, endpoint: string, name?: string) {
    return this.request<{ endpoint: string; name: string; accelerator: string }>(
      `/api/accounts/${encodeURIComponent(accountId)}/sessions/adopt`,
      { method: 'POST', body: JSON.stringify({ endpoint, name }) },
    );
  }

  stopSession(accountId: string, sessionName: string) {
    return this.request<{ ok: boolean }>(
      `/api/accounts/${encodeURIComponent(accountId)}/sessions/${encodeURIComponent(sessionName)}`,
      { method: 'DELETE' },
    );
  }

  restartKernel(accountId: string, sessionName: string) {
    return this.request<{ ok: boolean }>(
      `/api/accounts/${encodeURIComponent(accountId)}/sessions/${encodeURIComponent(sessionName)}/restart`,
      { method: 'POST' },
    );
  }

  getSessionUrl(accountId: string, sessionName: string) {
    return this.request<{ url: string }>(
      `/api/accounts/${encodeURIComponent(accountId)}/sessions/${encodeURIComponent(sessionName)}/url`,
    );
  }

  startDriveMount(accountId: string, sessionName: string, mountPath?: string) {
    return this.request<{ mountJobId: string }>(
      `/api/accounts/${encodeURIComponent(accountId)}/sessions/${encodeURIComponent(sessionName)}/drivemount`,
      { method: 'POST', body: JSON.stringify({ mountPath: mountPath ?? '' }) },
    );
  }

  confirmDriveMount(jobId: string) {
    return this.request<{ ok: boolean }>(`/api/mounts/${encodeURIComponent(jobId)}/confirm`, {
      method: 'POST',
    });
  }

  cancelDriveMount(jobId: string) {
    return this.request<{ ok: boolean }>(`/api/mounts/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
    });
  }

  listTerminals() {
    return this.request<TerminalInfo[]>('/api/terminals');
  }

  createTerminal(accountId: string, sessionName: string, cols = 120, rows = 32) {
    return this.request<TerminalInfo>('/api/terminals', {
      method: 'POST',
      body: JSON.stringify({ accountId, sessionName, cols, rows }),
    });
  }

  terminateTerminal(terminalId: string) {
    return this.request<{ ok: boolean }>(`/api/terminals/${encodeURIComponent(terminalId)}`, {
      method: 'DELETE',
    });
  }

  listPorts(accountId: string, sessionName: string) {
    return this.request<{ forwards: ForwardRule[]; detected: DetectedPort[] }>(
      `/api/accounts/${encodeURIComponent(accountId)}/sessions/${encodeURIComponent(sessionName)}/ports`,
    );
  }

  forwardPort(
    accountId: string,
    sessionName: string,
    req: { remotePort: number; localPort?: number; bindAddress?: '127.0.0.1' | '0.0.0.0'; label?: string },
  ) {
    return this.request<ForwardRule>(
      `/api/accounts/${encodeURIComponent(accountId)}/sessions/${encodeURIComponent(sessionName)}/ports/forward`,
      { method: 'POST', body: JSON.stringify(req) },
    );
  }

  togglePortBind(forwardId: string) {
    return this.request<ForwardRule>(`/api/ports/${encodeURIComponent(forwardId)}/toggle-bind`, {
      method: 'POST',
    });
  }

  unforwardPort(accountId: string, sessionName: string, forwardId: string) {
    return this.request<{ ok: boolean }>(
      `/api/accounts/${encodeURIComponent(accountId)}/sessions/${encodeURIComponent(sessionName)}/ports/${encodeURIComponent(forwardId)}`,
      { method: 'DELETE' },
    );
  }

  listFiles(accountId: string, sessionName: string, remotePath = '/content') {
    const q = new URLSearchParams({ path: remotePath });
    return this.request<FileEntry[]>(
      `/api/accounts/${encodeURIComponent(accountId)}/sessions/${encodeURIComponent(sessionName)}/files?${q.toString()}`,
    );
  }

  uploadFile(
    accountId: string,
    sessionName: string,
    remoteDir: string,
    file: File,
    onProgress?: (percent: number) => void,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const q = new URLSearchParams({ path: remoteDir });
      xhr.open(
        'POST',
        `${this.baseUrl}/api/accounts/${encodeURIComponent(accountId)}/sessions/${encodeURIComponent(sessionName)}/files/upload?${q.toString()}`,
      );
      if (this.token) xhr.setRequestHeader('X-Colab-GUI-Token', this.token);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) {
          onProgress(Math.round((e.loaded / e.total) * 100));
        }
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve();
        else reject(new Error(`Upload failed (HTTP ${xhr.status})`));
      };
      xhr.onerror = () => reject(new Error('Network error during upload'));
      const form = new FormData();
      form.append('file', file);
      xhr.send(form);
    });
  }

  deleteFile(accountId: string, sessionName: string, remotePath: string) {
    const q = new URLSearchParams({ path: remotePath });
    return this.request<{ ok: boolean }>(
      `/api/accounts/${encodeURIComponent(accountId)}/sessions/${encodeURIComponent(sessionName)}/files?${q.toString()}`,
      { method: 'DELETE' },
    );
  }

  mkdir(accountId: string, sessionName: string, remotePath: string) {
    return this.request<{ ok: boolean }>(
      `/api/accounts/${encodeURIComponent(accountId)}/sessions/${encodeURIComponent(sessionName)}/files/mkdir`,
      { method: 'POST', body: JSON.stringify({ path: remotePath }) },
    );
  }

  moveFile(accountId: string, sessionName: string, remotePath: string, targetDir: string) {
    return this.request<{ path: string }>(
      `/api/accounts/${encodeURIComponent(accountId)}/sessions/${encodeURIComponent(sessionName)}/files/move`,
      { method: 'POST', body: JSON.stringify({ path: remotePath, targetDir }) },
    );
  }

  listBrowserProfiles() {
    return this.request<BrowserProfile[]>('/api/browser-import/profiles');
  }

  extractBrowserCookies(profileId: string) {
    return this.request<{ profile: BrowserProfile; cookies: BrowserCookie[]; count: number }>(
      '/api/browser-import/extract',
      { method: 'POST', body: JSON.stringify({ profileId }) },
    );
  }

  getTemplateSchema() {
    return this.request<Record<string, unknown>>('/api/templates/schema');
  }

  listTemplates() {
    return this.request<AppTemplate[]>('/api/templates');
  }

  getTemplate(id: string) {
    return this.request<AppTemplate>(`/api/templates/${encodeURIComponent(id)}`);
  }

  upsertTemplate(t: AppTemplate) {
    return this.request<AppTemplate>(`/api/templates/${encodeURIComponent(t.id)}`, {
      method: 'PUT',
      body: JSON.stringify(t),
    });
  }

  deleteTemplate(id: string) {
    return this.request<{ ok: boolean }>(`/api/templates/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  listDeployments(accountId?: string, sessionName?: string) {
    const q = new URLSearchParams();
    if (accountId) q.set('accountId', accountId);
    if (sessionName) q.set('sessionName', sessionName);
    const qs = q.toString();
    return this.request<DeploymentInfo[]>(`/api/deployments${qs ? `?${qs}` : ''}`);
  }

  deployTemplate(accountId: string, sessionName: string, req: DeployTemplateReq) {
    return this.request<DeploymentInfo>(
      `/api/accounts/${encodeURIComponent(accountId)}/sessions/${encodeURIComponent(sessionName)}/deploy`,
      {
        method: 'POST',
        body: JSON.stringify(req),
      },
    );
  }

  getDeployment(deployId: string, logOffset?: number, maxLogBytes?: number) {
    const q = new URLSearchParams();
    if (logOffset !== undefined) q.set('logOffset', String(logOffset));
    if (maxLogBytes !== undefined) q.set('maxLogBytes', String(maxLogBytes));
    const qs = q.toString();
    return this.request<
      DeploymentInfo & { logs?: string; nextLogOffset?: number; logTruncated?: boolean }
    >(`/api/deployments/${encodeURIComponent(deployId)}${qs ? `?${qs}` : ''}`);
  }

  cancelDeployment(deployId: string) {
    return this.request<{ ok: boolean }>(`/api/deployments/${encodeURIComponent(deployId)}/cancel`, {
      method: 'POST',
    });
  }

  saveDeploymentSnapshot(deployId: string) {
    return this.request<DeploymentInfo>(`/api/deployments/${encodeURIComponent(deployId)}/snapshot`, {
      method: 'POST',
    });
  }

  subscribeEvents(onEvent: (type: string, data: unknown) => void): () => void {
    const q = new URLSearchParams();
    if (this.token) q.set('token', this.token);
    const es = new EventSource(`${this.baseUrl}/api/events?${q.toString()}`);
    const eventNames = [
      'drive_auth_required',
      'drive_mount_log',
      'drive_mounted',
      'drive_mount_failed',
      'ports_updated',
      'ssh_disconnected',
      'deployment_updated',
      'terminal_created',
    ];
    for (const name of eventNames) {
      es.addEventListener(name, (evt) => {
        try {
          onEvent(name, JSON.parse((evt as MessageEvent).data));
        } catch {
          // Ignore malformed event payloads
        }
      });
    }
    return () => es.close();
  }
}
