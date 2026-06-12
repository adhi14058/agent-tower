// The ⚑ Needs-you inbox (Plan 5). The cross-project queue of everything waiting on
// a human, from GET /api/inbox — grouped by kind (session · op · conflict ·
// preference), oldest-waiting first within each group. Every row is a jump-to
// (navigation routed through App's setView, since this app has no URL router);
// retryable rows (failed/needs-you ops) get a Retry action.
//
// Phosphor discipline: mono, no fills, comment-style # labels in --text-3, --warn
// accent on waiting rows, --ok tone for the empty "nothing needs you" state.
import { useCallback, useEffect, useState } from 'react';
import type { InboxItem, InboxKind, InboxResponse } from '../types';
import { getInbox } from '../lib/insightsApi';
import Loading from '../components/states/Loading';
import ErrorState from '../components/states/Error';

const KIND_ORDER: InboxKind[] = ['session', 'op', 'conflict', 'preference'];
const KIND_LABEL: Record<InboxKind, string> = {
  session: 'sessions',
  op: 'ops',
  conflict: 'conflicts',
  preference: 'proposed preferences',
};
const KIND_GLYPH: Record<InboxKind, string> = {
  session: '◑',
  op: '⚒',
  conflict: '⇄',
  preference: '★',
};

function ago(since: number): string {
  if (!since) return '—';
  const ms = Date.now() - since;
  if (ms < 0) return 'just now';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function Row({
  item, onJump, onRetry,
}: { item: InboxItem; onJump: (it: InboxItem) => void; onRetry: (id: string) => void }) {
  return (
    <div
      data-testid={`inbox-item-${item.id}`}
      data-kind={item.kind}
      className="flex items-center gap-2 px-2 py-1.5 border-b border-border-1 last:border-b-0 hover:bg-bg-2 transition-colors min-w-0"
    >
      <span className="text-warn shrink-0" aria-hidden>{KIND_GLYPH[item.kind]}</span>
      <button
        type="button"
        data-testid={`inbox-jump-${item.id}`}
        onClick={() => onJump(item)}
        className="flex-1 min-w-0 text-left"
        title={item.title}
      >
        {/* title rendered as a React text node → escaped */}
        <div className="text-text-1 text-xs truncate">{item.title}</div>
        <div className="text-text-3 text-[10px] truncate">
          {item.project && <span>{item.project}{item.feature ? ` · ${item.feature}` : ''} · </span>}
          {ago(item.since)}
        </div>
      </button>
      {item.retryable && (
        <button
          type="button"
          data-testid={`inbox-retry-${item.id}`}
          onClick={() => onRetry(item.id)}
          className="shrink-0 px-1.5 py-0.5 rounded-sm border border-border-2 text-text-2 hover:border-accent hover:text-text-1 transition-colors text-[11px]"
        >
          ↺ retry
        </button>
      )}
    </div>
  );
}

interface InboxPageProps {
  onJumpTo: (item: InboxItem) => void;
  onRetryOp: (id: string) => void;
  // Bumped by App on socket status/op events so the page re-pulls.
  refreshSignal?: number;
}

export default function InboxPage({ onJumpTo, onRetryOp, refreshSignal = 0 }: InboxPageProps) {
  const [data, setData] = useState<InboxResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try { setData(await getInbox()); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load, refreshSignal]);

  if (loading) return <Frame><Loading label="# loading inbox" /></Frame>;
  if (error && !data) {
    return <Frame><ErrorState label="# inbox error" message={error} onRetry={() => { setLoading(true); load(); }} /></Frame>;
  }

  const items = data?.items ?? [];
  const grouped = KIND_ORDER
    .map((kind) => ({ kind, rows: items.filter((i) => i.kind === kind) }))
    .filter((g) => g.rows.length > 0);

  return (
    <Frame>
      <div className="h-full flex flex-col min-h-0">
        <div className="shrink-0 px-3 py-2 border-b border-border-1 flex items-center gap-2 text-xs">
          <span className="text-accent">⚑</span>
          <span className="text-text-1">needs you</span>
          <span className="text-text-3">· {data?.count ?? 0}</span>
          <div className="flex-1" />
          <button
            type="button"
            onClick={load}
            className="px-1.5 py-0.5 rounded-sm border border-border-2 text-text-2 hover:border-accent hover:text-text-1 transition-colors"
          >
            ↻
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto">
          {items.length === 0 ? (
            <div data-testid="inbox-empty" className="h-full flex flex-col items-center justify-center gap-gap text-center px-6">
              <div className="text-ok text-sm"># nothing needs you</div>
              <div className="text-text-2 text-xs max-w-sm leading-relaxed">All sessions, ops, conflicts and preferences are clear.</div>
            </div>
          ) : (
            grouped.map((g) => (
              <section key={g.kind} className="mb-1" data-testid={`inbox-group-${g.kind}`}>
                <div className="px-2 py-1 font-mono text-[11px] text-text-3 flex items-baseline justify-between select-none">
                  <span># {KIND_LABEL[g.kind]}</span>
                  <span aria-hidden>{g.rows.length}</span>
                </div>
                {g.rows.map((it) => (
                  <Row key={it.id} item={it} onJump={onJumpTo} onRetry={onRetryOp} />
                ))}
              </section>
            ))
          )}
        </div>
      </div>
    </Frame>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div data-testid="inbox-page" className="absolute inset-0 z-20 bg-bg-0 font-mono overflow-hidden">
      {children}
    </div>
  );
}
