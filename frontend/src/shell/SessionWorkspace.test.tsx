import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TerminalInfo } from '../api/types';
import { SessionWorkspace } from './SessionWorkspace';

const mockState = vi.hoisted(() => ({
  accounts: [
    {
      id: 'acc-1',
      email: 'alice@example.com',
      displayName: 'Alice',
      sessions: [
        {
          name: 'train-l4',
          accelerator: 'L4',
          highMem: false,
          driveMounted: false,
          status: 'running',
          remoteOnly: false,
        },
        {
          name: 'ext-t4',
          accelerator: 'T4',
          highMem: false,
          driveMounted: false,
          status: 'running',
          remoteOnly: true,
          endpoint: 'ep-ext',
        },
      ],
    },
  ],
  terminals: [] as TerminalInfo[],
  deployments: [],
  telemetry: {},
  isLiveMode: true,
  isDesktopMode: false,
  createTerminal: vi.fn(),
  startDriveMount: vi.fn(),
  restartKernel: vi.fn(),
  stopSession: vi.fn(),
  adoptSession: vi.fn(),
  cancelDeployment: vi.fn(),
  selectSession: vi.fn(),
  pushToast: vi.fn(),
}));

vi.mock('../demo/mockStore', () => ({
  useDemo: () => mockState,
}));

vi.mock('../panels/TerminalPanel', () => ({
  TerminalPanel: ({
    terminalId,
    pendingSession,
    connectError,
    onRetryConnect,
    onTerminated,
  }: {
    terminalId: string;
    pendingSession?: { accountId: string; sessionName: string };
    connectError?: string | null;
    onRetryConnect?: () => void;
    onTerminated?: (id: string) => void;
  }) => (
    <div data-testid="mock-terminal" data-pending={pendingSession?.sessionName ?? ''}>
      {terminalId || (connectError ? `ERROR:${connectError}` : `INSTANT:${pendingSession?.sessionName ?? ''}`)}
      {terminalId && onTerminated && (
        <button type="button" onClick={() => onTerminated(terminalId)}>
          {`终止:${terminalId}`}
        </button>
      )}
      {connectError && onRetryConnect && (
        <button type="button" onClick={onRetryConnect}>
          重试连接
        </button>
      )}
    </div>
  ),
}));

vi.mock('./SessionDrawer', () => ({
  SessionDrawer: ({ onSelectSplitMode }: { onSelectSplitMode: (m: 'none' | 'horizontal' | 'vertical') => void }) => (
    <div data-testid="mock-drawer">
      <button type="button" onClick={() => onSelectSplitMode('horizontal')}>
        左右分屏
      </button>
    </div>
  ),
}));

const baseProps = {
  accountId: 'acc-1',
  sessionName: 'train-l4',
  isActive: true,
  drawerOpen: false,
  drawerTab: 'files' as const,
  drawerSide: 'left' as const,
  drawerWidth: 320,
  onDrawerOpenChange: vi.fn(),
  onDrawerTabChange: vi.fn(),
  onDrawerWidthChange: vi.fn(),
  onToggleDrawerSide: vi.fn(),
  onExpandSftp: vi.fn(),
  onOpenPreview: vi.fn(),
  onOpenDeployLog: vi.fn(),
  onOpenNewSession: vi.fn(),
};

