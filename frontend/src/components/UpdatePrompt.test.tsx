import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { UpdatePrompt } from './UpdatePrompt';

afterEach(() => {
  cleanup();
});

describe('UpdatePrompt', () => {
  test('hides duplicate releaseName matching the version', () => {
    render(
      <UpdatePrompt
        status={{
          state: 'available',
          version: '1.1.2',
          releaseName: 'v1.1.2',
          releaseNotes: 'Full Changelog: v1.1.1...v1.1.2',
          releaseDate: '2027-01-01T01:38:25Z',
        }}
        onUpdate={vi.fn()}
        onOpenRelease={vi.fn()}
        onDismiss={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText('发现新版本 v1.1.2')).toBeTruthy();
    expect(screen.queryByText('v1.1.2')).toBeNull();
    expect(screen.getByText('Full Changelog: v1.1.1...v1.1.2')).toBeTruthy();
  });

  test('renders releaseName when distinct from version', () => {
    render(
      <UpdatePrompt
        status={{
          state: 'available',
          version: '1.1.2',
          releaseName: 'Mac 签名与体积优化',
          releaseNotes: 'Full Changelog: v1.1.1...v1.1.2',
          releaseDate: '2027-01-01T01:38:25Z',
        }}
        onUpdate={vi.fn()}
        onOpenRelease={vi.fn()}
        onDismiss={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText('发现新版本 v1.1.2')).toBeTruthy();
    expect(screen.getByText('Mac 签名与体积优化')).toBeTruthy();
  });

  test('opens release page instead of downloading when canAutoInstall is false', () => {
    const onUpdate = vi.fn();
    const onOpenRelease = vi.fn();
    const releaseUrl = 'https://github.com/SurpassHR/colab-gui/releases/tag/v1.1.3';

    render(
      <UpdatePrompt
        status={{
          state: 'available',
          version: '1.1.3',
          releaseName: 'v1.1.3',
          releaseNotes: 'Fix',
          canAutoInstall: false,
          releaseUrl,
        }}
        onUpdate={onUpdate}
        onOpenRelease={onOpenRelease}
        onDismiss={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.queryByText('立即更新')).toBeNull();
    expect(screen.getByText('当前 macOS 版本未配置 Apple 签名，请手动下载新版安装包替换。')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '前往下载新版本' }));
    expect(onOpenRelease).toHaveBeenCalledWith(releaseUrl);
    expect(onUpdate).not.toHaveBeenCalled();
  });

  test('shows auto-update button when canAutoInstall is true', () => {
    const onUpdate = vi.fn();

    render(
      <UpdatePrompt
        status={{
          state: 'available',
          version: '1.1.3',
          releaseName: 'v1.1.3',
          releaseNotes: 'Fix',
          canAutoInstall: true,
        }}
        onUpdate={onUpdate}
        onOpenRelease={vi.fn()}
        onDismiss={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '立即更新' }));
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });
});
