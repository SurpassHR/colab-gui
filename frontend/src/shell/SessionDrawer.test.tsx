import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DemoProvider } from '../demo/mockStore';
import { SessionDrawer } from './SessionDrawer';

afterEach(cleanup);

describe('SessionDrawer', () => {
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
          splitActive={false}
          onWidthChange={() => {}}
          onTabChange={onTabChange}
          onToggleSide={() => {}}
          onToggleSplit={() => {}}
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
          splitActive={false}
          onWidthChange={() => {}}
          onTabChange={() => {}}
          onToggleSide={() => {}}
          onToggleSplit={() => {}}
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
