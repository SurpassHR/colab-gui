import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DemoProvider } from '../demo/mockStore';
import { TopTabBar } from './TopTabBar';

afterEach(cleanup);

describe('TopTabBar', () => {
  test('keeps scrollable empty header draggable and avoids clipped outer ring borders', () => {
    const { container } = render(
      <DemoProvider>
        <TopTabBar
          activeTab={{ kind: 'vaults' }}
          openSessionTabs={[{ key: 'acc-alice::train-a100', accountId: 'acc-alice', sessionName: 'train-a100' }]}
          openDeployTabs={[]}
          onSelectTab={() => {}}
          onCloseSessionTab={() => {}}
          onCloseDeployTab={() => {}}
          onOpenNewSession={() => {}}
          onOpenDeployLog={() => {}}
          onOpenSettings={() => {}}
          onOpenMcpWizard={() => {}}
        />
      </DemoProvider>,
    );

    const header = container.querySelector('header');
    expect(header?.className).toContain('app-drag');
    const strip = container.querySelector('.overflow-x-auto');
    expect(strip?.className).not.toContain('app-no-drag');

    const vaultBtn = screen.getByRole('button', { name: '资源中心' });
    expect(vaultBtn.className).toContain('app-no-drag');
    expect(vaultBtn.className).toContain('border');
    expect(vaultBtn.className).not.toContain('ring-1');
  });

  test('switches tabs, closes session tab, and opens MCP popover', () => {
    const onSelectTab = vi.fn();
    const onCloseSessionTab = vi.fn();
    const onOpenMcpWizard = vi.fn();

    render(
      <DemoProvider>
        <TopTabBar
          activeTab={{ kind: 'vaults' }}
          openSessionTabs={[{ key: 'acc-alice::train-a100', accountId: 'acc-alice', sessionName: 'train-a100' }]}
          openDeployTabs={[]}
          onSelectTab={onSelectTab}
          onCloseSessionTab={onCloseSessionTab}
          onCloseDeployTab={() => {}}
          onOpenNewSession={() => {}}
          onOpenDeployLog={() => {}}
          onOpenSettings={() => {}}
          onOpenMcpWizard={onOpenMcpWizard}
        />
      </DemoProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'SFTP 文件' }));
    expect(onSelectTab).toHaveBeenCalledWith({ kind: 'sftp' });

    fireEvent.click(screen.getByRole('button', { name: '关闭标签 train-a100' }));
    expect(onCloseSessionTab).toHaveBeenCalledWith('acc-alice::train-a100');

    fireEvent.click(screen.getByRole('button', { name: 'MCP 服务' }));
    fireEvent.click(screen.getByRole('button', { name: '打开配置向导' }));
    expect(onOpenMcpWizard).toHaveBeenCalledTimes(1);
  });
});
