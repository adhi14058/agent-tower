// The Feature board (Plan 3 §7, spec §4c/§10.1): a per-feature overview shown as an
// overlay over the terminal column (terminals stay mounted underneath). Board tab =
// project swimlanes (rows = the feature's repos) × status columns (needs-you ·
// working · idle); cards jump to a session. Memory tab = the feature running log
// (each entry tagged by the contributing session). Artifacts tab = the AUTHORITATIVE
// feature-scoped aggregation (spec §4c): every artifact whose `features[]` includes
// this fid — more correct than the old per-session union (it catches borrowed /
// feature-tagged artifacts) — rendered with the shared thumbnail <ArtifactCard> (§4d),
// degrading to a type-badge card.
//
// The two feature-scoped tiles (FeatureArtifacts · FeatureMemory) are EXPORTED so the
// global right panel (TabbedPanel) renders the exact same content when the board is open
// (panelScope.kind === 'feature') — one source of truth for the feature-scoped view.
import { useEffect, useMemo, useState } from 'react';
import type { Artifact, Feature, MemoryLogResult, MemoryNote, SessionSummary } from '../types';
import { getMemoryLog, getFeatureNotes } from '../lib/api';
import type { FeatureNote } from '../lib/api';
import { openArtifactDrawer } from '../lib/artifactDrawer';
import { useTowerSocket } from '../hooks/useTowerSocket';
import ArtifactCard from '../components/ArtifactCard';

type BoardTab = 'board' | 'memory' | 'notes' | 'artifacts';
// §8 board pills. memory = agent-authored (remember() feature log); notes = user-authored
// (each session's notes.md, aggregated). Two distinct surfaces.
const BOARD_TABS: { key: BoardTab; who?: 'agent' | 'you' }[] = [
  { key: 'board' }, { key: 'memory', who: 'agent' }, { key: 'notes', who: 'you' }, { key: 'artifacts' },
];
type Col = 'needs-you' | 'working' | 'idle';
const COLS: { key: Col; label: string }[] = [
  { key: 'needs-you', label: 'needs you' },
  { key: 'working', label: 'working' },
  { key: 'idle', label: 'idle' },
];
function colOf(s: SessionSummary): Col {
  if (s.status === 'needs-you') return 'needs-you';
  if (s.status === 'working') return 'working';
  return 'idle'; // new/idle/inactive/error all land here (only 3 board columns)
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
        {rel && <span data-testid={`board-card-lastactive-${s.id}`} title="last active">{rel}</span>}
        {s.running === false && <span className="italic">○ dormant</span>}
      </div>
    </button>
  );
}

export default function FeatureBoard({
  feature, sessions, projects, onJumpSession, onClose, onNewSession, onAddProject,
}: {
  feature: Feature;
  sessions: SessionSummary[];
  projects: { pseg: string; name: string }[];
  onJumpSession: (id: string) => void;
  onClose: () => void;
  // Spawn a session in this feature (App opens its project picker). Surfaced as a header
  // button + the empty-state CTA so an empty board isn't a dead end.
  onNewSession?: () => void;
  // Configure this feature's linked projects (App opens the ProjectsModal multi-select).
  onAddProject?: () => void;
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
          {BOARD_TABS.map(({ key: t, who }) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              data-testid={`board-tab-${t}`}
              onClick={() => setTab(t)}
              title={who === 'agent' ? 'Agent-written feature memory' : who === 'you' ? 'Your notes across this feature' : undefined}
              className={'relative px-2 py-0.5 rounded-sm border font-mono text-[11px] transition-colors ' + (tab === t ? 'border-accent text-text-1' : 'border-border-2 text-text-2 hover:border-accent')}
            >
              {t}
              {who && <span className={'ml-1 text-[8px] px-1 rounded-pill ' + (who === 'agent' ? 'bg-ok/20 text-ok' : 'bg-accent/20 text-accent')}>{who}</span>}
            </button>
          ))}
        </div>
        <div className="flex-1" />
        {onAddProject && (
          <button type="button" onClick={onAddProject} aria-label="Add project" data-testid="board-add-project" className="px-2 py-0.5 rounded-sm border border-border-2 text-text-1 hover:border-accent hover:text-accent transition-colors font-mono text-xs">+ project</button>
        )}
        {onNewSession && (
          <button type="button" onClick={onNewSession} aria-label="New session" data-testid="board-new-session" className="px-2 py-0.5 rounded-sm border border-border-2 text-text-1 hover:border-accent hover:text-accent transition-colors font-mono text-xs">+ session</button>
        )}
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
            {repos.length === 0 && (
              <div className="flex flex-col items-start gap-2 py-6" data-testid="board-empty">
                <div className="font-mono text-text-3 text-xs italic"># no sessions in this feature yet — link a project, then start a session</div>
                <div className="flex items-center gap-2">
                  {onAddProject && (
                    <button type="button" onClick={onAddProject} data-testid="board-empty-add-project" className="px-3 py-1 rounded-sm border border-border-2 text-text-1 hover:border-accent hover:text-accent transition-colors font-mono text-xs">+ project</button>
                  )}
                  {onNewSession && (
                    <button type="button" onClick={onNewSession} data-testid="board-empty-new-session" className="px-3 py-1 rounded-sm border border-border-2 text-text-1 hover:border-accent hover:text-accent transition-colors font-mono text-xs">+ session</button>
                  )}
                </div>
              </div>
            )}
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

        {tab === 'memory' && <FeatureMemory fid={feature.id} />}
        {tab === 'notes' && <FeatureNotes fid={feature.id} onJump={onJumpSession} />}
        {tab === 'artifacts' && <FeatureArtifacts fid={feature.id} />}
      </div>
    </div>
  );
}

