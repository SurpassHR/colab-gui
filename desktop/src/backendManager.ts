import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

export interface BackendHandle {
  apiBaseUrl: string;
  token: string;
  stop: () => Promise<void>;
}

export function resolveBackendBinary(): string {
  if (process.env.COLAB_GUI_BACKEND_BIN && fs.existsSync(process.env.COLAB_GUI_BACKEND_BIN)) {
    return process.env.COLAB_GUI_BACKEND_BIN;
  }
  const binaryName = process.platform === 'win32' ? 'colab-gui-server.exe' : 'colab-gui-server';
  const candidates = [
    path.resolve(__dirname, '../../backend/bin', binaryName),
    path.resolve(process.resourcesPath ?? '', 'backend', binaryName),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  throw new Error(
    `Go backend binary not found. Run 'make build-backend' first. Checked: ${candidates.join(', ')}`,
  );
}

export function startLocalBackend(): Promise<BackendHandle> {
  const binary = resolveBackendBinary();
  const token = crypto.randomBytes(32).toString('hex');

  return new Promise((resolve, reject) => {
    const child: ChildProcess = spawn(
      binary,
      ['--host', '127.0.0.1', '--port', '0', '--token', token, '--watch-stdin'],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    child.stdin?.on('error', () => {});

    let settled = false;
    const rl = readline.createInterface({ input: child.stdout! });

    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGKILL');
        reject(new Error('Timed out waiting for Go backend readiness'));
      }
    }, 10000);

    rl.on('line', (line) => {
      if (settled) return;
      try {
        const msg = JSON.parse(line) as { status?: string; host?: string; port?: number };
        if (msg.status === 'ready' && msg.port) {
          settled = true;
          clearTimeout(timeout);
          resolve({
            apiBaseUrl: `http://${msg.host ?? '127.0.0.1'}:${msg.port}`,
            token,
            stop: () => stopChild(child),
          });
        }
      } catch {
        // Ignore non-JSON log lines
      }
    });

    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(err);
      }
    });

    child.on('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(new Error(`Go backend exited early with code ${code}`));
      }
    });

    child.stderr?.on('data', (chunk) => {
      process.stderr.write(`[backend] ${chunk}`);
    });
  });
}

function stopChild(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.killed) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore
      }
      resolve();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}
