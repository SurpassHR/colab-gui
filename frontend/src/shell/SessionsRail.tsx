import { useMemo, useState } from 'react';
import { ChevronLeft, Plus, Search, X } from 'lucide-react';
import { useDemo } from '../demo/mockStore';
import { useT } from '../i18n';

const ACCEL_BADGE_COLORS: Record<string, string> = {
  A100: '#d9531e',
  H100: '#b91c1c',
  L4: '#0284c7',
  G4: '#0d9488',
  T4: '#d97706',
  V5E1: '#7c3aed',
  V6E1: '#6d28d9',
  CPU: '#475569',
};

interface SessionsRailProps {
  activeAccountId?: string;
  activeSessionName?: string;
  onSelectSession: (accountId: string, sessionName: string) => void;
  onOpenNewSession: (accountId: string) => void;
  onCollapse: () => void;
}

export function SessionsRail({
  activeAccountId,
  activeSessionName,
  onSelectSession,
  onOpenNewSession,
  onCollapse,
}: SessionsRailProps) {
  const { accounts } = useDemo();
  const t = useT();
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return accounts.flatMap((acct) =>
      acct.sessions
        .filter((session) => {
          if (!q) return true;
          return `${session.name} ${session.accelerator} ${acct.email}`.toLowerCase().includes(q);
        })
        .map((session) => ({ acct, session })),
    );
  }, [accounts, query]);

  return (
    <aside
      aria-label={t('shell.rail.title')}
      className="flex w-52 shrink-0 flex-col border-r border-[#252c38] bg-[#151920] text-text-primary"
    >
      {/* Top compact rail actions (matched to Netcatty's left host list bar) */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-1 border-b border-[#252c38] px-2 text-text-secondary">
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => onOpenNewSession(accounts[0]?.id ?? '')}
            disabled={accounts.length === 0}
            title={t('shell.common.newSession')}
            aria-label={t('shell.common.newSession')}
            className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setSearchOpen((v) => !v)}
            title={t('shell.rail.search')}
            aria-label={t('shell.rail.search')}
            className={`flex h-7 w-7 items-center justify-center rounded ${
              searchOpen ? 'bg-amber-soft text-amber-accent' : 'hover:bg-hover hover:text-text-primary'
            }`}
          >
            <Search className="h-3.5 w-3.5" />
          </button>
        </div>
        <button
          type="button"
          onClick={onCollapse}
          title={t('shell.topBar.collapseRail')}
          aria-label={t('shell.topBar.collapseRail')}
          className="flex h-7 w-7 items-center justify-center rounded hover:bg-hover hover:text-text-primary"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>
      </div>

      {searchOpen && (
        <div className="relative shrink-0 border-b border-[#252c38] px-2 py-1.5">
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setQuery('');
                setSearchOpen(false);
              }
            }}
            placeholder={t('shell.rail.filterPlaceholder')}
            className="h-7 w-full rounded bg-canvas pl-2 pr-6 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-amber-accent"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label={t('shell.rail.clearSearch')}
              className="absolute right-3.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      )}

      {/* Compact single-line session rows */}
      <div className="workbench-scroll flex-1 space-y-0.5 overflow-y-auto p-1.5">
        {items.length === 0 ? (
          <div className="px-2 py-6 text-center text-xs text-text-muted">
            {query ? t('shell.rail.noMatches') : t('shell.rail.empty')}
          </div>
        ) : (
          items.map(({ acct, session }) => {
            const isActive = acct.id === activeAccountId && session.name === activeSessionName;
            const badgeBg = ACCEL_BADGE_COLORS[session.accelerator] ?? '#475569';
            return (
              <button
                key={`${acct.id}::${session.name}`}
                type="button"
                onClick={() => onSelectSession(acct.id, session.name)}
                title={`${session.name} · ${acct.email} · ${session.accelerator}${session.highMem ? ' HM' : ''}`}
                className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
                  isActive
                    ? 'bg-raised font-medium text-text-primary'
                    : 'text-text-secondary hover:bg-hover/70 hover:text-text-primary'
                }`}
              >
                <span
                  className="flex h-4 w-4 shrink-0 items-center justify-center rounded-sm text-[10px] font-bold text-white"
                  style={{ backgroundColor: badgeBg }}
                >
                  {session.accelerator[0]}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono">{session.name}</span>
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    session.remoteOnly
                      ? 'bg-amber-accent'
                      : session.status === 'starting'
                        ? 'animate-pulse bg-amber-accent'
                        : 'bg-teal-accent'
                  }`}
                />
              </button>
            );
          })
        )}
      </div>

      {/* Bottom slim fleet count */}
      <div className="flex h-7 shrink-0 items-center justify-between border-t border-[#252c38] px-2.5 text-[10.5px] text-text-muted tabular-nums">
        <span>{t('shell.rail.accountsCount', { count: accounts.length })}</span>
        <span>{t('shell.rail.sessionsCount', { count: items.length })}</span>
      </div>
    </aside>
  );
}
