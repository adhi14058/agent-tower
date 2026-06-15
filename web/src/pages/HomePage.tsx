// The ▦ Home dashboard (spec §9.1 / §10.1). There is NO /api/home route — Home is
// composed CLIENT-SIDE from GET /api/sessions, /api/ops, /api/conflicts and
// (best-effort, degrading) per-session /cost. Layout: a counters strip
// (needs-you · working · idle · ops) on top, then an equal-tile 3-col grid
// (needs-you · working · idle · cost-per-project · today · conflicts), rolling up
// across ALL features & projects (sessions + ops). EVERY row jumps — sessions
// (onJumpSession), ops (onJumpOp) and a per-row feature chip (onJumpFeature). The
// conflicts callout's "resolve →" NAVIGATES to the graph Conflicts section (never
// auto-fires a resolve/op — human-gated, invariant 9).
//
// NAVIGATION: this app has no URL router; navigation is App's setView/setActiveId/
// setSelectedOpId threaded in as callbacks.
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  Conflict, CostResponse, Feature, OpRecord, OpsList, SessionSummary,
} from '../types';
import { getConflicts, getCost } from '../lib/insightsApi';
import Loading from '../components/states/Loading';
import ErrorState from '../components/states/Error';

// "Working" = a turn in flight (the only live-busy state under §2a). `new` and `idle`
// are live-but-not-working and fall into the idle catch-all alongside dormant rows.
const isWorking = (s: SessionSummary) => s.status === 'working';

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

// One equal-size dashboard tile: a # header + a scrollable body, fixed height so the
// 3-col grid reads as a uniform grid of tiles (§10.1 "equal-tile 3-col grid").
function Tile({
  label, testid, children,
}: { label: string; testid: string; children: React.ReactNode }) {
  return (
    <section data-testid={testid} className="border border-border-1 rounded-sm bg-bg-0 flex flex-col h-60 min-w-0">
      <p className="px-3 py-2 text-[11px] text-text-3 border-b border-border-1 select-none shrink-0"># {label}</p>
      <div className="flex-1 overflow-y-auto min-h-0">{children}</div>
    </section>
  );
}

const dotCls = (tone: 'ok' | 'warn' | 'err') => (tone === 'ok' ? 'bg-ok' : tone === 'warn' ? 'bg-warn' : 'bg-err');

// A session row: the row body jumps to the session; the trailing chip jumps to the
// session's feature (kept as a separate sibling button — never a nested button — so
// each row carries BOTH a session jump and a feature jump).
function SessionRow({
  s, featureName, tone, onJumpSession, onJumpFeature,
}: {
  s: SessionSummary; featureName: string; tone: 'ok' | 'warn' | 'err';
  onJumpSession: (id: string) => void; onJumpFeature: (fid: string) => void;
}) {
  return (
    <div className="flex items-center gap-1 px-3 py-1.5 border-b border-border-1 last:border-b-0 hover:bg-bg-2 transition-colors min-w-0">
      <button
        type="button"
        data-testid={`home-jump-session-${s.id}`}
        onClick={() => onJumpSession(s.id)}
        className="flex items-center gap-2 flex-1 min-w-0 text-left"
      >
        <span className={`w-2 h-2 rounded-full shrink-0 ${dotCls(tone)}`} aria-hidden />
        <span className="flex-1 min-w-0">
          <span className="text-text-1 text-xs truncate block">{s.name || s.label || s.id}</span>
          <span className="text-text-3 text-[10px] truncate block">{(s.projectName || s.project || '')} · {s.status}</span>
        </span>
      </button>
      <button
        type="button"
        data-testid={`home-jump-feature-${s.id}`}
        onClick={() => onJumpFeature(s.feature)}
        title={`jump to feature: ${featureName}`}
        className="shrink-0 max-w-[88px] truncate px-1.5 py-0.5 rounded-sm border border-border-2 text-text-3 text-[10px] hover:border-accent hover:text-accent transition-colors"
      >
        {featureName}
      </button>
    </div>
  );
}

