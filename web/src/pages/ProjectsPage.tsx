// Projects overview — master-detail (Plan 3 §8, spec §10.1). Left: the repo list
// (GET /api/projects). Right: a detail pane with Overview · Memory · Artifacts tabs.
// Overview = features touching the repo + recent sessions + cost. Memory = the
// project-scoped running log (each note tagged by its contributing session).
// Artifacts = the union of the repo's sessions' artifacts via the shared viewer.
//
// §20 entry points: "+ session" offers (a) REASSIGN a Fleet session → moveSession(id,
// fid) and (b) ADOPT a raw transcript (listTranscripts(pseg) → adoptTranscript). Both
// endpoints are Plan-1-owned; this is the UI over them.
import { useEffect, useMemo, useState } from 'react';
import type { Artifact, Feature, MemoryNote, ProjectSummary, SessionSummary } from '../types';
import { useDialog } from '../hooks/useDialog';
import { adoptTranscript, getMemoryLog, listTranscripts, moveSession } from '../lib/api';
import ArtifactViewer from '../components/ArtifactViewer';

const STATUS_RANK: Record<string, number> = { 'needs-you': 4, working: 3, active: 2, idle: 1, stopped: 0, exited: -1 };
const STATUS_COLOR: Record<string, string> = {
  'needs-you': 'var(--warn)', working: 'var(--warn)', active: 'var(--ok)', idle: 'var(--text-3)', stopped: '#5a6a8c', exited: 'var(--err)',
};
function rollup(ss: SessionSummary[]): string {
  let best = 'idle', rank = -2;
  for (const s of ss) { const r = STATUS_RANK[s.status] ?? -2; if (r > rank) { rank = r; best = s.status; } }
  return ss.length ? best : 'idle';
}
// Client-side pseg fallback (matches lib/vault/paths.js#projectSegment for the common,
// non-colliding case). The session-derived map is preferred when available.
function psegFromPath(p: string): string {
  const base = p.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || p;
  return base.replace(/[/\\]/g, '-').replace(/\.{2,}/g, '.').trim() || 'unknown';
}
function costUsd(cost: unknown): number | null {
  if (cost && typeof cost === 'object' && 'costUsd' in (cost as Record<string, unknown>)) {
    const v = (cost as { costUsd?: number }).costUsd;
    if (typeof v === 'number') return v;
  }
  return null;
}

type DetailTab = 'overview' | 'memory' | 'artifacts';

interface Props {
  projects: ProjectSummary[];
  sessions: SessionSummary[];
  features: Feature[];
  selectedPseg: string | null;
  onJumpSession: (id: string) => void;
  onOpenFeature: (fid: string) => void;
  onChanged: () => void;
}

