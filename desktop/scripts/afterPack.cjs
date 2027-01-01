const fs = require('node:fs');
const path = require('node:path');

const PLATFORM_MAP = {
  darwin: 'mac',
  linux: 'linux',
  win32: 'win',
};

const ARCH_MAP = {
  0: 'ia32',
  1: 'x64',
  2: 'armv7l',
  3: 'arm64',
  4: 'universal',
};

function resolveBackendSourcePath(electronPlatformName, arch, opts = {}) {
  const osName = PLATFORM_MAP[electronPlatformName];
  if (!osName) {
    throw new Error(`Unsupported electron platform for backend binary: ${electronPlatformName}`);
  }
  const archName = ARCH_MAP[arch];
  if (!archName) {
    throw new Error(`Unsupported arch enum value for backend binary: ${arch}`);
  }

  const backendBinDir = opts.backendBinDir ?? path.resolve(__dirname, '../../backend/bin');
  const hostPlatform = opts.hostPlatform ?? process.platform;
  const hostArch = opts.hostArch ?? process.arch;
  const binaryName = electronPlatformName === 'win32' ? 'colab-gui-server.exe' : 'colab-gui-server';

  const archSpecificPath = path.join(backendBinDir, `${osName}-${archName}`, binaryName);
  if (fs.existsSync(archSpecificPath)) {
    return archSpecificPath;
  }

  if (electronPlatformName === hostPlatform && archName === hostArch) {
    const hostFallbackPath = path.join(backendBinDir, binaryName);
    if (fs.existsSync(hostFallbackPath)) {
      return hostFallbackPath;
    }
  }

  throw new Error(
    `Backend binary not found for ${osName}-${archName}. Expected: ${archSpecificPath}`,
  );
}

async function afterPack(context, opts = {}) {
  const srcPath = resolveBackendSourcePath(context.electronPlatformName, context.arch, opts);
  const resourcesDir = context.packager.getResourcesDir(context.appOutDir);
  const destDir = path.join(resourcesDir, 'backend');
  fs.mkdirSync(destDir, { recursive: true });

  const destPath = path.join(destDir, path.basename(srcPath));
  fs.copyFileSync(srcPath, destPath);
  if (context.electronPlatformName !== 'win32') {
    fs.chmodSync(destPath, 0o755);
  }
  return destPath;
}

module.exports = { afterPack, resolveBackendSourcePath };
