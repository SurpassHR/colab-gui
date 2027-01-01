import { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { RefreshCw, Terminal, Trash2 } from 'lucide-react';
import { useDemo } from '../demo/mockStore';

const terminalCwdMap = new Map<string, string>();

export function parseOsc7Path(data: string): string | null {
  const trimmed = data.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('file://')) {
    const slashIdx = trimmed.indexOf('/', 'file://'.length);
    if (slashIdx < 0) return null;
    try {
      const decoded = decodeURIComponent(trimmed.slice(slashIdx));
      return decoded.startsWith('/') ? decoded : null;
    } catch {
      return trimmed.slice(slashIdx);
    }
  }
  return trimmed.startsWith('/') ? trimmed : null;
}

export function extractPromptCwd(lines: string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line) continue;
    const match = line.match(/(?:^|[\s@:])(\/[^\s#>$]*)(?:\s*[#>$]\s*|$)/);
    if (match && match[1]) {
      const candidate = match[1].replace(/\/+$/, '') || '/';
      if (candidate.startsWith('/')) return candidate;
    }
  }
  return null;
}

function resolveMockPath(cwd: string, targetRaw: string): string {
  const target = targetRaw.trim();
  if (!target || target === '~') return '/root';
  if (target === '-') return '/content';
  const base = target.startsWith('/') ? [] : cwd.split('/').filter(Boolean);
  for (const part of target.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      base.pop();
    } else {
      base.push(part);
    }
  }
  return '/' + base.join('/');
}

function emitTerminalCwd(terminalId: string, cwd: string): void {
  terminalCwdMap.set(terminalId, cwd);
  window.dispatchEvent(
    new CustomEvent('colab:terminal-cwd', {
      detail: { terminalId, path: cwd },
    }),
  );
}

