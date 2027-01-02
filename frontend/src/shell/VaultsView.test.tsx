import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { DemoProvider } from '../demo/mockStore';
import { VaultsView } from './VaultsView';

afterEach(cleanup);

describe('VaultsView', () => {
  test('renders fleet KPIs, filters sessions by search, and opens session on click', () => {
    const onOpenSession = vi.fn();
    render(
      <DemoProvider>
        <VaultsView
          onOpenAddAccount={() => {}}
          onOpenNewSession={() => {}}
          onOpenSession={onOpenSession}
          onOpenDeployLog={() => {}}
          onOpenSettings={() => {}}
          onOpenMcpWizard={() => {}}
        />
      </DemoProvider>,
    );

    expect(screen.getByText('207.3 CU')).toBeTruthy();
    expect(screen.getByText('18.55/hr')).toBeTruthy();
    expect(screen.getByText('3 台')).toBeTruthy();

    const search = screen.getByPlaceholderText('查找会话、账号、GPU 型号或部署模板…');
    fireEvent.change(search, { target: { value: 'gradio' } });
    const sessionsSection = screen.getByRole('heading', { name: '活动会话' }).closest('section')!;
    expect(within(sessionsSection).queryByText('train-a100')).toBeNull();
    expect(within(sessionsSection).getByText('gradio-l4')).toBeTruthy();

    fireEvent.change(search, { target: { value: '' } });
    fireEvent.click(within(sessionsSection).getByText('train-a100'));
    expect(onOpenSession).toHaveBeenCalledWith('acc-alice', 'train-a100');
  });

  test('passes template id when opening a new session from a template card', () => {
    const onOpenNewSession = vi.fn();
    render(
      <DemoProvider>
        <VaultsView
          onOpenAddAccount={() => {}}
          onOpenNewSession={onOpenNewSession}
          onOpenSession={() => {}}
          onOpenDeployLog={() => {}}
          onOpenSettings={() => {}}
          onOpenMcpWizard={() => {}}
        />
      </DemoProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /应用模板/ }));
    const card = screen.getByText('ComfyUI').closest('.rounded-xl') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: '新建会话并部署' }));
    expect(onOpenNewSession).toHaveBeenCalledWith('acc-alice', 'comfyui');
  });

  test('switches between vault navigation sections', () => {
    render(
      <DemoProvider>
        <VaultsView
          onOpenAddAccount={() => {}}
          onOpenNewSession={() => {}}
          onOpenSession={() => {}}
          onOpenDeployLog={() => {}}
          onOpenSettings={() => {}}
          onOpenMcpWizard={() => {}}
        />
      </DemoProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /应用模板/ }));
    expect(screen.getByText('ComfyUI')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /网络与代理/ }));
    expect(screen.getByText('代理出口')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /MCP 与日志/ }));
    expect(screen.getByRole('button', { name: '配置向导' })).toBeTruthy();
  });
});
