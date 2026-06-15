// Projects overview — master-detail (Plan 3 §8, spec §10.1). Left: the repo list
// (GET /api/projects). Right: a detail pane with Overview · Memory · Artifacts tabs.
// Overview = features touching the repo + recent sessions. Memory = the
// project-scoped running log (each note tagged by its contributing session).
// Artifacts = the union of the repo's sessions' artifacts via the shared viewer.
//
// §20 entry points: "+ session" spawns a real PTY into a chosen feature (default
// Unfiled). Project context menu offers "New session here" + "Adopt transcript...".
import { useEffect, useMemo, useState } from 'react';
import type { Artifact, Feature, MemoryNote, ProjectSummary, SessionStatus, SessionSummary } from '../types';
import { useDialog } from '../hooks/useDialog';
import { adoptTranscript, createFeature, getMemoryLog, listTranscripts, spawnSession } from '../lib/api';
import { openArtifactDrawer } from '../lib/artifactDrawer';
import { useContextMenu } from '../components/ContextMenu';
import ArtifactCard from '../components/ArtifactCard';
import { STATUS_VAR, worstStatus } from '../lib/status';

// Status presentation comes from the single source (web/src/lib/status.ts) under the
// six-state model (§2a) — no local color/rank map to drift from the enum.
const rollup = (ss: SessionSummary[]): SessionStatus => worstStatus(ss);
// Client-side pseg fallback (matches lib/vault/paths.js#projectSegment for the common,
// non-colliding case). The session-derived map is preferred when available.
function psegFromPath(p: string): string {
  const base = p.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || p;
  return base.replace(/[/\\]/g, '-').replace(/\.{2,}/g, '.').trim() || 'unknown';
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
  const openMenu = useContextMenu();

  // path → pseg (session-derived, then fallback). Keeps a stable pseg for each project.
  const psegOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of sessions) if (s.projectPath) m.set(s.projectPath, s.project);
    return (p: ProjectSummary) => m.get(p.path) ?? psegFromPath(p.path);
  }, [sessions]);

  const [sel, setSel] = useState<string | null>(null); // selected path
  const [tab, setTab] = useState<DetailTab>('overview');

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

  // A feature's dot is rolled up CLIENT-SIDE from its sessions (same as the Rail), NOT from
  // the server's Feature.status — that rollup still predates the six-state enum (P5 owns
  // webindex.js), so it would collapse `new`/`error`/`inactive` to grey. fid → worst status.
  const statusByFid = useMemo(() => {
    const byFid = new Map<string, SessionSummary[]>();
    for (const s of sessions) {
      if (!byFid.has(s.feature)) byFid.set(s.feature, []);
      byFid.get(s.feature)!.push(s);
    }
    const out = new Map<string, SessionStatus>();
    for (const f of features) out.set(f.id, worstStatus(byFid.get(f.id) ?? []));
    return out;
  }, [sessions, features]);

  // Pick a feature and resolve it to a FID (spawn keys by id, never name). The picker returns
  // an existing feature's fid; a typed new name (allowCreate) creates the feature first. Returns
  // null on cancel, or 'untracked' as the adhoc fallback when nothing is chosen.
  async function pickFeatureFid(title: string): Promise<string | null> {
    const picked = await dialog.pick({
      title,
      options: features.map((f) => ({ value: f.id, label: f.name })),
      allowCreate: true,
    });
    if (picked === null) return null;
    if (!picked) return 'untracked';
    if (features.some((f) => f.id === picked)) return picked;       // existing fid
    const r = await createFeature(picked);                          // typed a new name → create it
    return r.fid ?? 'untracked';
  }

  // Spawn a new session in the selected project, picking a feature first.
  async function spawnHere() {
    if (!selProject || !selPseg) return;
    const fid = await pickFeatureFid(`New session in ${selProject.name} — which feature?`);
    if (fid === null) return;
    try {
      const s = await spawnSession({ path: selProject.path, name: selProject.name, feature: fid });
      onChanged();
      onJumpSession(s.id);
    } catch (e) { await dialog.alert(`Spawn failed: ${e instanceof Error ? e.message : String(e)}`, { title: 'Error' }); }
  }

  // §9a — register an existing LOCAL repo path as a first-class Project (no clone/remote).
  // A small modal prompts for the path; POST /api/projects validates + trackProject()s it.
  // On success the project appears in the list (onChanged → App refresh) and is attachable
  // to any feature.
  async function addRepo() {
    const repoPath = await dialog.prompt('Local repo path to add as a Project:', {
      title: 'Add repo', placeholder: '/absolute/path/to/repo',
    });
    if (!repoPath) return;
    try {
      const res = await fetch('/api/projects', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: repoPath }),
      });
      if (!res.ok) {
        const msg = await res.json().catch(() => ({}));
        await dialog.alert(`Could not add repo: ${msg.error || res.statusText}`, { title: 'Add repo' });
        return;
      }
      const added = (await res.json().catch(() => null)) as ProjectSummary | null;
      onChanged();
      if (added?.path) setSel(added.path); // select the freshly-added project once it lands
    } catch (e) {
      await dialog.alert(`Could not add repo: ${e instanceof Error ? e.message : String(e)}`, { title: 'Add repo' });
    }
  }

  // Build a project context menu for any project row p.
  function projectMenu(p: ProjectSummary) {
    const pseg = psegOf(p);
    return [
      {
        label: 'New session here',
        onClick: async () => {
          const fid = await pickFeatureFid(`New session in ${p.name} — which feature?`);
          if (fid === null) return;
          try {
            const s = await spawnSession({ path: p.path, name: p.name, feature: fid });
            onChanged();
            onJumpSession(s.id);
          } catch (e) { await dialog.alert(`Spawn failed: ${e instanceof Error ? e.message : String(e)}`, { title: 'Error' }); }
        },
      },
      {
        label: 'Adopt transcript...',
        onClick: async () => {
          let candidates;
          try { candidates = await listTranscripts(pseg); }
          catch (e) { await dialog.alert(`Could not list transcripts: ${e instanceof Error ? e.message : String(e)}`, { title: 'Adopt' }); return; }
          if (!candidates.length) { await dialog.alert('No raw transcripts found for this repo.', { title: 'Adopt' }); return; }
          const tid = await dialog.pick({
            title: 'Adopt which transcript?',
            options: candidates.map((t) => ({ value: t.transcriptId, label: (t.alreadyTower ? '[done] ' : '') + (t.firstPrompt || t.transcriptId) })),
          });
          if (!tid) return;
          const fid = await pickFeatureFid('Into which feature?');
          if (fid === null) return;
          try { await adoptTranscript({ feature: fid, project: pseg, transcriptId: tid, cwd: p.path }); onChanged(); }
          catch (e) { await dialog.alert(`Adopt failed: ${e instanceof Error ? e.message : String(e)}`, { title: 'Error' }); }
        },
      },
    ];
  }

  return (
    <div className="h-full w-full flex bg-bg-0 font-mono" data-testid="projects-page">
      {/* master: repo list */}
      <div className="w-64 shrink-0 border-r border-border-1 overflow-y-auto" data-testid="projects-list">
        <div className="px-3 py-2 flex items-center gap-2 border-b border-border-1">
          <span className="text-text-3 text-[11px] flex-1"># projects</span>
          <button
            type="button"
            data-testid="projects-add-repo"
            onClick={addRepo}
            title="Add a local repo as a Project"
            className="px-2 py-0.5 rounded-sm border border-border-2 text-text-2 text-[11px] hover:border-accent hover:text-text-1 transition-colors"
          >
            + add repo
          </button>
        </div>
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
              onContextMenu={(e) => openMenu(e, projectMenu(p))}
              className={'w-full text-left px-3 py-2 border-b border-border-1 flex items-center gap-2 transition-colors ' + (isSel ? 'bg-bg-2 text-text-1' : 'text-text-2 hover:bg-bg-1')}
            >
              <span className="inline-block w-2 h-2 rounded-full shrink-0" style={{ background: STATUS_VAR[status] }} />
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
              <button
                type="button"
                data-testid="project-add-session"
                onClick={spawnHere}
                className="font-mono text-xs px-2.5 py-1 rounded-sm border border-border-2 text-text-2 hover:border-accent hover:text-text-1 transition-colors"
              >
                + session
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-auto">
              {tab === 'overview' && (
                <div className="p-3 flex flex-col gap-3 max-w-[840px]" data-testid="projdetail-overview">
                  <Section title="# features">
                    {projFeatures.length === 0 ? <Empty /> : projFeatures.map((f) => (
                      <button key={f.id} type="button" data-testid={`projdetail-feature-${f.id}`} onClick={() => onOpenFeature(f.id)} className="w-full text-left px-2 py-1.5 rounded-sm border border-border-1 bg-bg-1 hover:border-accent transition-colors flex items-center gap-2">
                        <span className="inline-block w-2 h-2 rounded-full" style={{ background: STATUS_VAR[statusByFid.get(f.id) ?? 'inactive'] }} />
                        <span className="text-text-1 text-xs flex-1 truncate">{f.name}</span>
                        <span className="text-text-3 text-[10px]">{f.sessionIds.length} session{f.sessionIds.length === 1 ? '' : 's'}</span>
                      </button>
                    ))}
                  </Section>
                  <Section title="# recent sessions">
                    {projSessions.length === 0 ? <Empty /> : projSessions.map((s) => (
                      <button key={s.id} type="button" data-testid={`projdetail-session-${s.id}`} onClick={() => onJumpSession(s.id)} className="w-full text-left px-2 py-1.5 rounded-sm border border-border-1 bg-bg-1 hover:border-accent transition-colors flex items-center gap-2">
                        <span className="inline-block w-2 h-2 rounded-full" style={{ background: STATUS_VAR[s.status] }} />
                        <span className="text-text-1 text-xs flex-1 truncate">{s.name || s.label}</span>
                        {s.running === false && <span className="text-text-3 text-[10px] italic">○ dormant</span>}
                      </button>
                    ))}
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

// The repo's artifacts (union across its sessions) → the SHARED <ArtifactCard> thumbnail
// grid (§4d) — same tile as the Gallery and the feature board, degrading to a type-badge
// card when there's no thumb. Cards open the SHARED artifact drawer. Deduped by artifact id
// (a shared artifact can surface from multiple sessions); the card's own key is session/slug.
function ProjectArtifacts({ sessions }: { sessions: SessionSummary[] }) {
  const [artifacts, setArtifacts] = useState<Artifact[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    setArtifacts(null);
    Promise.all(sessions.map(async (s) => {
      try { const res = await fetch(`/api/artifacts?session=${encodeURIComponent(s.id)}`); if (!res.ok) return []; const d = (await res.json()) as { artifacts: Artifact[] }; return d.artifacts ?? []; }
      catch { return []; }
    })).then((lists) => {
      if (cancelled) return;
      // Dedupe by id (or session/slug fallback) so a shared artifact isn't tiled twice.
      const seen = new Map<string, Artifact>();
      for (const a of lists.flat()) seen.set(a.id || `${a.session}/${a.slug}`, a);
      setArtifacts([...seen.values()]);
    });
    return () => { cancelled = true; };
  }, [sessions]);
  return (
    <div className="h-full flex flex-col p-3 overflow-auto" data-testid="projdetail-artifacts">
      {artifacts === null && <span className="text-text-3 text-[11px]">loading…</span>}
      {artifacts !== null && artifacts.length === 0 && <span className="text-text-3 text-[11px] italic"># no artifacts in this repo</span>}
      {artifacts !== null && artifacts.length > 0 && (
        <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))' }} data-testid="projdetail-artifact-grid">
          {artifacts.map((a) => (
            <ArtifactCard
              key={`${a.session}/${a.slug}`}
              artifact={a}
              onOpen={openArtifactDrawer}
              scopeLine={a.createdByName || (a.session ? a.session.slice(0, 8) : undefined)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
