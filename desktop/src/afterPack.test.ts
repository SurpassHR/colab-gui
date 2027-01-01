import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { afterPack, resolveBackendSourcePath } = require('../scripts/afterPack.cjs') as {
  afterPack: (
    context: {
      electronPlatformName: string;
      arch: number;
      appOutDir: string;
      packager: { getResourcesDir: (appOutDir: string) => string };
    },
    opts?: { backendBinDir?: string; hostPlatform?: string; hostArch?: string },
  ) => Promise<string>;
  resolveBackendSourcePath: (
    electronPlatformName: string,
    arch: number,
    opts?: { backendBinDir?: string; hostPlatform?: string; hostArch?: string },
  ) => string;
};

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colab-gui-afterpack-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('afterPack', () => {
  it('copies the arch-specific backend binary into resources/backend', async () => {
    const tmp = makeTempDir();
    const backendBinDir = path.join(tmp, 'backend', 'bin');
    const srcDir = path.join(backendBinDir, 'mac-arm64');
    fs.mkdirSync(srcDir, { recursive: true });
    const srcFile = path.join(srcDir, 'colab-gui-server');
    fs.writeFileSync(srcFile, 'arm64-binary', { mode: 0o644 });

    const appOutDir = path.join(tmp, 'out');
    const resourcesDir = path.join(appOutDir, 'Colab GUI.app', 'Contents', 'Resources');

    const destPath = await afterPack(
      {
        electronPlatformName: 'darwin',
        arch: 3, // arm64
        appOutDir,
        packager: { getResourcesDir: () => resourcesDir },
      },
      { backendBinDir, hostPlatform: 'darwin', hostArch: 'arm64' },
    );

    expect(destPath).toBe(path.join(resourcesDir, 'backend', 'colab-gui-server'));
    expect(fs.readFileSync(destPath, 'utf8')).toBe('arm64-binary');
    if (process.platform !== 'win32') {
      const mode = fs.statSync(destPath).mode & 0o777;
      expect(mode).toBe(0o755);
    }
  });

  it('falls back to host binary only when platform and arch match host', () => {
    const tmp = makeTempDir();
    const backendBinDir = path.join(tmp, 'backend', 'bin');
    fs.mkdirSync(backendBinDir, { recursive: true });
    const fallbackFile = path.join(backendBinDir, 'colab-gui-server');
    fs.writeFileSync(fallbackFile, 'host-binary');

    const resolved = resolveBackendSourcePath('darwin', 3, {
      backendBinDir,
      hostPlatform: 'darwin',
      hostArch: 'arm64',
    });
    expect(resolved).toBe(fallbackFile);
  });

  it('throws when arch-specific binary is missing and target does not match host', () => {
    const tmp = makeTempDir();
    const backendBinDir = path.join(tmp, 'backend', 'bin');
    fs.mkdirSync(backendBinDir, { recursive: true });
    fs.writeFileSync(path.join(backendBinDir, 'colab-gui-server'), 'host-binary');

    expect(() =>
      resolveBackendSourcePath('darwin', 1, {
        backendBinDir,
        hostPlatform: 'darwin',
        hostArch: 'arm64',
      }),
    ).toThrow(/mac-x64/);
  });
});