export default function ProjectsPage({ projects, sessions, features, selectedPseg, onJumpSession, onOpenFeature, onChanged }: Props) {
  const dialog = useDialog();

  // path → pseg (session-derived, then fallback). Keeps a stable pseg for each project.
  const psegOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of sessions) if (s.projectPath) m.set(s.projectPath, s.project);
    return (p: ProjectSummary) => m.get(p.path) ?? psegFromPath(p.path);
  }, [sessions]);

  const [sel, setSel] = useState<string | null>(null); // selected path
  const [tab, setTab] = useState<DetailTab>('overview');
  const [addOpen, setAddOpen] = useState(false);

  // Pre-select from the AppView pseg (or the first project).
  useEffect(() => {
    if (selectedPseg) {
      const hit = projects.find((p) => psegOf(p) === selectedPseg);
      if (hit) { setSel(hit.path); return; }
    }
    setSel((cur) => cur ?? (projects[0]?.path ?? null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPseg, projects]);

  const selProject = projects.find((p) => p.path === sel) ?? null;
  const selPseg = selProject ? psegOf(selProject) : null;
  const projSessions = useMemo(() => (selProject ? sessions.filter((s) => s.projectPath === selProject.path || (selPseg && s.project === selPseg)) : []), [sessions, selProject, selPseg]);
  const projFeatures = useMemo(() => (selPseg ? features.filter((f) => (f.projects ?? []).includes(selPseg)) : []), [features, selPseg]);

  async function doReassign() {
    setAddOpen(false);
    if (sessions.length === 0) { await dialog.alert('No Fleet sessions to reassign yet.', { title: 'Reassign' }); return; }
    const sid = await dialog.pick({ title: 'Reassign which session?', options: sessions.map((s) => ({ value: s.id, label: s.name || s.label })) });
    if (!sid) return;
    const fid = await dialog.pick({ title: 'To which feature?', options: features.map((f) => ({ value: f.id, label: f.name })) });
    if (!fid) return;
    try { await moveSession(sid, fid); onChanged(); } catch (e) { await dialog.alert(`Reassign failed: ${e instanceof Error ? e.message : String(e)}`, { title: 'Error' }); }
  }

  async function doAdopt() {
    setAddOpen(false);
    if (!selProject || !selPseg) return;
    let candidates;
    try { candidates = await listTranscripts(selPseg); }
    catch (e) { await dialog.alert(`Could not list transcripts: ${e instanceof Error ? e.message : String(e)}`, { title: 'Adopt' }); return; }
    if (!candidates.length) { await dialog.alert('No raw transcripts found for this repo.', { title: 'Adopt' }); return; }
    const tid = await dialog.pick({
      title: 'Adopt which transcript?',
      options: candidates.map((t) => ({ value: t.transcriptId, label: (t.alreadyFleet ? '✓ ' : '') + (t.firstPrompt || t.transcriptId) })),
    });
    if (!tid) return;
    const featureName = await dialog.pick({ title: 'Into which feature?', options: features.map((f) => ({ value: f.name, label: f.name })), allowCreate: true });
    if (!featureName) return;
    try { await adoptTranscript({ feature: featureName, project: selPseg, transcriptId: tid, cwd: selProject.path }); onChanged(); }
    catch (e) { await dialog.alert(`Adopt failed: ${e instanceof Error ? e.message : String(e)}`, { title: 'Error' }); }
  }

  return (
    <div className="h-full w-full flex bg-bg-0 font-mono" data-testid="projects-page">
      {/* master: repo list */}
      <div className="w-64 shrink-0 border-r border-border-1 overflow-y-auto" data-testid="projects-list">
        <div className="px-3 py-2 text-text-3 text-[11px] border-b border-border-1"># projects</div>
        {projects.length === 0 && <div className="px-3 py-2 text-text-3 text-xs italic">no projects yet</div>}
        {projects.map((p) => {
          const ss = sessions.filter((s) => s.projectPath === p.path);
          const status = rollup(ss);
          const isSel = p.path === sel;
          return (
            <button
              key={p.path}
              type="button"
              data-testid={`project-row-${psegOf(p)}`}
              onClick={() => { setSel(p.path); setTab('overview'); }}
              className={'w-full text-left px-3 py-2 border-b border-border-1 flex items-center gap-2 transition-colors ' + (isSel ? 'bg-bg-2 text-text-1' : 'text-text-2 hover:bg-bg-1')}
            >
              <span className="inline-block w-2 h-2 rounded-full shrink-0" style={{ background: STATUS_COLOR[status] }} />
              <span className="flex-1 min-w-0">
                <span className="text-xs truncate block" title={p.path}>{p.name}</span>
                <span className="text-text-3 text-[10px] truncate block">{ss.length} session{ss.length === 1 ? '' : 's'}</span>
              </span>
            </button>
          );
        })}
      </div>

      {/* detail */}
      <div className="flex-1 min-w-0 flex flex-col">
        {!selProject ? (
          <div className="flex-1 grid place-items-center text-text-3 text-xs"># select a project</div>
        ) : (
          <>
            <div className="flex items-center gap-3 px-3 h-10 border-b border-border-1 shrink-0">
              <span className="text-text-1 text-sm truncate" title={selProject.path}>{selProject.name}</span>
              <div className="flex items-center gap-1" role="tablist" aria-label="Project detail">
                {(['overview', 'memory', 'artifacts'] as DetailTab[]).map((t) => (
                  <button key={t} role="tab" aria-selected={tab === t} data-testid={`projdetail-tab-${t}`} onClick={() => setTab(t)} className={'px-2 py-0.5 rounded-sm border text-[11px] transition-colors ' + (tab === t ? 'border-accent text-text-1' : 'border-border-2 text-text-2 hover:border-accent')}>{t}</button>
                ))}
              </div>
              <div className="flex-1" />
              <div className="relative">
                <button type="button" data-testid="projdetail-add" onClick={() => setAddOpen((v) => !v)} className="px-2 py-0.5 rounded-sm border border-border-2 text-text-2 text-xs hover:border-accent hover:text-text-1 transition-colors">+ session</button>
                {addOpen && (
                  <div role="menu" className="absolute right-0 top-7 z-30 w-44 rounded-sm border border-border-2 bg-bg-1 py-1 shadow-xl">
                    <button type="button" role="menuitem" data-testid="projdetail-reassign" onClick={doReassign} className="w-full text-left px-3 py-1 text-text-1 hover:bg-bg-2 text-xs">Reassign a session…</button>
                    <button type="button" role="menuitem" data-testid="projdetail-adopt" onClick={doAdopt} className="w-full text-left px-3 py-1 text-text-1 hover:bg-bg-2 text-xs">Adopt a transcript…</button>
                  </div>
                )}
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-auto">
              {tab === 'overview' && (
                <div className="p-3 flex flex-col gap-3 max-w-[840px]" data-testid="projdetail-overview">
                  <Section title="# features">
                    {projFeatures.length === 0 ? <Empty /> : projFeatures.map((f) => (
                      <button key={f.id} type="button" data-testid={`projdetail-feature-${f.id}`} onClick={() => onOpenFeature(f.id)} className="w-full text-left px-2 py-1.5 rounded-sm border border-border-1 bg-bg-1 hover:border-accent transition-colors flex items-center gap-2">
                        <span className="inline-block w-2 h-2 rounded-full" style={{ background: STATUS_COLOR[f.status] || 'var(--text-3)' }} />
                        <span className="text-text-1 text-xs flex-1 truncate">{f.name}</span>
                        <span className="text-text-3 text-[10px]">{f.sessionIds.length} session{f.sessionIds.length === 1 ? '' : 's'}</span>
                      </button>
                    ))}
                  </Section>
                  <Section title="# recent sessions">
                    {projSessions.length === 0 ? <Empty /> : projSessions.map((s) => {
                      const c = costUsd(s.cost);
                      return (
                        <button key={s.id} type="button" data-testid={`projdetail-session-${s.id}`} onClick={() => onJumpSession(s.id)} className="w-full text-left px-2 py-1.5 rounded-sm border border-border-1 bg-bg-1 hover:border-accent transition-colors flex items-center gap-2">
                          <span className="inline-block w-2 h-2 rounded-full" style={{ background: STATUS_COLOR[s.status] || 'var(--text-3)' }} />
                          <span className="text-text-1 text-xs flex-1 truncate">{s.name || s.label}</span>
                          {c != null && <span className="text-text-2 text-[10px]">${c.toFixed(c < 1 ? 4 : 2)}</span>}
                          {s.running === false && <span className="text-text-3 text-[10px] italic">○ dormant</span>}
                        </button>
                      );
                    })}
                  </Section>
                  <Section title="# cost">
                    <div className="text-text-2 text-xs">
                      ${projSessions.reduce((sum, s) => sum + (costUsd(s.cost) ?? 0), 0).toFixed(2)} across {projSessions.length} session{projSessions.length === 1 ? '' : 's'}
                    </div>
                  </Section>
                </div>
              )}

              {tab === 'memory' && selPseg && <ProjectMemory pseg={selPseg} />}
              {tab === 'artifacts' && <ProjectArtifacts sessions={projSessions} />}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <div className="text-text-3 text-[11px]">{title}</div>
      {children}
    </section>
  );
}
function Empty() { return <div className="text-text-3 text-xs italic">— none —</div>; }

function ProjectMemory({ pseg }: { pseg: string }) {
  const [state, setState] = useState<{ kind: 'loading' } | { kind: 'ready'; notes: MemoryNote[] } | { kind: 'error'; message: string }>({ kind: 'loading' });
  useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });
    getMemoryLog('project', pseg)
      .then((r) => { if (!cancelled) setState({ kind: 'ready', notes: r.notes ?? [] }); })
      .catch((e) => { if (!cancelled) setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) }); });
    return () => { cancelled = true; };
  }, [pseg]);
  return (
    <div className="p-3 max-w-[840px]" data-testid="projdetail-memory">
      <div className="text-text-3 text-[10px] mb-2"># project memory · across features · newest first</div>
      {state.kind === 'loading' && <div className="text-text-3 text-xs">loading…</div>}
      {state.kind === 'error' && <div className="text-err text-xs">load failed: {state.message}</div>}
      {state.kind === 'ready' && state.notes.length === 0 && <div className="text-text-3 text-xs italic">no notes yet</div>}
      {state.kind === 'ready' && state.notes.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {state.notes.map((n) => (
            <li key={n.id} data-testid="projdetail-memory-note" className={'rounded-sm border border-border-1 bg-bg-1 px-2 py-1.5 ' + (n.superseded ? 'opacity-40 line-through' : '')}>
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

function ProjectArtifacts({ sessions }: { sessions: SessionSummary[] }) {
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all(sessions.map(async (s) => {
      try { const res = await fetch(`/api/artifacts?session=${encodeURIComponent(s.id)}`); if (!res.ok) return []; const d = (await res.json()) as { artifacts: Artifact[] }; return d.artifacts ?? []; }
      catch { return []; }
    })).then((lists) => { if (cancelled) return; const all = lists.flat(); setArtifacts(all); setSelected((c) => c ?? (all[0]?.slug ?? null)); setLoading(false); });
    return () => { cancelled = true; };
  }, [sessions]);
  const current = artifacts.find((a) => a.slug === selected) ?? null;
  return (
    <div className="h-full flex flex-col" data-testid="projdetail-artifacts">
      <div className="px-2 py-1.5 border-b border-border-1 shrink-0 overflow-x-auto">
        {loading && <span className="text-text-3 text-[11px]">loading…</span>}
        {!loading && artifacts.length === 0 && <span className="text-text-3 text-[11px] italic"># no artifacts in this repo</span>}
        {!loading && artifacts.length > 0 && (
          <div className="flex items-center gap-1.5 whitespace-nowrap">
            {artifacts.map((a) => (
              <button key={`${a.session}:${a.slug}`} type="button" data-testid={`projdetail-artifact-pill-${a.slug}`} onClick={() => setSelected(a.slug)} className={'px-2.5 py-1 rounded-pill border text-[11px] transition-colors shrink-0 ' + (a.slug === selected ? 'border-accent text-text-1 bg-accent-bg' : 'border-border-2 text-text-2 hover:border-accent')}>
                {a.title || a.slug}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="flex-1 min-h-0">
        {current ? <ArtifactViewer artifact={current} /> : <div className="h-full grid place-items-center text-text-3 text-[11px]"># select an artifact</div>}
      </div>
    </div>
  );
}
