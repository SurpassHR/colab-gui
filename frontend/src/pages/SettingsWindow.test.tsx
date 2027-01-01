import { afterEach, describe, expect, test } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SettingsWindow } from './SettingsWindow';

afterEach(cleanup);

describe('SettingsWindow', () => {
  test('opens on App tab, filters settings via search, and shows save bar when dirty', () => {
    render(<SettingsWindow />);

    expect(screen.getByText('Colab GUI')).toBeTruthy();
    expect(screen.getByRole('button', { name: /检查更新/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '保存设置' })).toBeNull();

    const search = screen.getByPlaceholderText('搜索设置');
    fireEvent.change(search, { target: { value: '终端' } });
    expect(screen.getByRole('button', { name: '终端' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'SFTP' })).toBeNull();

    fireEvent.change(search, { target: { value: '不存在的分类' } });
    expect(screen.getByText('没有匹配的设置项')).toBeTruthy();

    fireEvent.change(search, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '代理与网络' }));
    const proxyInput = screen.getByPlaceholderText('http://127.0.0.1:7890');
    fireEvent.change(proxyInput, { target: { value: 'http://127.0.0.1:1080' } });

    expect(screen.getByText('有未保存的更改')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
    expect(screen.queryByText('有未保存的更改')).toBeNull();
  });
});
