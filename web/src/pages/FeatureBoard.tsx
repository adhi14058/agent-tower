// The Feature board (Plan 3 §7, spec §10.1): a per-feature overview shown as an
// overlay over the terminal column (terminals stay mounted underneath). Board tab =
// project swimlanes (rows = the feature's repos) × status columns (needs-you ·
// working · idle); cards jump to a session. Memory tab = the feature running log
// (each entry tagged by the contributing session). Artifacts tab = the union of the
// feature's sessions' artifacts, rendered with the shared <ArtifactViewer>.
import { useEffect, useMemo, useState } from 'react';
import type { Artifact, Feature, MemoryLogResult, MemoryNote, SessionSummary } from '../types';
import { getMemoryLog } from '../lib/api';
import ArtifactViewer from '../components/ArtifactViewer';

type BoardTab = 'board' | 'memory' | 'artifacts';
type Col = 'needs-you' | 'working' | 'idle';
const COLS: { key: Col; label: string }[] = [
  { key: 'needs-you', label: 'needs you' },
  { key: 'working', label: 'working' },
  { key: 'idle', label: 'idle' },
];
function colOf(s: SessionSummary): Col {
  if (s.status === 'needs-you') return 'needs-you';
  if (s.status === 'working' || s.status === 'active') return 'working';
  return 'idle';
}

function costUsd(cost: unknown): string | null {
  if (cost && typeof cost === 'object' && 'costUsd' in (cost as Record<string, unknown>)) {
    const v = (cost as { costUsd?: number }).costUsd;
    if (typeof v === 'number') return `$${v.toFixed(v < 1 ? 4 : 2)}`;
  }
  return null;
}

