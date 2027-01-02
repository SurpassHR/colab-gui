import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

const INITIAL_HOVER_DELAY_MS = 180;
const INITIAL_FOCUS_DELAY_MS = 120;
const WARM_WINDOW_MS = 350;
const HIDE_GRACE_MS = 60;
const VIEWPORT_MARGIN = 8;
// Keep tooltips out from under macOS traffic lights / top titlebar (40–44px)
const TITLEBAR_SAFE_TOP = 44;
const GAP = 7;

type Side = 'top' | 'bottom';

interface TooltipState {
  text: string;
  anchor: HTMLElement;
  x: number;
  y: number;
  side: Side;
  arrowLeft: number;
  positioned: boolean;
}

function getPopoverMode(): 'hint' | 'manual' {
  if (typeof document === 'undefined') return 'manual';
  const probe = document.createElement('div');
  try {
    (probe as HTMLElement & { popover?: string }).popover = 'hint';
    return (probe as HTMLElement & { popover?: string }).popover === 'hint' ? 'hint' : 'manual';
  } catch {
    return 'manual';
  }
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

function isFocusVisible(el: HTMLElement): boolean {
  try {
    return el.matches(':focus-visible');
  } catch {
    return true;
  }
}

function getOwnAccessibleName(el: HTMLElement): string {
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const parts = labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ');
    const norm = normalizeText(parts);
    if (norm) return norm;
  }
  const ariaLabel = normalizeText(el.getAttribute('aria-label'));
  if (ariaLabel) return ariaLabel;
  return normalizeText(el.textContent);
}

function findTooltipAnchor(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const candidate = target.closest('[title], [data-tooltip-title]');
  if (!(candidate instanceof HTMLElement)) return null;
  if (candidate.tagName === 'IFRAME' || candidate.hasAttribute('data-native-title')) return null;
  const raw = candidate.getAttribute('title') ?? candidate.getAttribute('data-tooltip-title');
  if (!raw || !raw.trim()) return null;
  return candidate;
}