// §8 notes pill — USER notes: every member session's notes.md, aggregated, newest-edited first,
// read-only (the per-session Notes tab stays the source of truth). "edit ↗" jumps to the session.
export function FeatureNotes({ fid, onJump }: { fid: string; onJump: (id: string) => void }) {
  const [state, setState] = useState<{ kind: 'loading' } | { kind: 'ready'; notes: FeatureNote[] } | { kind: 'error'; message: string }>({ kind: 'loading' });
  useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });
    getFeatureNotes(fid)
      .then((r) => { if (!cancelled) setState({ kind: 'ready', notes: r.notes ?? [] }); })
      .catch((e) => { if (!cancelled) setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) }); });
    return () => { cancelled = true; };
  }, [fid]);

  return (
    <div className="p-3" data-testid="board-notes">
      <div className="font-mono text-text-3 text-[10px] mb-2"># your notes across this feature’s sessions · most-recently-edited first</div>
      {state.kind === 'loading' && <div className="font-mono text-text-3 text-xs">loading…</div>}
      {state.kind === 'error' && <div className="font-mono text-err text-xs">load failed: {state.message}</div>}
      {state.kind === 'ready' && state.notes.length === 0 && <div className="font-mono text-text-3 text-xs italic">no notes yet — write some in a session’s Notes tab</div>}
      {state.kind === 'ready' && state.notes.length > 0 && (
        <ul className="flex flex-col gap-2 max-w-[820px]">
          {state.notes.map((n) => (
            <li key={n.sessionId} data-testid="board-note" className="rounded-sm border border-border-1 bg-bg-1 px-3 py-2">
              <div className="flex items-center gap-2 mb-1.5">
                <span className="text-accent text-[11px] font-mono truncate">{n.name}</span>
                <span className="text-text-3 text-[10px] font-mono">· {n.project}</span>
                <button type="button" data-testid={`board-note-edit-${n.sessionId}`} onClick={() => onJump(n.sessionId)} className="ml-auto text-text-3 text-[10px] font-mono border border-border-2 rounded-sm px-1.5 hover:text-accent hover:border-accent transition-colors">edit ↗</button>
              </div>
              <pre className="text-text-1 text-[12px] font-ui whitespace-pre-wrap break-words m-0">{n.content}</pre>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Feature running log — "all notes across sessions for this feature" (spec §4c/§4d).
// Backed by /api/memory/feature/log?key=<fid> (feature-scope notes at memory/feature/<fid>/);
// newest-first, each entry tagged by its contributing session (the running-log author tag).
// EXPORTED so TabbedPanel renders the identical tile when the board is open.
export function FeatureMemory({ fid }: { fid: string }) {
  const { onMessage } = useTowerSocket();
  const [state, setState] = useState<{ kind: 'loading' } | { kind: 'ready'; notes: MemoryNote[] } | { kind: 'error'; message: string }>({ kind: 'loading' });
  // `bump` re-runs the fetch when a peer writes a feature-scope note while the tile is open
  // (matches the per-session MemoryTab's live refresh). The frame carries scope but not the
  // fid, so any feature-scope note refetches — a cheap GET, over-refetch is harmless.
  const [bump, setBump] = useState(0);
  useEffect(() =>
    onMessage('memory', (msg) => { if (msg.scope === 'feature') setBump((b) => b + 1); }),
  [onMessage]);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });
    getMemoryLog('feature', fid)
      .then((r: MemoryLogResult) => { if (!cancelled) setState({ kind: 'ready', notes: r.notes ?? [] }); })
      .catch((e) => { if (!cancelled) setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) }); });
    return () => { cancelled = true; };
  }, [fid, bump]);

  return (
    <div className="p-3" data-testid="board-memory">
      <div className="font-mono text-text-3 text-[10px] mb-2"># all notes across sessions · newest first</div>
      {state.kind === 'loading' && <div className="font-mono text-text-3 text-xs">loading…</div>}
      {state.kind === 'error' && <div className="font-mono text-err text-xs">load failed: {state.message}</div>}
      {state.kind === 'ready' && state.notes.length === 0 && <div className="font-mono text-text-3 text-xs italic">no notes yet</div>}
      {state.kind === 'ready' && state.notes.length > 0 && (
        <ul className="flex flex-col gap-1.5 max-w-[820px]">
          {state.notes.map((n) => {
            // The running-log author tag: prefer the contributing session id; fall back to
            // createdBy (e.g. an op-authored note has no sessionId). Both are short-hashed.
            const author = n.sessionId || n.createdBy;
            return (
              <li key={n.id} data-testid="board-memory-note" className={'rounded-sm border border-border-1 bg-bg-1 px-2 py-1.5 ' + (n.superseded ? 'opacity-40 line-through' : '')}>
                <div className="text-text-1 text-xs font-ui break-words">{n.title}</div>
                {n.summary && <div className="text-text-2 text-[11px] font-ui mt-0.5 break-words">{n.summary}</div>}
                {author && <div className="mt-1 font-mono text-[10px] text-text-3" title={author}>↳ {author.slice(0, 8)}</div>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// The AUTHORITATIVE feature-scoped artifact aggregation (spec §4c): every artifact whose
// `features[]` includes this fid, drawn from the gallery feed (GET /api/artifacts) — NOT the
// old per-session union. The `features[]` filter is more correct (catches borrowed /
// feature-tagged artifacts a session-ref union would miss). Rendered as the shared thumbnail
// <ArtifactCard> grid (§4d), degrading to a type-badge card. Cards open the single shared
// drawer (one <ArtifactViewer> reused everywhere). EXPORTED so TabbedPanel renders the
// identical tile when the board is open.
export function FeatureArtifacts({ fid }: { fid: string }) {
  const { onMessage } = useTowerSocket();
  const [state, setState] = useState<{ kind: 'loading' } | { kind: 'ready'; artifacts: Artifact[] } | { kind: 'error'; message: string }>({ kind: 'loading' });
  // `bump` re-runs the fetch when a session registers an artifact for THIS feature while
  // the tile is open (the artifact frame carries the fid) — live parity with the board.
  const [bump, setBump] = useState(0);
  useEffect(() =>
    onMessage('artifact', (msg) => { if (msg.feature === fid) setBump((b) => b + 1); }),
  [onMessage, fid]);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });
    fetch('/api/artifacts')
      .then((res) => { if (!res.ok) throw new Error(`${res.status}`); return res.json() as Promise<{ artifacts: Artifact[] }>; })
      .then((d) => { if (!cancelled) setState({ kind: 'ready', artifacts: (d.artifacts ?? []).filter((a) => (a.features ?? []).includes(fid)) }); })
      .catch((e) => { if (!cancelled) setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) }); });
    return () => { cancelled = true; };
  }, [fid, bump]);

  return (
    <div className="h-full flex flex-col p-3 overflow-auto" data-testid="board-artifacts">
      {state.kind === 'loading' && <span className="font-mono text-text-3 text-[11px]">loading…</span>}
      {state.kind === 'error' && <span className="font-mono text-err text-[11px]">load failed: {state.message}</span>}
      {state.kind === 'ready' && state.artifacts.length === 0 && <span className="font-mono text-text-3 text-[11px] italic"># no artifacts in this feature</span>}
      {state.kind === 'ready' && state.artifacts.length > 0 && (
        <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))' }} data-testid="board-artifacts-grid">
          {state.artifacts.map((a) => (
            <ArtifactCard key={`${a.session}/${a.slug}`} artifact={a} onOpen={openArtifactDrawer} />
          ))}
        </div>
      )}
    </div>
  );
}
