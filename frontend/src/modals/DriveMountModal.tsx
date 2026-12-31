import { CheckCircle2, ExternalLink, HardDrive, Loader2, Shield } from 'lucide-react';
import { ModalDialog } from '../components/ModalDialog';
import { useDemo } from '../demo/mockStore';
import { getPlatformBridge } from '../platform/bridge';

export function DriveMountModal() {
  const { mountJob, confirmDriveMount, closeDriveMountModal } = useDemo();

  if (!mountJob) return null;

  const isAuthNeeded = mountJob.stage === 'auth_required';
  const isPropagating = mountJob.stage === 'propagating';
  const isMounted = mountJob.stage === 'mounted';

  const reopenAuth = () => {
    if (!mountJob.authUrl) return;
    void getPlatformBridge().openAuthWindow({
      accountId: mountJob.accountId,
      url: mountJob.authUrl,
      mode: 'chrome',
      browser: mountJob.browser,
      profileDirectory: mountJob.browserProfileDirectory,
    });
  };

  return (
    <ModalDialog
      open={Boolean(mountJob)}
      title={`挂载 Google Drive — ${mountJob.sessionName}`}
      subtitle={`已锁定目标账号 ${mountJob.email}，避免多账号浏览器串号导致 HTTP 400。`}
      onClose={closeDriveMountModal}
      widthClass="max-w-[600px]"
    >
      <div className="space-y-4">
        {/* Bound native Chrome profile banner */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-raised/70 px-3 py-2.5 text-xs">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-teal-accent" />
            <div>
              <div className="font-medium text-text-primary">
                {mountJob.browserProfileDirectory
                  ? `原生 ${(mountJob.browser || 'Chrome').toUpperCase()} Profile：${mountJob.browserProfileDirectory}`
                  : '独立外部 Chrome 配置：browser-profile/'}
              </div>
              <div className="text-[11px] text-text-secondary">
                挂载路径：<code className="font-mono text-text-primary">{mountJob.mountPath}</code>
              </div>
            </div>
          </div>
          {mountJob.authUrl && (
            <button
              type="button"
              onClick={reopenAuth}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border-strong bg-canvas px-2.5 text-[11px] text-text-secondary transition-colors hover:border-amber-accent/60 hover:text-text-primary"
            >
              <ExternalLink className="h-3 w-3" />
              重新打开 Chrome 授权页
            </button>
          )}
        </div>

        {/* Simulated PTY log output */}
        <div className="workbench-scroll max-h-44 overflow-y-auto rounded-lg border border-border-subtle bg-[#101318] p-3 font-mono text-[11px] leading-relaxed text-text-secondary">
          {mountJob.logs.map((line, idx) => (
            <div
              key={idx}
              className={
                line.startsWith('Mounted')
                  ? 'text-teal-accent'
                  : line.includes('REQUIRED')
                    ? 'text-amber-accent'
                    : ''
              }
            >
              {line}
            </div>
          ))}
        </div>

        {isMounted ? (
          <div className="flex items-center gap-2 rounded-md bg-teal-soft px-3 py-2 text-xs text-teal-accent">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>挂载完成！文件树已自动刷新，现在可以浏览 {mountJob.mountPath}/MyDrive。</span>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 text-[11.5px] text-text-secondary">
            <span>模拟授权地址：<code className="font-mono text-text-primary">{mountJob.authUrl.slice(0, 56)}…</code></span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-border-subtle pt-3">
          <button
            type="button"
            onClick={closeDriveMountModal}
            className="h-8 rounded-md px-3 text-xs text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
          >
            {isMounted ? '完成' : '取消'}
          </button>
          {isAuthNeeded && (
            <button
              type="button"
              onClick={confirmDriveMount}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-teal-accent px-3.5 text-xs font-semibold text-[#0d1514] transition-opacity hover:opacity-90"
            >
              <HardDrive className="h-3.5 w-3.5" />
              我已完成授权，继续挂载
            </button>
          )}
          {isPropagating && (
            <button
              type="button"
              disabled
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-teal-accent/50 px-3.5 text-xs font-semibold text-[#0d1514]"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              正在传递凭证…
            </button>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
