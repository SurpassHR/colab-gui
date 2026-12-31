import { describe, expect, test } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DemoProvider } from '../demo/mockStore';
import { AccountsPanel } from './AccountsPanel';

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
    expect(screen.queryByText(/Infinity|NaN/)).toBeNull();
  });
});
