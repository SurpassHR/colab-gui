import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipLayer } from './TooltipLayer';

function pointerOver(el: Element) {
  fireEvent(el, new Event('pointerover', { bubbles: true, cancelable: true }));
}

function pointerOut(el: Element, relatedTarget?: Element | null) {
  const event = new MouseEvent('pointerout', {
    bubbles: true,
    cancelable: true,
    relatedTarget: relatedTarget ?? null,
  });
  Object.defineProperty(event, 'type', { value: 'pointerout' });
  el.dispatchEvent(event);
}

describe('TooltipLayer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('shows tooltip quickly on hover, suppresses native title, and restores it on leave', () => {
    render(
      <div>
        <button type="button" title="刷新目录">
          刷新
        </button>
        <TooltipLayer />
      </div>,
    );

    const btn = screen.getByRole('button', { name: '刷新' });
    const tip = screen.getByRole('tooltip', { hidden: true });

    act(() => {
      pointerOver(btn);
    });
    expect(btn.hasAttribute('title')).toBe(false);
    expect(tip.getAttribute('data-open')).toBe('false');

    act(() => {
      vi.advanceTimersByTime(179);
    });
    expect(tip.getAttribute('data-open')).toBe('false');

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(tip.getAttribute('data-open')).toBe('true');
    expect(tip.textContent).toBe('刷新目录');
    expect(btn.getAttribute('aria-describedby')).toBe(tip.id);

    act(() => {
      pointerOut(btn);
      vi.advanceTimersByTime(80);
    });
    expect(tip.getAttribute('data-open')).toBe('false');
    expect(btn.getAttribute('title')).toBe('刷新目录');
    expect(btn.hasAttribute('aria-describedby')).toBe(false);
  });

  it('switches immediately with 0ms delay when warm', () => {
    render(
      <div>
        <button type="button" title="后退">
          后退
        </button>
        <button type="button" title="前进">
          前进
        </button>
        <TooltipLayer />
      </div>,
    );

    const back = screen.getByRole('button', { name: '后退' });
    const fwd = screen.getByRole('button', { name: '前进' });
    const tip = screen.getByRole('tooltip', { hidden: true });

    act(() => {
      pointerOver(back);
      vi.advanceTimersByTime(180);
    });
    expect(tip.textContent).toBe('后退');

    act(() => {
      pointerOut(back, fwd);
      pointerOver(fwd);
    });
    expect(tip.getAttribute('data-open')).toBe('true');
    expect(tip.textContent).toBe('前进');
    expect(back.getAttribute('title')).toBe('后退');
  });

  it('does not attach duplicate aria-describedby when aria-label matches title', () => {
    render(
      <div>
        <button type="button" aria-label="刷新目录" title="刷新目录">
          <svg aria-hidden="true" />
        </button>
        <TooltipLayer />
      </div>,
    );

    const btn = screen.getByRole('button', { name: '刷新目录' });
    const tip = screen.getByRole('tooltip', { hidden: true });

    act(() => {
      pointerOver(btn);
      vi.advanceTimersByTime(180);
    });
    expect(tip.textContent).toBe('刷新目录');
    expect(btn.hasAttribute('aria-describedby')).toBe(false);
  });

  it('dismisses immediately on Escape or pointerdown and keeps updated title', () => {
    render(
      <div>
        <button type="button" title="收起侧栏">
          收起
        </button>
        <TooltipLayer />
      </div>,
    );

    const btn = screen.getByRole('button', { name: '收起' });
    const tip = screen.getByRole('tooltip', { hidden: true });

    act(() => {
      pointerOver(btn);
      vi.advanceTimersByTime(180);
    });
    expect(tip.getAttribute('data-open')).toBe('true');

    // Simulate Escape dismissal
    act(() => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(tip.getAttribute('data-open')).toBe('false');
    expect(btn.getAttribute('title')).toBe('收起侧栏');

    // Simulate dynamic title update while hovered
    act(() => {
      pointerOver(btn);
      vi.advanceTimersByTime(180);
      btn.setAttribute('title', '展开侧栏');
      fireEvent.pointerDown(btn);
    });
    expect(tip.getAttribute('data-open')).toBe('false');
    expect(btn.getAttribute('title')).toBe('展开侧栏');
  });

  it('stays open while hovering over the tooltip itself', () => {
    render(
      <div>
        <button type="button" title="悬停可阅读的提示">
          操作
        </button>
        <TooltipLayer />
      </div>,
    );

    const btn = screen.getByRole('button', { name: '操作' });
    const tip = screen.getByRole('tooltip', { hidden: true });

    act(() => {
      pointerOver(btn);
      vi.advanceTimersByTime(180);
      pointerOut(btn, tip);
      fireEvent(tip, new Event('pointerenter'));
      vi.advanceTimersByTime(200);
    });
    expect(tip.getAttribute('data-open')).toBe('true');
  });

  it('flips tooltip below trigger when button sits near the macOS titlebar zone', () => {
    render(
      <div>
        <button type="button" title="搜索会话">
          搜索
        </button>
        <TooltipLayer />
      </div>,
    );

    const btn = screen.getByRole('button', { name: '搜索' });
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue({
      top: 44,
      bottom: 72,
      left: 44,
      right: 72,
      width: 28,
      height: 28,
      x: 44,
      y: 44,
      toJSON: () => ({}),
    });

    const tip = screen.getByRole('tooltip', { hidden: true });
    vi.spyOn(tip, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      bottom: 28,
      left: 0,
      right: 72,
      width: 72,
      height: 28,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    act(() => {
      pointerOver(btn);
      vi.advanceTimersByTime(180);
    });
    expect(tip.getAttribute('data-side')).toBe('bottom');
    expect(parseFloat(tip.style.top)).toBeGreaterThanOrEqual(72);
  });
});