export function TooltipLayer() {
  const tooltipId = useId();
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const popoverModeRef = useRef<'hint' | 'manual'>(getPopoverMode());

  const [state, setState] = useState<TooltipState | null>(null);

  const showTimerRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const warmUntilRef = useRef<number>(0);
  const activeAnchorRef = useRef<HTMLElement | null>(null);
  const swappedAnchorRef = useRef<HTMLElement | null>(null);
  const addedDescribedByRef = useRef<HTMLElement | null>(null);
  const hoveringTooltipRef = useRef<boolean>(false);
  const visibleRef = useRef<boolean>(false);

  const clearTimers = () => {
    if (showTimerRef.current !== null) {
      window.clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  const restoreNativeTitle = (el: HTMLElement | null) => {
    if (!el) return;
    const saved = el.getAttribute('data-tooltip-title');
    if (saved !== null) {
      // Only restore if React/caller hasn't already written a newer title attribute
      if (!el.hasAttribute('title')) {
        el.setAttribute('title', saved);
      }
      el.removeAttribute('data-tooltip-title');
    }
    if (addedDescribedByRef.current === el) {
      if (el.getAttribute('aria-describedby') === tooltipId) {
        el.removeAttribute('aria-describedby');
      }
      addedDescribedByRef.current = null;
    }
    if (swappedAnchorRef.current === el) {
      swappedAnchorRef.current = null;
    }
  };

  const suppressNativeTitle = (el: HTMLElement): string | null => {
    const current = el.getAttribute('title');
    const saved = el.getAttribute('data-tooltip-title');
    const raw = current ?? saved;
    if (!raw || !raw.trim()) return null;

    if (swappedAnchorRef.current && swappedAnchorRef.current !== el) {
      restoreNativeTitle(swappedAnchorRef.current);
    }

    if (current !== null) {
      el.setAttribute('data-tooltip-title', current);
      el.removeAttribute('title');
      swappedAnchorRef.current = el;
    }
    return raw.trim();
  };

  const closePopover = () => {
    const node = tooltipRef.current;
    if (!node) return;
    const pop = node as HTMLDivElement & { hidePopover?: () => void };
    if (typeof pop.hidePopover === 'function') {
      try {
        if (node.matches(':popover-open')) {
          pop.hidePopover();
        }
      } catch {
        // Ignore invalid state errors during teardown
      }
    }
  };

  const hideNow = (restoreTitle = true) => {
    clearTimers();
    if (visibleRef.current) {
      warmUntilRef.current = Date.now() + WARM_WINDOW_MS;
    }
    visibleRef.current = false;
    hoveringTooltipRef.current = false;
    closePopover();
    if (restoreTitle) {
      restoreNativeTitle(swappedAnchorRef.current);
      restoreNativeTitle(activeAnchorRef.current);
    }
    activeAnchorRef.current = null;
    setState(null);
  };

  const showFor = (anchor: HTMLElement) => {
    if (!anchor.isConnected) {
      hideNow();
      return;
    }
    const text = suppressNativeTitle(anchor);
    if (!text) {
      hideNow();
      return;
    }

    // Wire aria-describedby only when it adds new info beyond the accessible name
    if (
      !anchor.hasAttribute('aria-describedby') &&
      normalizeText(text) !== getOwnAccessibleName(anchor)
    ) {
      anchor.setAttribute('aria-describedby', tooltipId);
      addedDescribedByRef.current = anchor;
    }

    activeAnchorRef.current = anchor;
    visibleRef.current = true;
    setState({
      text,
      anchor,
      x: -9999,
      y: -9999,
      side: 'top',
      arrowLeft: 16,
      positioned: false,
    });
  };

  const scheduleShow = (anchor: HTMLElement, baseDelay: number) => {
    clearTimers();
    const text = suppressNativeTitle(anchor);
    if (!text) return;

    if (activeAnchorRef.current === anchor && visibleRef.current) {
      return;
    }

    const isWarm = visibleRef.current || Date.now() < warmUntilRef.current;
    const delay = isWarm ? 0 : baseDelay;
    activeAnchorRef.current = anchor;

    if (delay === 0) {
      showFor(anchor);
      return;
    }

    showTimerRef.current = window.setTimeout(() => {
      showTimerRef.current = null;
      showFor(anchor);
    }, delay);
  };

  const scheduleHide = () => {
    if (showTimerRef.current !== null) {
      window.clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
    }
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      if (hoveringTooltipRef.current) return;
      hideNow();
    }, HIDE_GRACE_MS);
  };

  useLayoutEffect(() => {
    if (!state || state.positioned) return;
    const node = tooltipRef.current;
    if (!node) return;
    if (!state.anchor.isConnected) {
      hideNow();
      return;
    }

    const pop = node as HTMLDivElement & { showPopover?: () => void };
    if (typeof pop.showPopover === 'function') {
      try {
        if (!node.matches(':popover-open')) {
          pop.showPopover();
        }
      } catch {
        // Ignore if already open or unsupported
      }
    }

    const anchorRect = state.anchor.getBoundingClientRect();
    const tipRect = node.getBoundingClientRect();
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;

    const tipW = tipRect.width;
    const tipH = tipRect.height;

    const spaceAbove = anchorRect.top - TITLEBAR_SAFE_TOP;
    const spaceBelow = vh - anchorRect.bottom - VIEWPORT_MARGIN;

    let side: Side = 'top';
    if (spaceAbove < tipH + GAP && spaceBelow >= spaceAbove) {
      side = 'bottom';
    }

    const anchorCenterX = anchorRect.left + anchorRect.width / 2;
    const rawX = anchorCenterX - tipW / 2;
    const x = Math.max(VIEWPORT_MARGIN, Math.min(vw - tipW - VIEWPORT_MARGIN, rawX));

    let y = side === 'top' ? anchorRect.top - tipH - GAP : anchorRect.bottom + GAP;
    y = Math.max(VIEWPORT_MARGIN, Math.min(vh - tipH - VIEWPORT_MARGIN, y));

    const arrowLeft = Math.max(10, Math.min(Math.max(10, tipW - 10), anchorCenterX - x));

    setState((prev) =>
      prev && prev.anchor === state.anchor
        ? { ...prev, x: Math.round(x), y: Math.round(y), side, arrowLeft: Math.round(arrowLeft), positioned: true }
        : prev,
    );
  });

  useEffect(() => {
    const onPointerOver = (e: PointerEvent) => {
      if (tooltipRef.current?.contains(e.target as Node)) return;
      const anchor = findTooltipAnchor(e.target);
      if (!anchor) return;
      if (anchor === activeAnchorRef.current && (visibleRef.current || showTimerRef.current !== null)) {
        if (hideTimerRef.current !== null) {
          window.clearTimeout(hideTimerRef.current);
          hideTimerRef.current = null;
        }
        return;
      }
      scheduleShow(anchor, INITIAL_HOVER_DELAY_MS);
    };

    const onPointerOut = (e: PointerEvent) => {
      const current = activeAnchorRef.current;
      if (!current) return;
      const related = e.relatedTarget as Node | null;
      if (related && (current.contains(related) || tooltipRef.current?.contains(related))) {
        return;
      }
      const nextAnchor = findTooltipAnchor(related);
      if (nextAnchor && nextAnchor === current) return;
      if (visibleRef.current) {
        scheduleHide();
      } else {
        hideNow();
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      const anchor = findTooltipAnchor(e.target);
      if (!anchor) return;
      if (!isFocusVisible(anchor)) return;
      scheduleShow(anchor, INITIAL_FOCUS_DELAY_MS);
    };

    const onFocusOut = (e: FocusEvent) => {
      if (activeAnchorRef.current && e.target === activeAnchorRef.current) {
        hideNow();
      }
    };

    const onPointerDown = () => {
      hideNow();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (visibleRef.current || showTimerRef.current !== null)) {
        const wasVisible = visibleRef.current;
        hideNow();
        if (wasVisible) {
          e.stopPropagation();
        }
      }
    };

    const onDismiss = () => {
      if (visibleRef.current || showTimerRef.current !== null) {
        hideNow();
      }
    };

    document.addEventListener('pointerover', onPointerOver, true);
    document.addEventListener('pointerout', onPointerOut, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('scroll', onDismiss, true);
    document.addEventListener('wheel', onDismiss, { capture: true, passive: true });
    window.addEventListener('resize', onDismiss);
    window.addEventListener('blur', onDismiss);

    return () => {
      clearTimers();
      restoreNativeTitle(swappedAnchorRef.current);
      restoreNativeTitle(activeAnchorRef.current);
      document.removeEventListener('pointerover', onPointerOver, true);
      document.removeEventListener('pointerout', onPointerOut, true);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('scroll', onDismiss, true);
      document.removeEventListener('wheel', onDismiss, { capture: true });
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('blur', onDismiss);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleTooltipPointerEnter = () => {
    hoveringTooltipRef.current = true;
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  const handleTooltipPointerLeave = (e: React.PointerEvent<HTMLDivElement>) => {
    hoveringTooltipRef.current = false;
    const related = e.relatedTarget as Node | null;
    if (related && activeAnchorRef.current?.contains(related)) return;
    scheduleHide();
  };

  return (
    <div
      ref={tooltipRef}
      id={tooltipId}
      role="tooltip"
      data-side={state?.side ?? 'top'}
      data-open={state ? 'true' : 'false'}
      data-visible={state?.positioned ? 'true' : 'false'}
      {...({ popover: popoverModeRef.current } as Record<string, string>)}
      onPointerEnter={handleTooltipPointerEnter}
      onPointerLeave={handleTooltipPointerLeave}
      style={
        state
          ? ({
              left: `${state.x}px`,
              top: `${state.y}px`,
              '--arrow-left': `${state.arrowLeft}px`,
            } as React.CSSProperties)
          : undefined
      }
      className="colab-tooltip"
    >
      {state?.text ?? ''}
    </div>
  );
}