describe('SessionWorkspace instant prompt & optimistic split', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    mockState.terminals = [];
  });

  it('mounts instant prompt at frame 0 while auto-creating SSH terminal', async () => {
    const created: TerminalInfo = {
      id: 'term-1',
      accountId: 'acc-1',
      sessionName: 'train-l4',
      title: 'train-l4',
      status: 'connected',
      bufferBytes: 0,
      maxBufferBytes: 262144,
    };
    let resolveCreate!: (term: TerminalInfo) => void;
    mockState.createTerminal.mockImplementationOnce(
      () =>
        new Promise<TerminalInfo>((resolve) => {
          resolveCreate = resolve;
        }),
    );

    const { rerender } = render(<SessionWorkspace {...baseProps} />);

    // Frame 0 renders instant prompt directly without blocking spinner or welcome screen
    expect(screen.getByTestId('mock-terminal').textContent).toBe('INSTANT:train-l4');
    expect(screen.queryByText(/欢迎使用 Colab GUI/)).toBeNull();

    await waitFor(() => {
      expect(mockState.createTerminal).toHaveBeenCalledTimes(1);
      expect(mockState.createTerminal).toHaveBeenCalledWith('acc-1', 'train-l4');
    });

    mockState.terminals = [created];
    resolveCreate(created);
    rerender(<SessionWorkspace {...baseProps} />);
    await waitFor(() => {
      expect(screen.getByTestId('mock-terminal').textContent).toContain('term-1');
    });
  });

  it('optimistically opens second split pane with instant prompt before createTerminal resolves', async () => {
    mockState.terminals = [
      {
        id: 'term-1',
        accountId: 'acc-1',
        sessionName: 'train-l4',
        title: 'train-l4',
        status: 'connected',
        bufferBytes: 0,
        maxBufferBytes: 262144,
      },
    ];
    let resolveSecond!: (term: TerminalInfo) => void;
    mockState.createTerminal.mockImplementationOnce(
      () =>
        new Promise<TerminalInfo>((resolve) => {
          resolveSecond = resolve;
        }),
    );

    render(<SessionWorkspace {...baseProps} />);
    expect(screen.getAllByTestId('mock-terminal')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: '左右分屏' }));

    // Immediately shows 2 panes without waiting for SSH channel creation
    const panes = screen.getAllByTestId('mock-terminal');
    expect(panes).toHaveLength(2);
    expect(panes[0].textContent).toContain('term-1');
    expect(panes[1].textContent).toBe('INSTANT:train-l4');

    const term2: TerminalInfo = {
      id: 'term-2',
      accountId: 'acc-1',
      sessionName: 'train-l4',
      title: 'train-l4',
      status: 'connected',
      bufferBytes: 0,
      maxBufferBytes: 262144,
    };
    mockState.terminals = [...mockState.terminals, term2];
    resolveSecond(term2);
    await waitFor(() => {
      expect(screen.getAllByTestId('mock-terminal')[1].textContent).toContain('term-2');
    });
  });

  it('shows inline retry action instead of welcome screen when auto-connect fails', async () => {
    mockState.createTerminal.mockResolvedValue(null);

    render(<SessionWorkspace {...baseProps} />);

    await waitFor(() => {
      expect(screen.getByTestId('mock-terminal').textContent).toContain('ERROR:SSH 通道建立失败');
    });
    expect(screen.queryByText(/欢迎使用 Colab GUI/)).toBeNull();
    expect(mockState.createTerminal).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '重试连接' }));
    await waitFor(() => {
      expect(mockState.createTerminal).toHaveBeenCalledTimes(2);
    });
  });

  it('does not auto-create terminal for remoteOnly sessions', () => {
    render(<SessionWorkspace {...baseProps} sessionName="ext-t4" />);

    expect(screen.getByRole('button', { name: '接管远端会话' })).toBeTruthy();
    expect(mockState.createTerminal).not.toHaveBeenCalled();
  });

  it('collapses split view cleanly when terminating secondary or primary pane', async () => {
    mockState.terminals = [
      {
        id: 'term-1',
        accountId: 'acc-1',
        sessionName: 'train-l4',
        title: 'train-l4',
        status: 'connected',
        bufferBytes: 0,
        maxBufferBytes: 262144,
      },
      {
        id: 'term-2',
        accountId: 'acc-1',
        sessionName: 'train-l4',
        title: 'train-l4',
        status: 'connected',
        bufferBytes: 0,
        maxBufferBytes: 262144,
      },
    ];

    const { rerender } = render(<SessionWorkspace {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: '左右分屏' }));
    expect(screen.getAllByTestId('mock-terminal')).toHaveLength(2);

    // Terminate secondary pane -> collapses back to term-1
    mockState.terminals = [mockState.terminals[0]];
    fireEvent.click(screen.getByRole('button', { name: '终止:term-2' }));
    rerender(<SessionWorkspace {...baseProps} />);
    expect(screen.getAllByTestId('mock-terminal')).toHaveLength(1);
    expect(screen.getByTestId('mock-terminal').textContent).toContain('term-1');

    // Terminate sole pane -> shows clean terminated state instead of stuck instant prompt
    mockState.terminals = [];
    fireEvent.click(screen.getByRole('button', { name: '终止:term-1' }));
    rerender(<SessionWorkspace {...baseProps} />);
    expect(screen.getByText('终端进程已终止')).toBeTruthy();
    expect(screen.getByRole('button', { name: '打开新终端' })).toBeTruthy();
  });

  it('promotes secondary pane when terminating primary pane in split mode', () => {
    mockState.terminals = [
      {
        id: 'term-1',
        accountId: 'acc-1',
        sessionName: 'train-l4',
        title: 'train-l4',
        status: 'connected',
        bufferBytes: 0,
        maxBufferBytes: 262144,
      },
      {
        id: 'term-2',
        accountId: 'acc-1',
        sessionName: 'train-l4',
        title: 'train-l4',
        status: 'connected',
        bufferBytes: 0,
        maxBufferBytes: 262144,
      },
    ];

    const { rerender } = render(<SessionWorkspace {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: '左右分屏' }));
    expect(screen.getAllByTestId('mock-terminal')).toHaveLength(2);

    mockState.terminals = [mockState.terminals[1]];
    fireEvent.click(screen.getByRole('button', { name: '终止:term-1' }));
    rerender(<SessionWorkspace {...baseProps} />);
    expect(screen.getAllByTestId('mock-terminal')).toHaveLength(1);
    expect(screen.getByTestId('mock-terminal').textContent).toContain('term-2');
  });
});
