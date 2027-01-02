import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DemoProvider } from '../demo/mockStore';
import { extractPromptCwd, parseOsc7Path } from '../panels/TerminalPanel';
import { SessionDrawer } from './SessionDrawer';

afterEach(cleanup);

describe('SessionDrawer', () => {
  test('renders separate bidirectional path sync buttons and triggers both callbacks', () => {
    const onSyncFromTerminal = vi.fn();
    const onCdInTerminal = vi.fn();
    render(
      <DemoProvider>
        <SessionDrawer
          accountId="acc-alice"
          sessionName="train-a100"
          activeTab="files"
          side="left"
          width={392}
          splitMode="none"
          onWidthChange={() => {}}
          onTabChange={() => {}}
          onToggleSide={() => {}}
          onSelectSplitMode={() => {}}
          onClose={() => {}}
          onExpandSftp={() => {}}
          onSyncFromTerminal={onSyncFromTerminal}
          onCdInTerminal={onCdInTerminal}
          onOpenPreview={() => {}}
          onOpenDeployLog={() => {}}
          onOpenNewSession={() => {}}
        />
      </DemoProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '终端 → 目录' }));
    expect(onSyncFromTerminal).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '目录 → 终端' }));
    expect(onCdInTerminal).toHaveBeenCalledWith('/content');
  });

  test('parses OSC 7 and prompt working directories accurately', () => {
    expect(parseOsc7Path('file://colab-9a2f/content/drive/My%20Drive')).toBe(
      '/content/drive/My Drive',
    );
    expect(parseOsc7Path('/content/checkpoints')).toBe('/content/checkpoints');
    expect(extractPromptCwd(['some output', 'root@train-a100:/content/drive/MyDrive# '])).toBe(
      '/content/drive/MyDrive',
    );
    expect(extractPromptCwd(['alice@host:/content/logs$'])).toBe('/content/logs');
  });

  test('uses container-query table classes with no viewport breakpoints and supports tab switches', () => {
    const onTabChange = vi.fn();
    const { container } = render(
      <DemoProvider>
        <SessionDrawer
          accountId="acc-alice"
          sessionName="train-a100"
          activeTab="files"
          side="left"
          width={392}
          splitMode="none"
          onWidthChange={() => {}}
          onTabChange={onTabChange}
          onToggleSide={() => {}}
          onSelectSplitMode={() => {}}
          onClose={() => {}}
          onExpandSftp={() => {}}
          onOpenPreview={() => {}}
          onOpenDeployLog={() => {}}
          onOpenNewSession={() => {}}
        />
      </DemoProvider>,
    );

    const fileContainer = container.querySelector('.drawer-files');
    expect(fileContainer).toBeTruthy();
    expect(fileContainer?.innerHTML).not.toMatch(/sm:table-cell|md:table-cell|xl:table-cell/);
    expect(screen.getByRole('separator', { name: '调整侧边栏宽度' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '系统监控 HUD' }));
    expect(onTabChange).toHaveBeenCalledWith('monitor');

    fireEvent.click(screen.getByRole('button', { name: '树形视图' }));
    expect(screen.getByText('drive')).toBeTruthy();
  });

  test('supports multi-select delete and right-click context menu', async () => {
    const onOpenPreview = vi.fn();
    render(
      <DemoProvider>
        <SessionDrawer
          accountId="acc-alice"
          sessionName="train-a100"
          activeTab="files"
          side="left"
          width={392}
          splitMode="none"
          onWidthChange={() => {}}
          onTabChange={() => {}}
          onToggleSide={() => {}}
          onSelectSplitMode={() => {}}
          onClose={() => {}}
          onExpandSftp={() => {}}
          onOpenPreview={onOpenPreview}
          onOpenDeployLog={() => {}}
          onOpenNewSession={() => {}}
        />
      </DemoProvider>,
    );

    fireEvent.doubleClick(screen.getByText('workspace'));
    await waitFor(() => expect(screen.getByText('train.py')).toBeTruthy());

    fireEvent.click(screen.getByText('train.py'));
    expect(onOpenPreview).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '删除选中 (1)' })).toBeTruthy();

    fireEvent.click(screen.getByText('eval.py'), { ctrlKey: true });
    expect(screen.getByRole('button', { name: '删除选中 (2)' })).toBeTruthy();

    fireEvent.doubleClick(screen.getByText('train.py'));
    expect(onOpenPreview).toHaveBeenCalledWith(expect.objectContaining({ path: '/content/workspace/train.py' }));

    fireEvent.contextMenu(screen.getByText('train.py'), { clientX: 40, clientY: 40 });
    expect(screen.getByRole('menuitem', { name: '复制路径' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: '删除选中 (2)' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '删除选中 (2)' }));
    await waitFor(() => {
      expect(screen.queryByText('train.py')).toBeNull();
      expect(screen.queryByText('eval.py')).toBeNull();
    });
  });

  test('renders notes scratchpad and saves changes to localStorage', () => {
    window.localStorage.clear();
    render(
      <DemoProvider>
        <SessionDrawer
          accountId="acc-alice"
          sessionName="train-a100"
          activeTab="notes"
          side="left"
          width={392}
          splitMode="none"
          onWidthChange={() => {}}
          onTabChange={() => {}}
          onToggleSide={() => {}}
          onSelectSplitMode={() => {}}
          onClose={() => {}}
          onExpandSftp={() => {}}
          onOpenPreview={() => {}}
          onOpenDeployLog={() => {}}
          onOpenNewSession={() => {}}
        />
      </DemoProvider>,
    );

    const area = screen.getByPlaceholderText('记录训练参数、路径或常用命令…');
    fireEvent.change(area, { target: { value: 'lr=2e-5' } });
    expect(window.localStorage.getItem('colab-gui:notes:acc-alice::train-a100')).toBe('lr=2e-5');
  });
});