function OpRow({ o, onJumpOp }: { o: OpRecord; onJumpOp: (id: string) => void }) {
  const tone = o.state === 'failed' ? 'err' : 'warn';
  return (
    <button
      type="button"
      data-testid={`home-jump-op-${o.id}`}
      onClick={() => onJumpOp(o.id)}
      className="w-full text-left flex items-center gap-2 px-3 py-1.5 border-b border-border-1 last:border-b-0 hover:bg-bg-2 transition-colors min-w-0"
    >
      <span className={`w-2 h-2 rounded-full shrink-0 ${dotCls(tone)}`} aria-hidden />
      <span className="flex-1 min-w-0">
        <span className="text-text-1 text-xs truncate block">{o.name}</span>
        <span className="text-text-3 text-[10px] truncate block">{o.error ? `failed · ${o.error}` : 'needs you'}</span>
      </span>
      <span className="text-text-3 text-[10px] shrink-0">op</span>
    </button>
  );
}

function Empty({ label }: { label: string }) {
  return <p className="px-3 py-3 text-text-3 italic text-xs">{label}</p>;
}

interface HomePageProps {
  sessions: SessionSummary[];
  features: Feature[];
  ops: OpsList;
  onJumpSession: (id: string) => void;
  onJumpOp: (id: string) => void;
  onJumpFeature: (fid: string) => void;
  onResolveConflicts: () => void; // navigate-only to the graph Conflicts section
  refreshSignal?: number;
}

