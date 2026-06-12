// The ▦ Home dashboard (Plan 5). There is NO /api/home route — Home is composed
// CLIENT-SIDE from GET /api/sessions, /api/ops, /api/conflicts, /api/inbox, and
// (best-effort, degrading) per-session /cost. Counters, a triage list (needs-you →
// running → idle, every row a jump-to), a conflicts callout whose "resolve →"
// NAVIGATES to the graph Conflicts section (never auto-fires an op or a resolve),
// cost-per-project bars, and a "Today" stat block.
//
// Phosphor discipline: mono, no fills, comment-style # labels in --text-3, status
// colors --ok (running) / --warn (needs-you/idle) / --err (failed) only.
//
// NAVIGATION: this app has no URL router; navigation is App's setView/setActiveId/
// setSelectedOpId threaded in as callbacks (mirrors OpsPage's onSelect/onRetry).
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  Conflict, CostResponse, OpsList, SessionSummary,
} from '../types';
import { getConflicts, getCost } from '../lib/insightsApi';
import Loading from '../components/states/Loading';
import ErrorState from '../components/states/Error';

// The server emits session status 'active' (the running tone); 'idle' / 'needs-you'
// / 'exited' round it out (confirmed against summarize() in server.js).
type TriageKind = 'session' | 'op';
interface TriageRow {
  key: string;
  kind: TriageKind;
  id: string;
  title: string;
  sub: string;
  tone: 'ok' | 'warn' | 'err';
  rank: number; // sort key: needs-you(0) → running(1) → idle(2)
}

function Counter({
  label, value, tone, testid,
}: { label: string; value: number; tone: 'ok' | 'warn' | 'err' | 'text-1'; testid: string }) {
  const toneCls = tone === 'ok' ? 'text-ok' : tone === 'warn' ? 'text-warn' : tone === 'err' ? 'text-err' : 'text-text-1';
  return (
    <div className="border border-border-1 rounded-sm bg-bg-0 px-3 py-2 min-w-0">
      <div data-testid={testid} className={`text-xl tabular-nums ${toneCls}`}>{value}</div>
      <div className="text-text-3 text-[11px] truncate"># {label}</div>
    </div>
  );
}

interface HomePageProps {
  sessions: SessionSummary[];
  ops: OpsList;
  onJumpSession: (id: string) => void;
  onJumpOp: (id: string) => void;
  onResolveConflicts: () => void; // navigate-only to the graph Conflicts section
  refreshSignal?: number;
}

