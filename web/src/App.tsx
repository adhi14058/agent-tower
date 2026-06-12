// The control-tower shell. Composes [Rail] · [SessionTree] · [Terminals] ·
// [TabbedPanel] with draggable, localStorage-persisted splitters. Boot mirrors the
// MVP app.js:boot() — GET /api/sessions, add each, activate the first. Global views
// (Home/Memory/Vault/Ops/Inbox) route to labeled placeholder pages owned by sibling
// plans. The single multiplexed socket drives live updates (renamed/status/tree)
// and the live/reconnecting pill + Disconnected overlay.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDialog } from './hooks/useDialog';
import Rail from './components/Rail';
import SessionTree from './components/SessionTree';
import Terminals from './components/Terminals';
import SessionMenuBar from './components/SessionMenuBar';
import TabbedPanel from './panels/TabbedPanel';
import Splitter from './components/Splitter';
import CommandPalette from './components/CommandPalette';
import Disconnected from './components/states/Disconnected';
import Loading from './components/states/Loading';
import Empty from './components/states/Empty';
import ErrorState from './components/states/Error';
import VaultPage from './pages/VaultPage';
import OpsPage from './pages/OpsPage';
import OpsWatchTerminals from './pages/OpsWatchTerminals';
import GraphPage from './pages/GraphPage';
import HomePage from './pages/HomePage';
import InboxPage from './pages/InboxPage';
import ProjectsPage from './pages/ProjectsPage';
import { useOps } from './pages/useOps';
import { onOpenInVault } from './lib/vaultNav';
import { useFleetSocket } from './hooks/useFleetSocket';
import type {
  AppView, InboxItem, ProjectSummary, SessionSummary,
} from './types';

// --- localStorage-persisted pane sizes (px) ---------------------------------
const TREE_KEY = 'fleet.layout.treeW';
const PANEL_KEY = 'fleet.layout.panelW';
const readSize = (k: string, fallback: number) => {
  const v = Number(localStorage.getItem(k));
  return Number.isFinite(v) && v > 0 ? v : fallback;
};
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));


