import { afterEach, describe, expect, test } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { DemoProvider } from '../demo/mockStore';
import { AccountsPanel } from './AccountsPanel';

afterEach(cleanup);

describe('AccountsPanel', () => {
  test('renders account Compute Units balance, burn rate, and estimated remaining hours', () => {
    render(
      <DemoProvider>
        <AccountsPanel
          onOpenAddAccount={() => {}}
          onOpenNewSession={() => {}}
          onOpenTerminal={() => {}}
        />
      </DemoProvider>,
    );

    expect(screen.getByText('alice.ml@gmail.com')).toBeTruthy();
    expect(screen.getByText('142.80 CU')).toBeTruthy();
    expect(screen.getByText('13.73/hr')).toBeTruthy();
    expect(screen.getByText('余 ~10.4h')).toBeTruthy();
    expect(screen.getByText('总 CU')).toBeTruthy();
    expect(screen.getByText('CU/h')).toBeTruthy();
    expect(screen.getByText('2 台')).toBeTruthy();
    expect(screen.queryByText(/Infinity|NaN/)).toBeNull();
  });

  test('renders fleet totals matching initial demo accounts', () => {
    render(
      <DemoProvider>
        <AccountsPanel
          onOpenAddAccount={() => {}}
          onOpenNewSession={() => {}}
          onOpenTerminal={() => {}}
        />
      </DemoProvider>,
    );

    expect(screen.getByText('207')).toBeTruthy();
    expect(screen.getByText('18.6')).toBeTruthy();
    expect(screen.getByText('2 账号 · 3 会话')).toBeTruthy();
  });
});