function terminalFontStack(font?: string, fallback?: string): string {
  const clean = (name?: string) => (name || '').replace(/["\\]/g, '').trim();
  const main = clean(font) || 'JetBrains Mono';
  const fallbackName = clean(fallback);
  return `"${main}", ${fallbackName ? `"${fallbackName}", ` : ''}"SF Mono", Menlo, Monaco, ui-monospace, monospace`;
}

interface TerminalPanelProps {
  terminalId: string;
  compactHeader?: boolean;
  onTerminated?: (terminalId: string) => void;
  onOpenSessionTerminal?: (accountId: string, sessionName: string) => Promise<void> | void;
}

export function TerminalPanel({
  terminalId,
  compactHeader = false,
  onTerminated,
  onOpenSessionTerminal,
}: TerminalPanelProps) {
  const {
    isLiveMode,
    isDesktopMode,
    apiClient,
    terminals,
    accounts,
    activeAccount,
    activeSession,
    simulateTerminalReconnect,
    terminateTerminal,
    addDetectedPort,
    selectSession,
    settings,
  } = useDemo();

  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const addPortRef = useRef(addDetectedPort);
  addPortRef.current = addDetectedPort;

  const [wsStatus, setWsStatus] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const [openingKey, setOpeningKey] = useState<string | null>(null);

  const info = terminals.find((t) => t.id === terminalId);
  const acct = accounts.find((a) => a.id === info?.accountId);
  const session = acct?.sessions.find((s) => s.name === info?.sessionName);
  const reconnectSeq = info?.reconnectSeq ?? 0;

  useEffect(() => {
    const host = containerRef.current;
    if (!host || !info) return;

    const term = new XTerm({
      cursorBlink: true,
      fontSize: settings.terminalFontSize || 12.5,
      lineHeight: 1.35,
      fontFamily: terminalFontStack(settings.terminalFont, settings.terminalFallbackFont),
      theme: {
        background: '#101318',
        foreground: '#dbe5f0',
        cursor: '#f59e0b',
        cursorAccent: '#101318',
        selectionBackground: '#f59e0b44',
        black: '#1a2029',
        red: '#f87171',
        green: '#2dd4bf',
        yellow: '#fbbf24',
        blue: '#60a5fa',
        magenta: '#c084fc',
        cyan: '#22d3ee',
        white: '#e6edf3',
        brightBlack: '#64748b',
        brightGreen: '#5eead4',
        brightYellow: '#fcd34d',
      },
    });
    let disposed = false;
    const safeFit = () => {
      if (disposed || !host.isConnected || host.clientWidth < 40 || host.clientHeight < 40) return;
      try {
        fitAddon.fit();
      } catch {
        // Ignore transient dockview resize states
      }
    };

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(new WebLinksAddon());
    const osc7Disp = term.parser.registerOscHandler(7, (data) => {
      const parsed = parseOsc7Path(data);
      if (parsed) {
        emitTerminalCwd(terminalId, parsed);
      }
      return true;
    });
    term.open(host);
    termRef.current = term;
    const rafId = window.requestAnimationFrame(safeFit);

    const readBufferCwd = (): string | null => {
      try {
        const buf = term.buffer.active;
        const lines: string[] = [];
        const start = Math.max(0, buf.length - 10);
        for (let i = start; i < buf.length; i += 1) {
          const line = buf.getLine(i)?.translateToString(true) ?? '';
          if (line.trim()) lines.push(line);
        }
        return extractPromptCwd(lines);
      } catch {
        return null;
      }
    };

    const sessionLabel = info?.sessionName ?? activeSession?.name ?? 'shell';
    const gpuLabel = session?.accelerator ?? activeSession?.accelerator ?? 'CPU';

    // Live Go backend WebSocket PTY bridge
    if (isLiveMode && apiClient) {
      setWsStatus('connecting');
      term.writeln(`\x1b[90m[colab-gui] 正在连接 SSH 终端 (${info.sessionName})…\x1b[0m`);
      const wsUrl = apiClient.buildWsUrl(`/api/ws/terminals/${encodeURIComponent(terminalId)}`);
      const ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';

      const sendResize = () => {
        if (ws.readyState === WebSocket.OPEN && term.cols > 0 && term.rows > 0) {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
      };

      ws.onopen = () => {
        if (!disposed) setWsStatus('connected');
        safeFit();
        sendResize();
        term.focus();
      };
      ws.onmessage = (evt) => {
        if (evt.data instanceof ArrayBuffer) {
          term.write(new Uint8Array(evt.data));
        } else if (typeof evt.data === 'string') {
          term.write(evt.data);
        }
      };
      ws.onerror = () => {
        if (!disposed) {
          term.writeln('\r\n\x1b[31m[colab-gui] 终端 WebSocket 连接出错，请点击右上角「重连」或重新打开终端\x1b[0m');
        }
      };
      ws.onclose = (evt) => {
        if (!disposed) {
          setWsStatus('disconnected');
          const detail = evt.reason ? `code=${evt.code}, reason=${evt.reason}` : `code=${evt.code}`;
          term.writeln(`\r\n\x1b[90m[colab-gui] 连接已断开 (${detail}，后端终端进程仍保留，刷新或点击重连可恢复)\x1b[0m`);
        }
      };

      const liveDataDisp = term.onData((data) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(new TextEncoder().encode(data));
        }
      });

      const onSendInput = (evt: Event) => {
        const detail = (evt as CustomEvent<{ terminalId?: string; data?: string }>).detail;
        if (!detail || detail.terminalId !== terminalId || !detail.data) return;
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(new TextEncoder().encode(detail.data));
          term.focus();
        }
      };
      const onRequestCwd = (evt: Event) => {
        const detail = (evt as CustomEvent<{ terminalId?: string }>).detail;
        if (!detail || detail.terminalId !== terminalId) return;
        const known = terminalCwdMap.get(terminalId) ?? readBufferCwd();
        if (known) {
          emitTerminalCwd(terminalId, known);
          return;
        }
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(
            new TextEncoder().encode("printf '\\033]7;file://colab%s\\007' \"$PWD\"\r"),
          );
        }
      };
      window.addEventListener('colab:terminal-send-input', onSendInput);
      window.addEventListener('colab:terminal-request-cwd', onRequestCwd);

      const liveObserver = new ResizeObserver(() => {
        window.requestAnimationFrame(() => {
          safeFit();
          sendResize();
        });
      });
      liveObserver.observe(host);

      return () => {
        disposed = true;
        window.cancelAnimationFrame(rafId);
        window.removeEventListener('colab:terminal-send-input', onSendInput);
        window.removeEventListener('colab:terminal-request-cwd', onRequestCwd);
        osc7Disp.dispose();
        liveObserver.disconnect();
        liveDataDisp.dispose();
        // Close WS ONLY — never terminate backend PTY on unmount/reload
        ws.close();
        term.dispose();
        termRef.current = null;
      };
    }

    let mockCwd = '/content';
    terminalCwdMap.set(terminalId, mockCwd);
    const makePrompt = () => `\x1b[36mroot@${sessionLabel}\x1b[0m:\x1b[33m${mockCwd}\x1b[0m# `;

    term.writeln(`\x1b[90m[colab-gui] 已通过复用 SSH 通道连接 (${acct?.email ?? activeAccount?.email ?? '—'} / ${sessionLabel})\x1b[0m`);
    term.writeln(`\x1b[90m[colab-gui] 后端已启用 256 KB 环形输出缓冲，刷新界面可原样重连\x1b[0m`);
    term.writeln('');
    term.writeln(`${makePrompt()}nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv,noheader`);
    if (gpuLabel === 'CPU') {
      term.writeln('NVIDIA-SMI has failed (CPU runtime)');
    } else {
      term.writeln(`NVIDIA ${gpuLabel === 'A100' ? 'A100-SXM4-40GB' : gpuLabel}, 72 %, 26840 MiB, 40960 MiB`);
    }
    term.writeln(`${makePrompt()}ls /content`);
    term.writeln(
      session?.driveMounted
        ? '\x1b[32mdrive/\x1b[0m  workspace/  checkpoints/  logs/  README.md'
        : 'workspace/  checkpoints/  logs/  README.md',
    );
    term.writeln('\x1b[90m提示：输入 help、cd <dir>、pwd、ls、nvidia-smi、df -h 或 serve 8000 体验互动\x1b[0m');
    term.write(makePrompt());

    let line = '';
    const runCommand = (cmdRaw: string) => {
      const cmd = cmdRaw.trim();
      if (!cmd) return;
      if (cmd === 'help') {
        term.writeln('可用演示命令: help, cd <dir>, ls, pwd, nvidia-smi, df -h, serve <port>, clear');
      } else if (cmd === 'pwd') {
        term.writeln(mockCwd);
      } else if (cmd === 'cd' || cmd.startsWith('cd ')) {
        const arg = cmd.slice(2).trim().replace(/^['"]|['"]$/g, '');
        mockCwd = resolveMockPath(mockCwd, arg);
        terminalCwdMap.set(terminalId, mockCwd);
      } else if (cmd === 'ls' || cmd.startsWith('ls ')) {
        term.writeln(
          session?.driveMounted
            ? '\x1b[32mdrive/\x1b[0m  workspace/  checkpoints/  logs/  README.md'
            : 'workspace/  checkpoints/  logs/  README.md',
        );
      } else if (cmd === 'nvidia-smi') {
        term.writeln(
          gpuLabel === 'CPU'
            ? 'No GPU attached (CPU runtime).'
            : `GPU: ${gpuLabel} | Util: 72% | Mem: 26840 / 40960 MiB | Temp: 58C`,
        );
      } else if (cmd.startsWith('df')) {
        term.writeln('Filesystem      Size  Used Avail Use% Mounted on');
        term.writeln('/dev/sda1       167G   48G  119G  29% /content');
      } else if (cmd === 'clear') {
        term.clear();
      } else if (cmd.startsWith('serve ') || cmd.includes('http.server')) {
        const match = cmd.match(/(\d{2,5})/);
        const port = match ? Number(match[1]) : 8000;
        addPortRef.current(port, 'python3 http.server');
        term.writeln(`\x1b[32mServing HTTP on 0.0.0.0 port ${port} (http://127.0.0.1:${port}/) ...\x1b[0m`);
        term.writeln(`\x1b[33m[colab-gui] 已自动发现端口 ${port}，可在「端口转发」面板一键转发到本机\x1b[0m`);
      } else {
        term.writeln(`[mock shell] 已执行: ${cmd}`);
      }
    };

    const dataDisp = term.onData((data) => {
      if (data === '\r') {
        term.write('\r\n');
        runCommand(line);
        line = '';
        term.write(makePrompt());
      } else if (data === '\u007f') {
        if (line.length > 0) {
          line = line.slice(0, -1);
          term.write('\b \b');
        }
      } else if (data === '\u0003') {
        line = '';
        term.write(`^C\r\n${makePrompt()}`);
      } else if (data >= ' ') {
        line += data;
        term.write(data);
      }
    });

    const onMockSendInput = (evt: Event) => {
      const detail = (evt as CustomEvent<{ terminalId?: string; data?: string }>).detail;
      if (!detail || detail.terminalId !== terminalId || !detail.data) return;
      const clean = detail.data.replace(/[\r\n]+$/, '');
      if (clean) {
        term.writeln(clean);
        runCommand(clean);
        term.write(makePrompt());
        term.focus();
      }
    };
    const onMockRequestCwd = (evt: Event) => {
      const detail = (evt as CustomEvent<{ terminalId?: string }>).detail;
      if (!detail || detail.terminalId !== terminalId) return;
      emitTerminalCwd(terminalId, mockCwd);
    };
    window.addEventListener('colab:terminal-send-input', onMockSendInput);
    window.addEventListener('colab:terminal-request-cwd', onMockRequestCwd);

    const observer = new ResizeObserver(() => {
      window.requestAnimationFrame(safeFit);
    });
    observer.observe(host);

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('colab:terminal-send-input', onMockSendInput);
      window.removeEventListener('colab:terminal-request-cwd', onMockRequestCwd);
      osc7Disp.dispose();
      observer.disconnect();
      dataDisp.dispose();
      term.dispose();
      termRef.current = null;
    };
    // Intentionally initialize once per terminal instance / reconnect trigger
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminalId, Boolean(info), isLiveMode, apiClient, reconnectSeq]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontFamily = terminalFontStack(settings.terminalFont, settings.terminalFallbackFont);
    term.options.fontSize = settings.terminalFontSize || 12.5;
  }, [settings.terminalFont, settings.terminalFallbackFont, settings.terminalFontSize]);

  if (!info) {
    const activeSessions = accounts.flatMap((account) =>
      account.sessions
        .filter((session) => !session.remoteOnly)
        .map((session) => ({ account, session })),
    );
    if ((isLiveMode || isDesktopMode) && onOpenSessionTerminal && activeSessions.length > 0) {
      return (
        <div className="workbench-scroll flex h-full flex-col items-center justify-center overflow-y-auto bg-[#101318] p-6 text-text-primary">
          <div className="w-full max-w-xl space-y-4">
            <div className="text-center">
              <h2 className="text-base font-semibold text-text-primary">欢迎使用 Colab GUI</h2>
              <p className="mt-1 text-xs text-text-secondary">选择一个当前活动的会话打开 SSH 终端</p>
            </div>
            <div className="space-y-2">
              {activeSessions.map(({ account, session }) => {
                const key = `${account.id}::${session.name}`;
                const busy = openingKey !== null;
                return (
                  <button
                    key={key}
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setOpeningKey(key);
                      selectSession(account.id, session.name);
                      void Promise.resolve(onOpenSessionTerminal(account.id, session.name)).finally(
                        () => setOpeningKey(null),
                      );
                    }}
                    className="flex w-full items-center justify-between gap-3 rounded-lg bg-panel/80 px-3 py-2.5 text-left transition-colors hover:bg-hover disabled:cursor-wait disabled:opacity-70"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-mono text-xs font-medium text-text-primary">
                        {session.name}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-text-muted">
                        {account.email} · {session.accelerator}
                        {session.highMem ? ' · HM' : ''}
                      </div>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-teal-soft px-2.5 py-1 text-xs font-medium text-teal-accent">
                      <Terminal className="h-3.5 w-3.5" />
                      {openingKey === key ? '正在连接…' : '打开终端'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-[#101318] p-4 text-center text-xs text-text-muted">
        <p>
          {(isLiveMode || isDesktopMode)
            ? '当前没有活动会话，请先在左侧账号面板创建或接管会话。'
            : '该终端会话已结束，可从左侧账号会话面板重新打开。'}
        </p>
      </div>
    );
  }

  const effectiveStatus = isLiveMode
    ? wsStatus === 'connected'
      ? 'connected'
      : wsStatus === 'connecting'
        ? 'reconnecting'
        : 'exited'
    : info.status;

  return (
    <div className="flex h-full flex-col bg-[#101318]">
      <div
        className={`flex items-center justify-between gap-2 text-[11px] ${
          compactHeader ? 'h-7 bg-[#12161d] px-3 border-b border-[#1f2530]' : 'bg-[#151920] px-3 py-1.5'
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              effectiveStatus === 'connected'
                ? 'bg-teal-accent'
                : effectiveStatus === 'reconnecting'
                  ? 'bg-amber-accent'
                  : 'bg-danger'
            }`}
          />
          {!compactHeader && (
            <span className="truncate whitespace-nowrap font-mono text-text-primary">
              {acct?.email} / {info.sessionName}
            </span>
          )}
          <span
            className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] ${
              compactHeader ? 'text-text-secondary' : 'hidden bg-canvas text-text-muted xl:inline'
            }`}
          >
            {effectiveStatus === 'reconnecting'
              ? '正在重连…'
              : effectiveStatus === 'exited'
                ? '已断开'
                : compactHeader
                  ? `已连接 · 256 KB 缓冲`
                  : '256 KB 缓冲 · 刷新保留'}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => simulateTerminalReconnect(info.id)}
            className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
            title={isLiveMode ? '从后端环形缓冲区重新连接此终端' : '模拟断线后从后端环形缓冲区重连'}
          >
            <RefreshCw className={`h-3 w-3 ${effectiveStatus === 'reconnecting' ? 'animate-spin text-amber-accent' : ''}`} />
            {isLiveMode ? '重连' : '重连演示'}
          </button>
          <button
            type="button"
            onClick={() => {
              terminateTerminal(info.id);
              onTerminated?.(info.id);
            }}
            className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 text-text-secondary transition-colors hover:bg-danger-soft hover:text-danger"
            title="显式终止远端 shell 进程（区别于折叠/关闭标签）"
          >
            <Trash2 className="h-3 w-3" />
            终止
          </button>
        </div>
      </div>
      <div ref={containerRef} className="min-h-0 flex-1 overflow-hidden" />
    </div>
  );
}