export default function HomePage({
  sessions, features, ops, onJumpSession, onJumpOp, onJumpFeature, onResolveConflicts, refreshSignal = 0,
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

  // fid → display name (sessions carry a fid; the strip/rows show the name).
  const featureName = useCallback((fid: string) => features.find((f) => f.id === fid)?.name || fid, [features]);

  // --- session buckets (roll up across ALL features & projects) --------------
  const buckets = useMemo(() => {
    const needsYou: SessionSummary[] = [];
    const working: SessionSummary[] = [];
    const idle: SessionSummary[] = [];
    for (const s of sessions) {
      // No-live-PTY rows (error/inactive) don't surface in the live triage tiles. This is
      // continuity, not a regression: the old code already `continue`d on `exited` (= the
      // new `error`); only `inactive` (= old `stopped`) leaves the idle tile — and folding
      // dormant rows into a LIVE "idle" count was the wart. Dormant/crashed sessions stay
      // reachable via the tree + rail. (§2a — Home counts live state; the dashboard "your
      // turn" = needs-you stays honest.)
      if (s.status === 'inactive' || s.status === 'error') continue;
      if (s.status === 'needs-you') needsYou.push(s);
      else if (isWorking(s)) working.push(s);
      else idle.push(s); // idle + new — a catch-all of live-but-not-working sessions.
    }
    return { needsYou, working, idle };
  }, [sessions]);

  // Ops needing attention (failed / needs-you), deduped — surfaced in the needs-you
  // TILE (the §10 "sessions + ops" triage rollup), NOT the needs-you counter.
  const attentionOps = useMemo(() => {
    const seen = new Set<string>();
    const out: OpRecord[] = [];
    for (const o of [...ops.running, ...ops.queue, ...ops.recent]) {
      if (o.state !== 'failed' && o.state !== 'needs-you') continue;
      if (seen.has(o.id)) continue;
      seen.add(o.id);
      out.push(o);
    }
    return out;
  }, [ops]);

  // --- counters (needs-you · working · idle · ops) ---------------------------
  const counts = useMemo(() => ({
    needsYou: buckets.needsYou.length,            // sessions only (its own dimension)
    working: buckets.working.length,
    idle: buckets.idle.length,
    ops: ops.running.length + ops.queue.length,   // in-flight ops (its own dimension)
    openConflicts: conflicts.filter((c) => !c.resolved).length,
  }), [buckets, ops, conflicts]);

  // --- cost-per-project bars -------------------------------------------------
  const costBars = useMemo(() => {
    const entries = Object.entries(costByProject).sort((a, b) => b[1] - a[1]);
    const max = entries.reduce((m, [, v]) => Math.max(m, v), 0) || 1;
    return { entries, max };
  }, [costByProject]);

  if (loading) return <Frame><Loading label="# composing home" /></Frame>;
  if (error) return <Frame><ErrorState label="# home error" message={error} onRetry={() => { setLoading(true); loadConflicts(); loadCosts(sessions); }} /></Frame>;

  const sessionRows = (list: SessionSummary[], tone: 'ok' | 'warn' | 'err', emptyLabel: string) => (
    list.length === 0 ? <Empty label={emptyLabel} /> : list.map((s) => (
      <SessionRow key={s.id} s={s} tone={tone} featureName={featureName(s.feature)}
        onJumpSession={onJumpSession} onJumpFeature={onJumpFeature} />
    ))
  );

  return (
    <Frame>
      <div className="h-full overflow-y-auto p-3 flex flex-col gap-3 max-w-[1200px]">
        {/* counters strip */}
        <section>
          <p className="text-[11px] text-text-3 mb-1 select-none"># overview</p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <Counter label="needs you" value={counts.needsYou} tone="warn" testid="home-count-needs-you" />
            <Counter label="working" value={counts.working} tone="ok" testid="home-count-working" />
            <Counter label="idle" value={counts.idle} tone="warn" testid="home-count-idle" />
            <Counter label="ops" value={counts.ops} tone="text-1" testid="home-count-ops" />
          </div>
        </section>

        {/* equal-tile 3-col grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3" data-testid="home-grid">
          <Tile label="needs you" testid="home-tile-needs-you">
            {buckets.needsYou.length === 0 && attentionOps.length === 0
              ? <Empty label="— all clear —" />
              : (
                <>
                  {buckets.needsYou.map((s) => (
                    <SessionRow key={s.id} s={s} tone="warn" featureName={featureName(s.feature)}
                      onJumpSession={onJumpSession} onJumpFeature={onJumpFeature} />
                  ))}
                  {attentionOps.map((o) => <OpRow key={o.id} o={o} onJumpOp={onJumpOp} />)}
                </>
              )}
          </Tile>

          <Tile label="working" testid="home-tile-working">
            {sessionRows(buckets.working, 'ok', '— nothing running —')}
          </Tile>

          <Tile label="idle" testid="home-tile-idle">
            {sessionRows(buckets.idle, 'warn', '— no idle sessions —')}
          </Tile>

          <Tile label="cost / project" testid="home-tile-cost">
            <div data-testid="home-cost" className="px-3 py-2 flex flex-col gap-1.5">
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
          </Tile>

          <Tile label="today" testid="home-tile-today">
            <div data-testid="home-today" className="px-3 py-2 grid grid-cols-2 gap-2 text-xs">
              <Stat k="sessions" v={sessions.length} />
              <Stat k="working" v={counts.working} />
              <Stat k="ops run" v={ops.recent.length} />
              <Stat k="needs you" v={counts.needsYou} />
            </div>
          </Tile>

          <Tile label="conflicts" testid="home-tile-conflicts">
            <div className="px-3 py-2 flex flex-col gap-2">
              <div className="flex items-baseline gap-2">
                <div data-testid="home-count-conflicts" className={`text-xl tabular-nums ${counts.openConflicts > 0 ? 'text-err' : 'text-text-1'}`}>{counts.openConflicts}</div>
                <div className="text-text-3 text-[11px]"># unresolved</div>
              </div>
              {counts.openConflicts > 0 && (
                <div data-testid="home-conflicts-callout" className="border border-border-2 rounded-sm bg-bg-1 px-2 py-1.5 flex items-center gap-2">
                  <span className="text-err shrink-0">⇄</span>
                  <span className="text-text-1 text-xs flex-1 min-w-0">
                    {counts.openConflicts} memory conflict{counts.openConflicts === 1 ? '' : 's'}
                  </span>
                  <button
                    type="button"
                    data-testid="home-resolve-conflicts"
                    onClick={onResolveConflicts}
                    className="shrink-0 px-2 py-0.5 rounded-sm border border-border-2 text-text-1 text-xs hover:border-accent hover:text-accent transition-colors"
                  >
                    resolve →
                  </button>
                </div>
              )}
            </div>
          </Tile>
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