async function rest<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.status === 204 ? (null as T) : res.json();
}
async function postJSON<T = unknown>(path: string, body?: unknown): Promise<T> {
  return rest<T>(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
}

export default function App() {
  const dialog = useDialog();
  const { onMessage } = useFleetSocket();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [view, setView] = useState<AppView>({ kind: 'global', key: 'home' });
  const [features, setFeatures] = useState<string[]>(['Unfiled']);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  // A Memory-tab [[link]] click asks the app to open a note in the ▤ Vault page.
  const [vaultOpenPath, setVaultOpenPath] = useState<string | null>(null);
  // Ops page (Plan 4): the orchestrator's {running,queue,recent} live view + the
  // selected op (drives the watch-terminal + the op-info panel).
  const ops = useOps();
  const [selectedOpId, setSelectedOpId] = useState<string | null>(null);
  const retryOp = useCallback((id: string) => {
    fetch(`/api/ops/${id}/retry`, { method: 'POST' }).catch(() => { /* ignore */ });
  }, []);

  const [treeW, setTreeW] = useState(() => readSize(TREE_KEY, 240));
  const [panelW, setPanelW] = useState(() => readSize(PANEL_KEY, 320));

  const persist = (k: string, v: number) => { try { localStorage.setItem(k, String(v)); } catch { /* ignore */ } };

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeId) ?? null,
    [sessions, activeId],
  );

  // The project currently shown in the tree (rail selection).
  const activeProjectPath = view.kind === 'project' ? view.path : null;
  const activeProject = useMemo(
    () => projects.find((p) => p.path === activeProjectPath) ?? null,
    [projects, activeProjectPath],
  );

  // Sessions belonging to the selected project (the tree is project-scoped).
  const treeSessions = useMemo(
    () => (activeProject ? sessions.filter((s) => s.projectPath === activeProject.path) : []),
    [sessions, activeProject],
  );

  // The ⚑ rail badge shows the FULL inbox count (sessions + ops + conflicts +
  // proposed prefs), not just needs-you sessions. Pulled from GET /api/inbox and
  // refreshed whenever the socket reports a status/op change (insightsRefresh).
  const [inboxCount, setInboxCount] = useState(0);
  // A monotonically-bumped signal the Plan-5 pages depend() on to re-pull their
  // aggregates after a live status/op event (no terminal re-attach).
  const [insightsRefresh, setInsightsRefresh] = useState(0);

  const localNeedsYou = useMemo(
    () => sessions.filter((s) => s.status === 'needs-you').length,
    [sessions],
  );
  // Prefer the server's cross-surface inbox count; fall back to the local session
  // count before the first /api/inbox lands.
  const needsYouCount = inboxCount || localNeedsYou;

  // --- boot: mirror app.js:boot() ----------------------------------------------
  const refresh = useCallback(async () => {
    const [ss, pp] = await Promise.all([
      rest<SessionSummary[]>('/api/sessions'),
      rest<ProjectSummary[]>('/api/projects'),
    ]);
    setSessions(ss);
    setProjects(pp);
    return { ss, pp };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { ss } = await refresh();
        if (cancelled) return;
        // Activate the first session and focus its project in the tree.
        // Always land on the project view when there's a session, even if the
        // project isn't in the registered list (e.g. a temp-repo session used
        // by e2e tests) — the `if (proj)` guard was skipping setView and leaving
        // the Home overlay covering the tabbed panel.
        const firstRunning = ss.find((s) => s.running !== false);
        if (firstRunning) {
          setActiveId(firstRunning.id);
          setView({ kind: 'project', path: firstRunning.projectPath });
        } else if (ss.length > 0) {
          setView({ kind: 'project', path: ss[0].projectPath }); // land on the project; do NOT auto-resume
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [refresh]);

  // --- inbox count (⚑ rail badge) + Plan-5 page refresh -----------------------
  const refreshInbox = useCallback(() => {
    rest<{ count: number }>('/api/inbox')
      .then((r) => setInboxCount(r?.count ?? 0))
      .catch(() => { /* keep the last known count */ });
  }, []);
  useEffect(() => { refreshInbox(); }, [refreshInbox]);

  // --- live socket updates -----------------------------------------------------
  useEffect(() => {
    const offRenamed = onMessage('renamed', (msg) => {
      setSessions((prev) => prev.map((s) =>
        s.id === msg.sessionId ? { ...s, name: msg.name, name_source: msg.name_source, label: msg.name } : s));
    });
    const offStatus = onMessage('status', (msg) => {
      setSessions((prev) => prev.map((s) =>
        s.id === msg.sessionId ? { ...s, status: msg.status } : s));
      // A status change can add/clear an inbox item — re-pull the count + nudge pages.
      refreshInbox();
      setInsightsRefresh((n) => n + 1);
    });
    // The tree changed server-side (move / add-dir / feature) — re-pull the truth.
    const offTree = onMessage('tree', () => { refresh().catch(() => { /* ignore */ }); });
    const offExit = onMessage('exit', (msg) => {
      setSessions((prev) => prev.map((s) =>
        s.id === msg.sessionId ? { ...s, status: 'exited' } : s));
      refreshInbox();
      setInsightsRefresh((n) => n + 1);
    });
    // An op state change (re-broadcast by Plan 4) feeds the inbox + Home counters.
    const offOp = onMessage('op', () => { refreshInbox(); setInsightsRefresh((n) => n + 1); });
    return () => { offRenamed(); offStatus(); offTree(); offExit(); offOp(); };
  }, [onMessage, refresh, refreshInbox]);

  // --- open-in-vault bus: a Memory-tab [[link]] switches to the Vault page -----
  useEffect(() => onOpenInVault((relPath) => {
    setVaultOpenPath(relPath);
    setView({ kind: 'global', key: 'vault' });
  }), []);

  // --- ⌘K / Ctrl+K to open the command palette --------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setPaletteOpen(false);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // Pull features for the selected project so the tree can show empty features.
  useEffect(() => {
    if (!activeProject) { setFeatures(['Unfiled']); return; }
    let cancelled = false;
    rest<string[]>(`/api/features?project=${encodeURIComponent(activeProject.path)}`)
      .then((f) => { if (!cancelled) setFeatures(f && f.length ? f : ['Unfiled']); })
      .catch(() => { if (!cancelled) setFeatures(['Unfiled']); });
    return () => { cancelled = true; };
  }, [activeProject]);

  // --- actions -----------------------------------------------------------------
  const activate = useCallback(async (id: string) => {
    const s = sessions.find((x) => x.id === id);
    if (s && s.running === false) {
      if (!s.transcriptId) {
        await dialog.alert('This session has no transcript to resume.', { title: 'Cannot resume' });
        return;
      }
      try {
        const live = await postJSON<SessionSummary>(`/api/sessions/${id}/resume`, {
          transcriptId: s.transcriptId, path: s.cwd, project: s.project, feature: s.feature,
        });
        setSessions((prev) => {
          const rest = prev.filter((x) => x.id !== id && x.id !== live.id);
          return [...rest, live];
        });
        setActiveId(live.id);
        setView({ kind: 'project', path: live.projectPath });
      } catch (e) {
        await dialog.alert(`Could not resume: ${e instanceof Error ? e.message : String(e)}`, { title: 'Error' });
      }
      return;
    }
    setActiveId(id);
    if (s) setView({ kind: 'project', path: s.projectPath });
  }, [sessions, dialog]);

  // --- Plan-5 navigation: this app has no URL router, so every "jump-to" routes
  // through setView/setActiveId/setSelectedOpId. The backend hrefs are advisory.
  const jumpToOp = useCallback((id: string) => {
    setSelectedOpId(id);
    setView({ kind: 'global', key: 'ops' });
  }, []);

  // Switch to the ◔ Memory page and scroll its Conflicts section into view. Issues
  // NO resolve POST and fires NO op — navigation only (invariant 9 is human-gated).
  const navigateToConflicts = useCallback(() => {
    setView({ kind: 'global', key: 'memory' });
    // The section mounts after the view switch; scroll on the next frames.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      document.getElementById('conflicts')?.scrollIntoView({ block: 'start' });
    }));
  }, []);

  // Route an inbox item by kind.
  const jumpToInboxItem = useCallback((item: InboxItem) => {
    switch (item.kind) {
      case 'session': activate(item.id); break;
      case 'op': jumpToOp(item.id); break;
      case 'conflict': navigateToConflicts(); break;
      case 'preference':
        setView({ kind: 'global', key: 'memory' });
        requestAnimationFrame(() => requestAnimationFrame(() => {
          document.getElementById('proposed-preferences')?.scrollIntoView({ block: 'start' });
        }));
        break;
      default: break;
    }
  }, [activate, jumpToOp, navigateToConflicts]);

  const spawnSession = useCallback(async (project: ProjectSummary, feature?: string) => {
    try {
      const s = await postJSON<SessionSummary>('/api/sessions', {
        path: project.path, name: project.name, ...(feature && feature !== 'Unfiled' ? { feature } : {}),
      });
      setSessions((prev) => [...prev, s]);
      setActiveId(s.id);
      setView({ kind: 'project', path: project.path });
    } catch (e) {
      await dialog.alert(`Could not start session: ${e instanceof Error ? e.message : String(e)}`, { title: 'Error' });
    }
  }, [dialog]);

  const openProjectInTree = useCallback((p: ProjectSummary) => {
    setView({ kind: 'project', path: p.path });
    // Activate an existing session in that project, if any.
    const existing = sessions.find((s) => s.projectPath === p.path);
    if (existing) setActiveId(existing.id);
  }, [sessions]);

  const addFeature = useCallback(async () => {
    if (!activeProject) return;
    const name = await dialog.prompt('New feature name:', { title: 'New feature' });
    if (!name) return;
    try {
      const r = await postJSON<{ features: string[] }>('/api/features', { project: activeProject.path, name });
      if (r && r.features) setFeatures(r.features);
    } catch (e) {
      await dialog.alert(`Could not create feature: ${e instanceof Error ? e.message : String(e)}`, { title: 'Error' });
    }
  }, [activeProject, dialog]);

  const closeSession = useCallback(async (id: string) => {
    const s = sessions.find((x) => x.id === id);
    if (s && s.running === false) {
      const ok = await dialog.confirm(
        `Hide “${s.name || s.label}”? It stays on disk and can be restored later.`,
        { title: 'Hide session', okLabel: 'Hide' },
      );
      if (!ok) return;
      try { await postJSON(`/api/sessions/${id}/archive`, { project: s.project, feature: s.feature }); } catch { /* ignore */ }
      setSessions((prev) => prev.filter((x) => x.id !== id));
      setActiveId((cur) => (cur === id ? null : cur));
      return;
    }
    try { await rest(`/api/sessions/${id}`, { method: 'DELETE' }); } catch { /* ignore */ }
    setSessions((prev) => prev.filter((x) => x.id !== id));
    setActiveId((cur) => (cur === id ? null : cur));
  }, [sessions, dialog]);

  const addProject = useCallback(async () => {
    const dir = await dialog.prompt('Project absolute path:', { title: 'Add project' });
    if (!dir) return;
    try {
      const s = await postJSON<SessionSummary>('/api/sessions', { path: dir });
      await refresh();
      setActiveId(s.id);
      setView({ kind: 'project', path: s.projectPath });
    } catch (e) {
      await dialog.alert(`Could not add project: ${e instanceof Error ? e.message : String(e)}`, { title: 'Error' });
    }
  }, [dialog, refresh]);

  // --- splitter resize handlers (clamp + persist) ------------------------------
  // After a splitter drag changes a column width, nudge the active terminal to
  // re-fit. <Terminal> listens to window 'resize' (only the active one acts).
  const nudgeRef = useRef<number | null>(null);
  const nudgeTerminalFit = useCallback(() => {
    if (nudgeRef.current) cancelAnimationFrame(nudgeRef.current);
    nudgeRef.current = requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  }, []);

  // Cancel any pending rAF on unmount to avoid a stale-ref fire after teardown.
  useEffect(() => () => { if (nudgeRef.current) cancelAnimationFrame(nudgeRef.current); }, []);

  const onTreeResize = useCallback((dx: number) => {
    setTreeW((w) => { const next = clamp(w + dx, 140, 480); persist(TREE_KEY, next); return next; });
    nudgeTerminalFit();
  }, [nudgeTerminalFit]);
  const onPanelResize = useCallback((dx: number) => {
    // The panel is to the RIGHT, so dragging its left edge right SHRINKS it.
    setPanelW((w) => { const next = clamp(w - dx, 180, 640); persist(PANEL_KEY, next); return next; });
    nudgeTerminalFit();
  }, [nudgeTerminalFit]);

  // --- render ------------------------------------------------------------------
  if (loading) {
    return (
      <div className="h-full w-full flex">
        <div className="flex-1"><Loading label="# booting control tower" /></div>
      </div>
    );
  }

  const showGlobalView = view.kind === 'global';

  // Extract the per-key global view body into a helper so we can render it
  // inside the opaque overlay without duplicating JSX. TS narrows via the
  // guard at the top (view.kind !== 'global' returns null).
  const renderGlobalView = () => {
    if (view.kind !== 'global') return null;
    switch (view.key) {
      case 'vault':
        return error
          ? <div className="h-full grid place-items-center"><ErrorState message={error} onRetry={() => { setError(null); refresh().catch((e) => setError(String(e))); }} /></div>
          : <VaultPage openPath={vaultOpenPath} />;
      case 'ops':
        return (
          <OpsPage
            running={ops.running}
            queue={ops.queue}
            recent={ops.recent}
            selectedId={selectedOpId}
            onSelect={setSelectedOpId}
            onRetry={retryOp}
            watchLayer={<OpsWatchTerminals ops={ops.all} selectedId={selectedOpId} />}
          />
        );
      case 'home':
        return (
          <HomePage
            sessions={sessions}
            ops={{ running: ops.running, queue: ops.queue, recent: ops.recent }}
            onJumpSession={activate}
            onJumpOp={jumpToOp}
            onResolveConflicts={navigateToConflicts}
            refreshSignal={insightsRefresh}
          />
        );
      case 'memory':
        return <GraphPage />;
      case 'inbox':
        return (
          <InboxPage
            onJumpTo={jumpToInboxItem}
            onRetryOp={retryOp}
            refreshSignal={insightsRefresh}
          />
        );
      case 'projects':
        return (
          <ProjectsPage projects={projects} sessions={sessions}
            onOpen={(p) => openProjectInTree(p)}
            onNewSession={(p) => spawnSession(p)} />
        );
      default: {
        // Fallback for any unhandled global key (defensive; all known keys have cases above).
        const key = view.key as string;
        return (
          <div className="h-full w-full grid place-items-center font-mono text-text-3 text-sm">
            {error
              ? <ErrorState message={error} onRetry={() => { setError(null); refresh().catch((e) => setError(String(e))); }} />
              : <span>{`# ${key}`}</span>}
          </div>
        );
      }
    }
  };

  return (
    <div className="h-full w-full flex overflow-hidden bg-bg-0" data-testid="app-shell">
      <Rail
        view={view}
        onView={setView}
        projects={projects}
        activeProjectPath={activeProjectPath}
        onSelectProject={openProjectInTree}
        needsYouCount={needsYouCount}
        onAddProject={addProject}
        onSettings={() => setView({ kind: 'global', key: 'home' })}
        onCommandPalette={() => setPaletteOpen(true)}
        onOpenProjects={() => setView({ kind: 'global', key: 'projects' })}
      />

      {/* main-area: the whole project layout stays mounted; global views overlay it. */}
      <div className="flex-1 min-w-0 h-full relative" data-testid="main-area">
        {/* project layout — ALWAYS mounted (never conditional) so every session's
            xterm stays alive, scrollback preserved (attach-once invariant). */}
        <div className="absolute inset-0 flex">
          {/* The Feature ▸ Session tree (project-scoped). */}
          <div style={{ width: treeW }} className="shrink-0 h-full">
            <SessionTree
              project={activeProject}
              sessions={treeSessions}
              features={features}
              activeId={activeId}
              onActivate={activate}
              onAddFeature={addFeature}
              onAddSession={(feature) => { if (activeProject) spawnSession(activeProject, feature); }}
              onCloseSession={closeSession}
            />
          </div>

          <Splitter onResize={onTreeResize} ariaLabel="Resize session tree" />

          {/* Center: menu bar + terminal column. */}
          <div className="flex-1 min-w-0 h-full flex flex-col">
            <SessionMenuBar
              session={activeSession}
              onRenamed={(id, name) => setSessions((prev) => prev.map((s) =>
                s.id === id ? { ...s, name, name_source: 'manual', label: name } : s))}
              onClose={closeSession}
              onChanged={() => refresh().catch(() => { /* ignore */ })}
            />
            <div className="flex-1 min-h-0 relative">
              <Terminals
                sessions={sessions}
                activeId={activeId}
                onNewSession={() => { if (activeProject) spawnSession(activeProject); }}
              />
              {!showGlobalView && treeSessions.length === 0 && activeProject && (
                <Empty
                  label="# no session"
                  hint={`No sessions in ${activeProject.name} yet.`}
                  actionLabel="+ new session"
                  onAction={() => spawnSession(activeProject)}
                  secondaryLabel="+ new feature"
                  onSecondary={addFeature}
                />
              )}
            </div>
          </div>

          <Splitter onResize={onPanelResize} ariaLabel="Resize panel" />

          {/* The tabbed panel stays mounted in every state too. */}
          <div style={{ width: panelCollapsed ? 36 : panelW }} className="shrink-0 h-full">
            <TabbedPanel
              session={activeSession}
              collapsed={panelCollapsed}
              onToggleCollapse={() => setPanelCollapsed((v) => !v)}
            />
          </div>
        </div>

        {/* OPAQUE full-area global overlay (rail→edge). bg-bg-0 on EVERY view hides
            the project layout behind it while keeping all terminals mounted. */}
        {showGlobalView && (
          <div
            className="absolute inset-0 z-20 bg-bg-0"
            data-testid={`global-${view.key}`}
          >
            {renderGlobalView()}
          </div>
        )}

        {/* Connection overlay — visible whenever the socket is not live. */}
        <Disconnected />
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        sessions={sessions}
        projects={projects}
        onActivateSession={activate}
        onOpenProject={(p) => spawnSession(p)}
      />
    </div>
  );
}
