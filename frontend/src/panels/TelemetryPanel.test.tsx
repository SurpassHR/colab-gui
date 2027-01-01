import { afterEach, beforeAll, describe, expect, test } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DemoProvider } from '../demo/mockStore';
import { TelemetryPanel } from './TelemetryPanel';

afterEach(cleanup);

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});

describe('TelemetryPanel MCP config wizard', () => {
  test('opens wizard on MCP card click and switches agent tabs', () => {
    render(
      <DemoProvider>
        <TelemetryPanel />
      </DemoProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /MCP 服务/ }));
    expect(screen.getByText('MCP 配置向导')).toBeTruthy();
    expect(screen.getByText('通用 Agent 自配置提示词')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Claude Code' }));
    expect(screen.getByText('命令行一键添加')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Codex' }));
    expect(screen.getByText('~/.codex/config.toml')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'OpenCode' }));
    expect(screen.getByText('命令行添加（写入全局配置）')).toBeTruthy();
    expect(screen.getByText('~/.config/opencode/opencode.json 或项目 opencode.json')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'HTTP 直连' }));
    expect(screen.getByText('Streamable HTTP 配置')).toBeTruthy();
    expect(screen.getByText('读取当前 token（从发现文件）')).toBeTruthy();
  });

  test('renders compact HUD telemetry grid and network pulse bar', () => {
    render(
      <DemoProvider>
        <TelemetryPanel />
      </DemoProvider>,
    );

    expect(screen.getByText('CPU')).toBeTruthy();
    expect(screen.getByText('内存')).toBeTruthy();
    expect(screen.getByText('硬盘')).toBeTruthy();
    expect(screen.getByText('Drive OK')).toBeTruthy();
    expect(screen.getByText(/CU\/h/)).toBeTruthy();
    expect(screen.getByText(/ms$/)).toBeTruthy();
  });
});
