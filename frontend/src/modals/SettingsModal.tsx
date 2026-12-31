import { useState } from 'react';
import { ModalDialog } from '../components/ModalDialog';
import { useDemo } from '../demo/mockStore';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
}

export function SettingsModal({ open, onClose }: SettingsModalProps) {
  const { settings, updateSettings } = useDemo();
  const [proxyUrl, setProxyUrl] = useState(settings.proxyUrl);
  const [colabBinaryPath, setColabBinaryPath] = useState(settings.colabBinaryPath);
  const [defaultMountPath, setDefaultMountPath] = useState(settings.defaultMountPath);
  const [autoForwardPorts, setAutoForwardPorts] = useState(settings.autoForwardPorts);
  const [authBrowserMode, setAuthBrowserMode] = useState(settings.authBrowserMode);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    updateSettings({ proxyUrl, colabBinaryPath, defaultMountPath, autoForwardPorts, authBrowserMode });
    onClose();
  };

  return (
    <ModalDialog
      open={open}
      title="工作台设置"
      subtitle="配置代理、Colab CLI 路径、默认挂载点与账号隔离授权浏览器。"
      onClose={onClose}
    >
      <form onSubmit={handleSave} className="space-y-4">
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-text-secondary">应用内代理覆盖（留空则继承系统环境变量）</label>
          <input
            type="text"
            value={proxyUrl}
            onChange={(e) => setProxyUrl(e.target.value)}
            placeholder="http://127.0.0.1:7890"
            className="h-9 w-full rounded-md border border-border-strong bg-canvas px-3 font-mono text-xs text-text-primary focus:border-amber-accent focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-text-secondary">colab 可执行文件路径</label>
            <input
              type="text"
              value={colabBinaryPath}
              onChange={(e) => setColabBinaryPath(e.target.value)}
              className="h-9 w-full rounded-md border border-border-strong bg-canvas px-3 font-mono text-xs text-text-primary focus:border-amber-accent focus:outline-none"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-text-secondary">默认 Drive 挂载路径</label>
            <input
              type="text"
              value={defaultMountPath}
              onChange={(e) => setDefaultMountPath(e.target.value)}
              className="h-9 w-full rounded-md border border-border-strong bg-canvas px-3 font-mono text-xs text-text-primary focus:border-amber-accent focus:outline-none"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-text-secondary">Google 授权浏览器策略</label>
          <select
            value={authBrowserMode}
            onChange={(e) => setAuthBrowserMode(e.target.value as 'electron' | 'chrome')}
            className="h-9 w-full rounded-md border border-border-strong bg-canvas px-2.5 text-xs text-text-primary focus:border-amber-accent focus:outline-none"
          >
            <option value="electron">Electron 内置隔离分区（默认，清理 Electron UA）</option>
            <option value="chrome">独立外部 Chrome / Chromium 配置目录（遇风控或 Passkey 时回退）</option>
          </select>
        </div>

        <label className="flex cursor-pointer items-center justify-between rounded-md border border-border-subtle bg-canvas/70 px-3 py-2.5 text-xs">
          <div>
            <div className="font-medium text-text-primary">自动转发新发现的远端端口</div>
            <div className="text-[11px] text-text-muted">默认关闭；开启后检测到新监听端口时自动映射至 127.0.0.1</div>
          </div>
          <input
            type="checkbox"
            checked={autoForwardPorts}
            onChange={(e) => setAutoForwardPorts(e.target.checked)}
            className="h-4 w-4 accent-amber-accent"
          />
        </label>

        <div className="flex items-center justify-end gap-2 border-t border-border-subtle pt-3">
          <button
            type="button"
            onClick={onClose}
            className="h-8 rounded-md px-3 text-xs text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          >
            取消
          </button>
          <button
            type="submit"
            className="h-8 rounded-md bg-amber-accent px-3.5 text-xs font-semibold text-[#111419] transition-opacity hover:opacity-90"
          >
            保存设置
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