export default function HomePage({
  sessions, ops, onJumpSession, onJumpOp, onResolveConflicts, refreshSignal = 0,
}: HomePageProps) {
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [costByProject, setCostByProject] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Conflicts (a slice that degrades to [] on failure).
  const loadConflicts = useCallback(async () => {
    try { setConflicts(await getConflicts()); } catch { setConflicts([]); }
  }, []);

  // Per-session cost → per-project sum (each /cost call degrades independently).
  const loadCosts = useCallback(async (ss: SessionSummary[]) => {
    const acc: Record<string, number> = {};
    await Promise.all(ss.map(async (s) => {
      try {
        const c = (await getCost(s.id)) as CostResponse;
        if (c.available && typeof c.costUsd === 'number') {
          const key = s.projectName || s.project || 'unknown';
          acc[key] = (acc[key] || 0) + c.costUsd;
        }
      } catch { /* degrade: skip this session */ }
    }));
    setCostByProject(acc);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await loadConflicts();
        await loadCosts(sessions);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [loadConflicts, loadCosts, sessions, refreshSignal]);

  // --- counters --------------------------------------------------------------
  const counts = useMemo(() => {
    const running = sessions.filter((s) => s.status === 'active' || s.status === 'working').length;
    const idle = sessions.filter((s) => s.status === 'idle').length;
    const needsYou = sessions.filter((s) => s.status === 'needs-you').length;
    const all = [...ops.running, ...ops.queue, ...ops.recent];
    const queued = ops.queue.length;
    const failed = all.filter((o) => o.state === 'failed' || o.state === 'needs-you').length;
    return { running, idle, needsYou, queued, failed, openConflicts: conflicts.filter((c) => !c.resolved).length };
  }, [sessions, ops, conflicts]);

  // --- triage list (needs-you → running → idle; sessions + ops interleaved) ---
  const triage = useMemo<TriageRow[]>(() => {
    const rows: TriageRow[] = [];
    for (const s of sessions) {
      if (s.status === 'exited') continue;
      const rank = s.status === 'needs-you' ? 0 : (s.status === 'active' || s.status === 'working') ? 1 : 2;
      const tone = s.status === 'needs-you' ? 'warn' : (s.status === 'active' || s.status === 'working') ? 'ok' : 'warn';
      rows.push({
        key: `s:${s.id}`, kind: 'session', id: s.id,
        title: s.label || s.name || s.id,
        sub: `${s.projectName || s.project || ''} · ${s.status}`,
        tone, rank,
      });
    }
    for (const o of [...ops.running, ...ops.queue, ...ops.recent]) {
      if (o.state !== 'needs-you' && o.state !== 'failed') continue;
      rows.push({
        key: `o:${o.id}`, kind: 'op', id: o.id,
        title: o.name,
        sub: o.error ? `failed · ${o.error}` : 'needs you',
        tone: o.state === 'failed' ? 'err' : 'warn', rank: 0,
      });
    }
    rows.sort((a, b) => a.rank - b.rank);
    return rows;
  }, [sessions, ops]);

  // --- cost-per-project bars (incl. an internal/graph bar when present) -------
  const costBars = useMemo(() => {
    const entries = Object.entries(costByProject).sort((a, b) => b[1] - a[1]);
    const max = entries.reduce((m, [, v]) => Math.max(m, v), 0) || 1;
    return { entries, max };
  }, [costByProject]);

  if (loading) return <Frame><Loading label="# composing home" /></Frame>;
  if (error) return <Frame><ErrorState label="# home error" message={error} onRetry={() => { setLoading(true); loadConflicts(); loadCosts(sessions); }} /></Frame>;

  return (
    <Frame>
      <div className="h-full overflow-y-auto p-3 flex flex-col gap-3 max-w-[1100px]">
        {/* counter row */}
        <section>
          <p className="text-[11px] text-text-3 mb-1 select-none"># overview</p>
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
            <Counter label="running" value={counts.running} tone="ok" testid="home-count-running" />
            <Counter label="idle" value={counts.idle} tone="warn" testid="home-count-idle" />
            <Counter label="needs you" value={counts.needsYou} tone="warn" testid="home-count-needs-you" />
            <Counter label="queued ops" value={counts.queued} tone="warn" testid="home-count-queued" />
            <Counter label="failed ops" value={counts.failed} tone="err" testid="home-count-failed" />
            <Counter label="conflicts" value={counts.openConflicts} tone="err" testid="home-count-conflicts" />
          </div>
        </section>

        {/* conflicts callout — resolve → NAVIGATES to the graph Conflicts section */}
        {counts.openConflicts > 0 && (
          <section data-testid="home-conflicts-callout" className="border border-border-2 rounded-sm bg-bg-1 px-3 py-2 flex items-center gap-3">
            <span className="text-err">⇄</span>
            <span className="text-text-1 text-xs flex-1 min-w-0">
              {counts.openConflicts} unresolved memory conflict{counts.openConflicts === 1 ? '' : 's'}
            </span>
            <button
              type="button"
              data-testid="home-resolve-conflicts"
              onClick={onResolveConflicts}
              className="shrink-0 px-2 py-0.5 rounded-sm border border-border-2 text-text-1 text-xs hover:border-accent hover:text-accent transition-colors"
            >
              resolve →
            </button>
          </section>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-[1fr_300px] gap-3 min-h-0">
          {/* triage column */}
          <section className="border border-border-1 rounded-sm bg-bg-0 flex flex-col min-h-0">
            <p className="px-3 py-2 text-[11px] text-text-3 border-b border-border-1 select-none"># triage</p>
            <div className="overflow-y-auto" data-testid="home-triage">
              {triage.length === 0 ? (
                <p className="px-3 py-3 text-text-3 italic text-xs">— all clear —</p>
              ) : (
                triage.map((r) => (
                  <button
                    key={r.key}
                    type="button"
                    data-testid={`home-triage-${r.kind}-${r.id}`}
                    onClick={() => (r.kind === 'session' ? onJumpSession(r.id) : onJumpOp(r.id))}
                    className="w-full text-left flex items-center gap-2 px-3 py-1.5 border-b border-border-1 last:border-b-0 hover:bg-bg-2 transition-colors min-w-0"
                  >
                    <span className={`w-2 h-2 rounded-full shrink-0 ${r.tone === 'ok' ? 'bg-ok' : r.tone === 'warn' ? 'bg-warn' : 'bg-err'}`} aria-hidden />
                    <span className="flex-1 min-w-0">
                      <span className="text-text-1 text-xs truncate block">{r.title}</span>
                      <span className="text-text-3 text-[10px] truncate block">{r.sub}</span>
                    </span>
                    <span className="text-text-3 text-[10px] shrink-0">{r.kind}</span>
                  </button>
                ))
              )}
            </div>
          </section>

          {/* right column: cost-per-project + today */}
          <div className="flex flex-col gap-3 min-w-0">
            <section className="border border-border-1 rounded-sm bg-bg-0" data-testid="home-cost">
              <p className="px-3 py-2 text-[11px] text-text-3 border-b border-border-1 select-none"># cost / project</p>
              <div className="px-3 py-2 flex flex-col gap-1.5">
                {costBars.entries.length === 0 ? (
                  <p className="text-text-3 italic text-xs">— no priced sessions —</p>
                ) : (
                  costBars.entries.map(([name, v]) => (
                    <div key={name} data-testid={`home-cost-${name}`} className="text-[11px]">
                      <div className="flex items-baseline justify-between gap-2 min-w-0">
                        <span className="text-text-2 truncate">{name}</span>
                        <span className="text-text-1 tabular-nums shrink-0">${v.toFixed(v < 1 ? 4 : 2)}</span>
                      </div>
                      <div className="h-1 bg-bg-2 rounded-sm overflow-hidden mt-0.5">
                        <div className="h-full bg-accent" style={{ width: `${Math.max(4, (v / costBars.max) * 100)}%` }} />
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>

            <section className="border border-border-1 rounded-sm bg-bg-0" data-testid="home-today">
              <p className="px-3 py-2 text-[11px] text-text-3 border-b border-border-1 select-none"># today</p>
              <div className="px-3 py-2 grid grid-cols-2 gap-2 text-xs">
                <Stat k="sessions" v={sessions.length} />
                <Stat k="running" v={counts.running} />
                <Stat k="ops run" v={ops.recent.length} />
                <Stat k="needs you" v={counts.needsYou} />
              </div>
            </section>
          </div>
        </div>
      </div>
    </Frame>
  );
}

function Stat({ k, v }: { k: string; v: number }) {
  return (
    <div className="flex items-baseline justify-between">
      <span className="text-text-3">{k}</span>
      <span className="text-text-1 tabular-nums">{v}</span>
    </div>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div data-testid="home-page" className="absolute inset-0 z-20 bg-bg-0 font-mono overflow-hidden">
      {children}
    </div>
  );
}