// A compact "last active" stamp. Null when there's no timestamp (dormant rows).
function relTime(ms?: number | null): string | null {
  if (!ms) return null;
  const diff = Date.now() - ms;
  if (diff < 45_000) return 'just now';
  const m = Math.floor(diff / 60_000);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function Card({ s, onJump }: { s: SessionSummary; onJump: (id: string) => void }) {
  const c = costUsd(s.cost);
  const rel = relTime(s.lastActive);
  return (
    <button
      type="button"
      data-testid={`board-card-${s.id}`}
      onClick={() => onJump(s.id)}
      className="w-full text-left rounded-sm border border-border-2 bg-bg-1 px-2 py-1.5 hover:border-accent transition-colors flex flex-col gap-1"
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <span className="text-text-1 text-xs truncate flex-1 font-mono">{s.name || s.label}</span>
        {s.pendingMemory && <span className="text-accent text-[10px] shrink-0 animate-pulse" title="pending memory">⟳</span>}
      </div>
      {s.snippet && (
        <div data-testid={`board-card-snippet-${s.id}`} className="text-text-2 text-[10px] font-mono truncate" title={s.snippet}>
          {s.snippet}
        </div>
      )}
      <div className="flex items-center gap-2 text-[10px] text-text-3 font-mono">
        <span>{s.status}</span>
        {c && <span className="text-text-2">{c}</span>}
        {rel && <span data-testid={`board-card-lastactive-${s.id}`} title="last active">{rel}</span>}
        {s.running === false && <span className="italic">○ dormant</span>}
      </div>
    </button>
  );
}

export default function FeatureBoard({
  feature, sessions, projects, onJumpSession, onClose,
}: {
  feature: Feature;
  sessions: SessionSummary[];
  projects: { pseg: string; name: string }[];
  onJumpSession: (id: string) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<BoardTab>('board');
  const nameFor = useMemo(() => {
    const m = new Map(projects.map((p) => [p.pseg, p.name]));
    return (pseg: string) => m.get(pseg) || pseg;
  }, [projects]);

  const repos = useMemo(
    () => Array.from(new Set([...(feature.projects ?? []), ...sessions.map((s) => s.project)])),
    [feature, sessions],
  );

  return (
    <div className="absolute inset-0 z-10 bg-bg-0 flex flex-col" data-testid="feature-board">
      {/* board header + tabs */}
      <div className="flex items-center gap-3 px-3 h-9 border-b border-border-1 shrink-0">
        <span className="font-mono text-text-1 text-xs"># {feature.name}</span>
        <div className="flex items-center gap-1" role="tablist" aria-label="Feature board">
          {(['board', 'memory', 'artifacts'] as BoardTab[]).map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              data-testid={`board-tab-${t}`}
              onClick={() => setTab(t)}
              className={'px-2 py-0.5 rounded-sm border font-mono text-[11px] transition-colors ' + (tab === t ? 'border-accent text-text-1' : 'border-border-2 text-text-2 hover:border-accent')}
            >
              {t}
            </button>
          ))}
        </div>
        <div className="flex-1" />
        <button type="button" onClick={onClose} aria-label="Close board" data-testid="board-close" className="px-1.5 py-0.5 rounded-sm border border-border-2 text-text-2 hover:border-accent hover:text-text-1 transition-colors font-mono text-xs">× close</button>
      </div>

      <div className="flex-1 min-h-0 overflow-auto">
        {tab === 'board' && (
          <div className="p-3" data-testid="board-grid">
            {/* column headers */}
            <div className="grid grid-cols-[140px_repeat(3,1fr)] gap-2 mb-2">
              <div />
              {COLS.map((c) => (
                <div key={c.key} className="font-mono text-[10px] text-text-3 px-1" data-testid={`board-col-${c.key}`}># {c.label}</div>
              ))}
            </div>
            {repos.length === 0 && <div className="font-mono text-text-3 text-xs italic"># no sessions in this feature yet</div>}
            {repos.map((pseg) => {
              const repoSessions = sessions.filter((s) => s.project === pseg);
              return (
                <div key={pseg} className="grid grid-cols-[140px_repeat(3,1fr)] gap-2 mb-2" data-testid={`board-row-${pseg}`}>
                  <div className="font-mono text-text-2 text-[11px] truncate self-start pt-1" title={pseg}># {nameFor(pseg)}</div>
                  {COLS.map((c) => {
                    const cell = repoSessions.filter((s) => colOf(s) === c.key);
                    return (
                      <div key={c.key} className="flex flex-col gap-1.5 min-h-[2rem] rounded-sm border border-border-1 bg-bg-0/40 p-1.5" data-testid={`board-cell-${pseg}-${c.key}`}>
                        {cell.map((s) => <Card key={s.id} s={s} onJump={onJumpSession} />)}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}

        {tab === 'memory' && <BoardMemory fid={feature.id} />}
        {tab === 'artifacts' && <BoardArtifacts sessions={sessions} />}
      </div>
    </div>
  );
}

// Feature running log (cross-session; each entry tagged by its contributing session).
function BoardMemory({ fid }: { fid: string }) {
  const [state, setState] = useState<{ kind: 'loading' } | { kind: 'ready'; notes: MemoryNote[] } | { kind: 'error'; message: string }>({ kind: 'loading' });
  useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });
    getMemoryLog('feature', fid)
      .then((r: MemoryLogResult) => { if (!cancelled) setState({ kind: 'ready', notes: r.notes ?? [] }); })
      .catch((e) => { if (!cancelled) setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) }); });
    return () => { cancelled = true; };
  }, [fid]);

  return (
    <div className="p-3" data-testid="board-memory">
      <div className="font-mono text-text-3 text-[10px] mb-2"># feature running log · newest first</div>
      {state.kind === 'loading' && <div className="font-mono text-text-3 text-xs">loading…</div>}
      {state.kind === 'error' && <div className="font-mono text-err text-xs">load failed: {state.message}</div>}
      {state.kind === 'ready' && state.notes.length === 0 && <div className="font-mono text-text-3 text-xs italic">no notes yet</div>}
      {state.kind === 'ready' && state.notes.length > 0 && (
        <ul className="flex flex-col gap-1.5 max-w-[820px]">
          {state.notes.map((n) => (
            <li key={n.id} data-testid="board-memory-note" className={'rounded-sm border border-border-1 bg-bg-1 px-2 py-1.5 ' + (n.superseded ? 'opacity-40 line-through' : '')}>
              <div className="text-text-1 text-xs font-ui break-words">{n.title}</div>
              {n.summary && <div className="text-text-2 text-[11px] font-ui mt-0.5 break-words">{n.summary}</div>}
              {n.sessionId && <div className="mt-1 font-mono text-[10px] text-text-3">↳ {n.sessionId.slice(0, 8)}</div>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Union of the feature's sessions' artifacts → pill row + shared viewer.
function BoardArtifacts({ sessions }: { sessions: SessionSummary[] }) {
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all(sessions.map(async (s) => {
      try {
        const res = await fetch(`/api/artifacts?session=${encodeURIComponent(s.id)}`);
        if (!res.ok) return [];
        const data = (await res.json()) as { artifacts: Artifact[] };
        return data.artifacts ?? [];
      } catch { return []; }
    })).then((lists) => {
      if (cancelled) return;
      const all = lists.flat();
      setArtifacts(all);
      setSelected((cur) => cur ?? (all[0]?.slug ?? null));
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [sessions]);

  const current = artifacts.find((a) => a.slug === selected) ?? null;

  return (
    <div className="h-full flex flex-col" data-testid="board-artifacts">
      <div className="px-2 py-1.5 border-b border-border-1 shrink-0 overflow-x-auto">
        {loading && <span className="font-mono text-text-3 text-[11px]">loading…</span>}
        {!loading && artifacts.length === 0 && <span className="font-mono text-text-3 text-[11px] italic"># no artifacts in this feature</span>}
        {!loading && artifacts.length > 0 && (
          <div className="flex items-center gap-1.5 whitespace-nowrap">
            {artifacts.map((a) => (
              <button
                key={`${a.session}:${a.slug}`}
                type="button"
                data-testid={`board-artifact-pill-${a.slug}`}
                onClick={() => setSelected(a.slug)}
                className={'px-2.5 py-1 rounded-pill border font-mono text-[11px] transition-colors shrink-0 ' + (a.slug === selected ? 'border-accent text-text-1 bg-accent-bg' : 'border-border-2 text-text-2 hover:border-accent')}
              >
                {a.title || a.slug}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="flex-1 min-h-0">
        {current ? <ArtifactViewer artifact={current} /> : <div className="h-full grid place-items-center font-mono text-text-3 text-[11px]"># select an artifact</div>}
      </div>
    </div>
  );
}
