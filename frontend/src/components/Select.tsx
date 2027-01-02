import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { useT } from '../i18n';

export interface SelectOption {
  value: string;
  label: string;
}

interface SelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  filterable?: boolean;
  compact?: boolean;
  className?: string;
  ariaLabel?: string;
}

export function Select({
  value,
  options,
  onChange,
  placeholder,
  filterable = false,
  compact = false,
  className = 'w-full',
  ariaLabel,
}: SelectProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const rootRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const selected = options.find((opt) => opt.value === value);
  const visibleOptions = options.filter((opt) => {
    const q = filter.trim().toLowerCase();
    if (!q) return true;
    return opt.label.toLowerCase().includes(q) || opt.value.toLowerCase().includes(q);
  });

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    optionRefs.current[activeIndex]?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, open]);

  const openMenu = () => {
    setFilter('');
    const initial = options.findIndex((opt) => opt.value === value);
    setActiveIndex(initial >= 0 ? initial : options.length > 0 ? 0 : -1);
    setOpen(true);
  };

  const choose = (opt: SelectOption) => {
    onChange(opt.value);
    setOpen(false);
  };

  const heightClass = compact ? 'h-7 px-1.5 text-xs' : 'h-9 px-3 text-xs';

  return (
    <div
      ref={rootRef}
      className={`relative ${className}`}
      onKeyDown={(event) => {
        if (!open) {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            openMenu();
          }
          return;
        }
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          if (visibleOptions.length > 0) {
            setActiveIndex((prev) => (prev + 1) % visibleOptions.length);
          }
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          if (visibleOptions.length > 0) {
            setActiveIndex((prev) => (prev <= 0 ? visibleOptions.length - 1 : prev - 1));
          }
        } else if (event.key === 'Home') {
          event.preventDefault();
          if (visibleOptions.length > 0) setActiveIndex(0);
        } else if (event.key === 'End') {
          event.preventDefault();
          if (visibleOptions.length > 0) setActiveIndex(visibleOptions.length - 1);
        } else if (event.key === 'Enter') {
          if (activeIndex >= 0 && visibleOptions[activeIndex]) {
            event.preventDefault();
            choose(visibleOptions[activeIndex]);
          }
        } else if (event.key === 'Tab') {
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (open) setOpen(false);
          else openMenu();
        }}
        className={`flex w-full items-center justify-between gap-2 rounded-md bg-canvas font-mono ${heightClass} text-left text-text-primary transition-colors hover:bg-raised focus:bg-raised focus:outline-none`}
      >
        <span className={`truncate ${selected ? '' : 'text-text-muted'}`}>
          {selected ? selected.label : placeholder ?? t('panels.select.placeholder')}
        </span>
        <ChevronDown
          className={`shrink-0 text-text-muted transition-transform ${compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 w-full min-w-[120px] rounded-md border border-white/10 bg-panel p-2 shadow-xl">
          {filterable && (
            <input
              autoFocus
              type="text"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setActiveIndex(0);
              }}
              placeholder={t('panels.select.filterPlaceholder')}
              className="mb-2 h-8 w-full rounded bg-canvas px-2.5 text-xs text-text-primary placeholder:text-text-muted focus:outline-none"
            />
          )}
          <div role="listbox" className="max-h-56 overflow-y-auto">
            {visibleOptions.map((opt, idx) => {
              const active = opt.value === value;
              const focused = idx === activeIndex;
              return (
                <button
                  key={opt.value || '__empty__'}
                  ref={(el) => {
                    optionRefs.current[idx] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => choose(opt)}
                  className={`flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs transition-colors ${
                    focused ? 'bg-hover' : ''
                  } ${active ? 'text-teal-accent' : 'text-text-primary'}`}
                >
                  <span className="truncate">{opt.label}</span>
                  {active && <Check className="h-3 w-3 shrink-0" />}
                </button>
              );
            })}
            {visibleOptions.length === 0 && (
              <div className="px-2 py-1.5 text-xs text-text-muted">{t('panels.select.noMatches')}</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
