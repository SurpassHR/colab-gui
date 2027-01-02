import { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { RefreshCw, Terminal, Trash2 } from 'lucide-react';
import { useDemo } from '../demo/mockStore';
import { useT } from '../i18n';

const terminalCwdMap = new Map<string, string>();
const LAST_CWD_PREFIX = 'colab-gui:last-cwd:';
const LAST_PROMPT_PREFIX = 'colab-gui:last-prompt:';
const LAST_PROMPT_SHELL_PREFIX = 'colab-gui:last-prompt:shell:';

function getSessionCwdKey(accountId: string, sessionName: string): string {
  return `${LAST_CWD_PREFIX}${accountId}::${sessionName}`;
}

export function readCachedSessionCwd(accountId: string, sessionName: string): string {
  try {
    const saved = window.localStorage.getItem(getSessionCwdKey(accountId, sessionName));
    if (saved && saved.startsWith('/')) return saved;
  } catch {
    // Ignore storage access errors
  }
  return '/content';
}

function saveCachedSessionCwd(accountId: string, sessionName: string, cwd: string): void {
  if (!cwd.startsWith('/')) return;
  try {
    window.localStorage.setItem(getSessionCwdKey(accountId, sessionName), cwd);
  } catch {
    // Ignore storage quota errors
  }
}

export function readCachedInstantPrompt(
  accountId: string,
  sessionName: string,
  shell: string,
): string {
  try {
    if (accountId && sessionName) {
      const exact = window.localStorage.getItem(`${LAST_PROMPT_PREFIX}${accountId}::${sessionName}`);
      if (exact) return exact;
    }
    const byShell = window.localStorage.getItem(`${LAST_PROMPT_SHELL_PREFIX}${shell || 'zsh'}`);
    if (byShell) return byShell;
  } catch {
    // Ignore storage access errors
  }
  const cwd = accountId && sessionName ? readCachedSessionCwd(accountId, sessionName) : '/content';
  if (shell === 'bash') {
    return `root@${sessionName || 'shell'}:${cwd}# `;
  }
  // Match default Oh My Zsh (robbyrussell) prompt before first real prompt capture
  return `\x1b[1;32m➜\x1b[0m  \x1b[36m${cwd}\x1b[0m `;
}

function saveCachedInstantPrompt(
  accountId: string,
  sessionName: string,
  shell: string,
  ansi: string,
): void {
  if (!ansi || ansi.length > 1024) return;
  try {
    if (accountId && sessionName) {
      window.localStorage.setItem(`${LAST_PROMPT_PREFIX}${accountId}::${sessionName}`, ansi);
    }
    window.localStorage.setItem(`${LAST_PROMPT_SHELL_PREFIX}${shell || 'zsh'}`, ansi);
  } catch {
    // Ignore storage quota errors
  }
}

function sgrForCell(cell: NonNullable<ReturnType<NonNullable<ReturnType<XTerm['buffer']['active']['getLine']>>['getCell']>>): string {
  if (cell.isAttributeDefault()) return '';
  const codes: number[] = [];
  if (cell.isBold()) codes.push(1);
  if (cell.isDim()) codes.push(2);
  if (cell.isItalic()) codes.push(3);
  if (cell.isUnderline()) codes.push(4);
  if (cell.isInverse()) codes.push(7);
  if (cell.isFgRGB()) {
    const c = cell.getFgColor();
    codes.push(38, 2, (c >> 16) & 255, (c >> 8) & 255, c & 255);
  } else if (cell.isFgPalette()) {
    const c = cell.getFgColor();
    codes.push(c < 8 ? 30 + c : c < 16 ? 90 + (c - 8) : 38);
    if (c >= 16) codes.push(5, c);
  }
  if (cell.isBgRGB()) {
    const c = cell.getBgColor();
    codes.push(48, 2, (c >> 16) & 255, (c >> 8) & 255, c & 255);
  } else if (cell.isBgPalette()) {
    const c = cell.getBgColor();
    codes.push(c < 8 ? 40 + c : c < 16 ? 100 + (c - 8) : 48);
    if (c >= 16) codes.push(5, c);
  }
  return codes.length > 0 ? `\x1b[${codes.join(';')}m` : '';
}

function captureRenderedPromptAnsi(term: XTerm): string | null {
  try {
    const buf = term.buffer.active;
    const rowIdx = buf.baseY + buf.cursorY;
    const endCol = buf.cursorX;
    if (endCol <= 0 || endCol > 120) return null;
    const line = buf.getLine(rowIdx);
    if (!line) return null;

    const plain = line.translateToString(false, 0, endCol);
    if (!plain.trim() || plain.startsWith('[colab-gui]') || plain.startsWith('[instant]')) {
      return null;
    }

    let out = '';
    let prevStyle = '';
    const reuseCell = line.getCell(0);
    if (!reuseCell) return null;
    for (let col = 0; col < endCol; col += 1) {
      const cell = line.getCell(col, reuseCell);
      if (!cell || cell.getWidth() === 0) continue;
      const style = sgrForCell(cell);
      if (style !== prevStyle) {
        out += style === '' ? '\x1b[0m' : `\x1b[0m${style}`;
        prevStyle = style;
      }
      out += cell.getChars() || ' ';
    }
    if (prevStyle !== '') out += '\x1b[0m';
    return out;
  } catch {
    return null;
  }
}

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

function emitTerminalCwd(
  terminalId: string,
  cwd: string,
  sessionRef?: { accountId: string; sessionName: string },
): void {
  terminalCwdMap.set(terminalId, cwd);
  if (sessionRef) {
    saveCachedSessionCwd(sessionRef.accountId, sessionRef.sessionName, cwd);
  }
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
  pendingSession?: { accountId: string; sessionName: string };
  connectError?: string | null;
  onRetryConnect?: () => void;
  onTerminated?: (terminalId: string) => void;
  onOpenSessionTerminal?: (accountId: string, sessionName: string) => Promise<void> | void;
}

export function TerminalPanel({
  terminalId,
  compactHeader = false,
  pendingSession,
  connectError = null,
  onRetryConnect,
  onTerminated,
  onOpenSessionTerminal,
}: TerminalPanelProps) {
  const t = useT();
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
  const fitAddonRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const pendingInputRef = useRef<string>('');
  const instantPromptActiveRef = useRef<boolean>(false);
  const localLineRef = useRef<string>('');
  const userTypedRef = useRef<boolean>(false);
  const sessionRefObj = useRef<{ accountId: string; sessionName: string } | null>(null);
  const addPortRef = useRef(addDetectedPort);
  addPortRef.current = addDetectedPort;

  const [wsStatus, setWsStatus] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const [openingKey, setOpeningKey] = useState<string | null>(null);

  const info = terminals.find((t) => t.id === terminalId);
  const targetAccountId = info?.accountId ?? pendingSession?.accountId ?? '';
  const targetSessionName = info?.sessionName ?? pendingSession?.sessionName ?? '';
  const hasSessionTarget = Boolean(info) || Boolean(pendingSession);
  sessionRefObj.current =
    targetAccountId && targetSessionName
      ? { accountId: targetAccountId, sessionName: targetSessionName }
      : null;

  const acct = accounts.find((a) => a.id === targetAccountId);
  const session = acct?.sessions.find((s) => s.name === targetSessionName);
  const reconnectSeq = info?.reconnectSeq ?? 0;

  const safeFit = () => {
    const host = containerRef.current;
    const fitAddon = fitAddonRef.current;
    if (!host || !fitAddon || !host.isConnected || host.clientWidth < 40 || host.clientHeight < 40) {
      return;
    }
    try {
      fitAddon.fit();
    } catch {
      // Ignore transient resize states
    }
  };

  // Mount XTerm ONCE per session pane so transitioning pending -> live never flickers or drops typed input
  useEffect(() => {
    const host = containerRef.current;
    if (!host || !hasSessionTarget) return;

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
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(new WebLinksAddon());
    term.open(host);
    termRef.current = term;
    fitAddonRef.current = fitAddon;
    const rafId = window.requestAnimationFrame(() => {
      safeFit();
      term.focus();
    });

    // Paint p10k-style Instant Prompt at row 0 using the last real captured ANSI prompt
    if (isLiveMode || !info) {
      const sName = targetSessionName || activeSession?.name || 'shell';
      const promptAnsi = readCachedInstantPrompt(
        targetAccountId,
        sName,
        settings.terminalShell || 'zsh',
      );
      instantPromptActiveRef.current = true;
      localLineRef.current = '';
      pendingInputRef.current = '';
      userTypedRef.current = false;
      term.write(promptAnsi);
    }

    const dataDisp = term.onData((data) => {
      userTypedRef.current = true;
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(new TextEncoder().encode(data));
        return;
      }
      if (!isLiveMode && info) return;
      // Buffer keystrokes during SSH / WS handshake and echo safe printable chars onto the Instant Prompt
      pendingInputRef.current += data;
      if (instantPromptActiveRef.current) {
        if (data === '\r') {
          localLineRef.current = '';
          term.write('\r\n');
        } else if (data === '\u007f') {
          if (localLineRef.current.length > 0) {
            localLineRef.current = localLineRef.current.slice(0, -1);
            term.write('\b \b');
          }
        } else if (data.length === 1 && data >= ' ') {
          localLineRef.current += data;
          term.write(data);
        }
      }
    });

    const observer = new ResizeObserver(() => {
      window.requestAnimationFrame(() => {
        safeFit();
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN && term.cols > 0 && term.rows > 0) {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
      });
    });
    observer.observe(host);

    return () => {
      window.cancelAnimationFrame(rafId);
      observer.disconnect();
      dataDisp.dispose();
      instantPromptActiveRef.current = false;
      pendingInputRef.current = '';
      localLineRef.current = '';
      wsRef.current = null;
      fitAddonRef.current = null;
      term.dispose();
      termRef.current = null;
    };
    // Mount once per session pane target (never re-create XTerm when terminalId resolves)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasSessionTarget, targetAccountId, targetSessionName, isLiveMode]);

  useEffect(() => {
    const term = termRef.current;
    if (!term || !info || !terminalId) return;

    let disposed = false;
    const osc7Disp = term.parser.registerOscHandler(7, (data) => {
      const parsed = parseOsc7Path(data);
      if (parsed) {
        emitTerminalCwd(terminalId, parsed, sessionRefObj.current ?? undefined);
      }
      return true;
    });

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

    const sessionLabel = info.sessionName ?? activeSession?.name ?? 'shell';
    const gpuLabel = session?.accelerator ?? activeSession?.accelerator ?? 'CPU';

    // Live Go backend WebSocket PTY bridge
    if (isLiveMode && apiClient) {
      setWsStatus('connecting');
      const wsUrl = apiClient.buildWsUrl(`/api/ws/terminals/${encodeURIComponent(terminalId)}`);
      const ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      const sendResize = () => {
        if (ws.readyState === WebSocket.OPEN && term.cols > 0 && term.rows > 0) {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
      };

      const clearInstantPromptIfActive = () => {
        if (instantPromptActiveRef.current) {
          instantPromptActiveRef.current = false;
          localLineRef.current = '';
          term.write('\x1b[2J\x1b[H');
        }
      };

      ws.onopen = () => {
        if (disposed) return;
        setWsStatus('connected');
        safeFit();
        sendResize();
        if (pendingInputRef.current) {
          const queued = pendingInputRef.current;
          pendingInputRef.current = '';
          ws.send(new TextEncoder().encode(queued));
        }
        term.focus();
      };
      let captureTimer: number | null = null;
      let capturedInitialPrompt = false;
      const schedulePromptCapture = () => {
        if (capturedInitialPrompt || userTypedRef.current) return;
        if (captureTimer !== null) window.clearTimeout(captureTimer);
        captureTimer = window.setTimeout(() => {
          captureTimer = null;
          if (disposed || capturedInitialPrompt || userTypedRef.current) return;
          const captured = captureRenderedPromptAnsi(term);
          if (captured) {
            capturedInitialPrompt = true;
            saveCachedInstantPrompt(
              info.accountId,
              info.sessionName,
              settings.terminalShell || 'zsh',
              captured,
            );
          }
        }, 180);
      };

      ws.onmessage = (evt) => {
        clearInstantPromptIfActive();
        if (evt.data instanceof ArrayBuffer) {
          term.write(new Uint8Array(evt.data), schedulePromptCapture);
        } else if (typeof evt.data === 'string') {
          term.write(evt.data, schedulePromptCapture);
        }
      };
      ws.onerror = () => {
        if (!disposed) {
          clearInstantPromptIfActive();
          term.writeln(`\r\n\x1b[31m${t('panels.terminal.wsError')}\x1b[0m`);
        }
      };
      ws.onclose = (evt) => {
        if (!disposed) {
          setWsStatus('disconnected');
          const detail = evt.reason ? `code=${evt.code}, reason=${evt.reason}` : `code=${evt.code}`;
          term.writeln(`\r\n\x1b[90m${t('panels.terminal.wsDisconnected', { detail })}\x1b[0m`);
        }
      };

      const onSendInput = (evt: Event) => {
        const detail = (evt as CustomEvent<{ terminalId?: string; data?: string }>).detail;
        if (!detail || detail.terminalId !== terminalId || !detail.data) return;
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(new TextEncoder().encode(detail.data));
          term.focus();
        } else {
          pendingInputRef.current += detail.data;
        }
      };
      const onRequestCwd = (evt: Event) => {
        const detail = (evt as CustomEvent<{ terminalId?: string }>).detail;
        if (!detail || detail.terminalId !== terminalId) return;
        const known = terminalCwdMap.get(terminalId) ?? readBufferCwd();
        if (known) {
          emitTerminalCwd(terminalId, known, sessionRefObj.current ?? undefined);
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

      return () => {
        disposed = true;
        if (captureTimer !== null) window.clearTimeout(captureTimer);
        window.removeEventListener('colab:terminal-send-input', onSendInput);
        window.removeEventListener('colab:terminal-request-cwd', onRequestCwd);
        osc7Disp.dispose();
        if (wsRef.current === ws) wsRef.current = null;
        // Close WS ONLY — never terminate backend PTY on unmount/reload
        ws.close();
      };
    }

    // Demo/mock interactive shell (clears transient instant prompt cleanly if shown)
    if (instantPromptActiveRef.current) {
      instantPromptActiveRef.current = false;
      localLineRef.current = '';
      term.write('\x1b[2J\x1b[H');
    }

    let mockCwd = readCachedSessionCwd(info.accountId, info.sessionName);
    terminalCwdMap.set(terminalId, mockCwd);
    const makePrompt = () => `\x1b[36mroot@${sessionLabel}\x1b[0m:\x1b[33m${mockCwd}\x1b[0m# `;

    term.writeln(`\x1b[90m${t('panels.terminal.connectedViaSsh', { email: acct?.email ?? activeAccount?.email ?? '—', session: sessionLabel })}\x1b[0m`);
    term.writeln(`\x1b[90m${t('panels.terminal.ringBufferEnabled')}\x1b[0m`);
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
    term.writeln(`\x1b[90m${t('panels.terminal.demoHint')}\x1b[0m`);
    term.write(makePrompt());

    let line = '';
    const runCommand = (cmdRaw: string) => {
      const cmd = cmdRaw.trim();
      if (!cmd) return;
      if (cmd === 'help') {
        term.writeln(t('panels.terminal.demoCommands'));
      } else if (cmd === 'pwd') {
        term.writeln(mockCwd);
      } else if (cmd === 'cd' || cmd.startsWith('cd ')) {
        const arg = cmd.slice(2).trim().replace(/^['"]|['"]$/g, '');
        mockCwd = resolveMockPath(mockCwd, arg);
        terminalCwdMap.set(terminalId, mockCwd);
        saveCachedSessionCwd(info.accountId, info.sessionName, mockCwd);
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
        term.writeln(`\x1b[33m${t('panels.terminal.portDiscovered', { port })}\x1b[0m`);
      } else {
        term.writeln(t('panels.terminal.mockExecuted', { cmd }));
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
      emitTerminalCwd(terminalId, mockCwd, sessionRefObj.current ?? undefined);
    };
    window.addEventListener('colab:terminal-send-input', onMockSendInput);
    window.addEventListener('colab:terminal-request-cwd', onMockRequestCwd);

    return () => {
      disposed = true;
      window.removeEventListener('colab:terminal-send-input', onMockSendInput);
      window.removeEventListener('colab:terminal-request-cwd', onMockRequestCwd);
      osc7Disp.dispose();
      dataDisp.dispose();
    };
    // Intentionally attach once per terminal instance / reconnect trigger
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminalId, Boolean(info), isLiveMode, apiClient, reconnectSeq]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontFamily = terminalFontStack(settings.terminalFont, settings.terminalFallbackFont);
    term.options.fontSize = settings.terminalFontSize || 12.5;
  }, [settings.terminalFont, settings.terminalFallbackFont, settings.terminalFontSize]);

  if (!info && !pendingSession) {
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
              <h2 className="text-base font-semibold text-text-primary">{t('panels.terminal.welcomeTitle')}</h2>
              <p className="mt-1 text-xs text-text-secondary">{t('panels.terminal.welcomeSubtitle')}</p>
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
                      {openingKey === key ? t('panels.terminal.connecting') : t('panels.terminal.openTerminal')}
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
            ? t('panels.terminal.noActiveSession')
            : t('panels.terminal.sessionEnded')}
        </p>
      </div>
    );
  }

  const isPending = !info && Boolean(pendingSession);
  const effectiveStatus = isPending
    ? connectError
      ? 'exited'
      : 'instant'
    : isLiveMode
      ? wsStatus === 'connected'
        ? 'connected'
        : wsStatus === 'connecting'
          ? 'reconnecting'
          : 'exited'
      : (info?.status ?? 'connected');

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
                : effectiveStatus === 'instant'
                  ? 'animate-pulse bg-amber-accent'
                  : effectiveStatus === 'reconnecting'
                    ? 'bg-amber-accent'
                    : 'bg-danger'
            }`}
          />
          {!compactHeader && (
            <span className="truncate whitespace-nowrap font-mono text-text-primary">
              {acct?.email} / {targetSessionName}
            </span>
          )}
          <span
            className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] ${
              compactHeader ? 'text-text-secondary' : 'hidden bg-canvas text-text-muted xl:inline'
            }`}
          >
            {isPending
              ? connectError
                ? t('panels.terminal.connectFailed', { error: connectError })
                : t('panels.terminal.instantConnecting')
              : effectiveStatus === 'reconnecting'
                ? t('panels.terminal.reconnecting')
                : effectiveStatus === 'exited'
                  ? t('panels.terminal.disconnected')
                  : compactHeader
                    ? t('panels.terminal.connectedCompact')
                    : t('panels.terminal.bufferPersisted')}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {isPending ? (
            connectError && onRetryConnect ? (
              <button
                type="button"
                onClick={onRetryConnect}
                className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded bg-teal-soft px-2 text-teal-accent transition-colors hover:bg-teal-accent/25"
              >
                <RefreshCw className="h-3 w-3" />
                {t('panels.terminal.retryConnect')}
              </button>
            ) : null
          ) : (
            <>
              <button
                type="button"
                onClick={() => info && simulateTerminalReconnect(info.id)}
                className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 text-text-secondary transition-colors hover:bg-hover hover:text-text-primary"
                title={isLiveMode ? t('panels.terminal.reconnectTitle') : t('panels.terminal.reconnectDemoTitle')}
              >
                <RefreshCw className={`h-3 w-3 ${effectiveStatus === 'reconnecting' ? 'animate-spin text-amber-accent' : ''}`} />
                {isLiveMode ? t('panels.terminal.reconnect') : t('panels.terminal.reconnectDemo')}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!info) return;
                  terminateTerminal(info.id);
                  onTerminated?.(info.id);
                }}
                className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 text-text-secondary transition-colors hover:bg-danger-soft hover:text-danger"
                title={t('panels.terminal.terminateTitle')}
              >
                <Trash2 className="h-3 w-3" />
                {t('panels.terminal.terminate')}
              </button>
            </>
          )}
        </div>
      </div>
      <div ref={containerRef} className="min-h-0 flex-1 overflow-hidden" />
    </div>
  );
}
