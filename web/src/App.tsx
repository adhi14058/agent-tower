// The control-tower shell, feature-first. Composes [Rail(features+globals)] ·
// [SessionTree(selected feature, grouped by project)] · [Terminals] · [TabbedPanel]
// with draggable, localStorage-persisted splitters. A feature spans projects; the
// rail selects a feature, the tree shows that feature's sessions by project. Global
// views (Home/Projects/Gallery/Memory/Vault/Ops/Inbox) overlay the always-mounted
// shell so terminals never dispose (attach-once invariant). The single multiplexed
// socket drives live updates (renamed/status/tree/exit/op/memory).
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
import ProjectsPage from './pages/ProjectsPage';
import FeatureBoard from './pages/FeatureBoard';
import GalleryPage from './pages/GalleryPage';
import SettingsPage from './pages/SettingsPage';
import ArtifactDrawer from './components/ArtifactDrawer';
import NeedsYouDrawer from './components/NeedsYouDrawer';
import MainArtifactOverlay from './components/MainArtifactOverlay';
import { useOps } from './pages/useOps';
import { onOpenInVault } from './lib/vaultNav';
import { onOpenArtifactDrawer } from './lib/artifactDrawer';
import { onMainArtifact, onExpandPanel } from './lib/previewHome';
import { useTowerSocket } from './hooks/useTowerSocket';
import {
  getFeatures, getProjects, getSessions, createFeature, spawnSession as apiSpawn,
  resumeSession, archiveSession, deleteSession,
} from './lib/api';
import type {
  AppView, Artifact, Feature, InboxItem, ProjectSummary, SessionSummary,
} from './types';

const TREE_KEY = 'tower.layout.treeW';
const PANEL_KEY = 'tower.layout.panelW';
const readSize = (k: string, fallback: number) => {
  const v = Number(localStorage.getItem(k));
  return Number.isFinite(v) && v > 0 ? v : fallback;
};
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

// Client-side pseg fallback (matches lib/vault/paths.js#projectSegment).
function psegFromPath(p: string): string {
  const base = p.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || p;
  return base.replace(/[/\\]/g, '-').replace(/\.{2,}/g, '.').trim() || 'unknown';
}

export default function App() {
  const dialog = useDialog();
  const { onMessage } = useTowerSocket();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [features, setFeatures] = useState<Feature[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selectedFid, setSelectedFid] = useState<string | null>(null);
  const [view, setView] = useState<AppView>({ kind: 'global', key: 'home' });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  const [boardOpen, setBoardOpen] = useState(false);
  const [vaultOpenPath, setVaultOpenPath] = useState<string | null>(null);
  // The single shared artifact drawer (Plan 4): opened from the Gallery grid + the
  // feature/project Artifacts tabs via the artifactDrawer bus. One instance in the DOM.
  const [drawerArtifact, setDrawerArtifact] = useState<Artifact | null>(null);
  const [drawerExpanded, setDrawerExpanded] = useState(false);
  // The "open in main" artifact home (v5 preview-surfaces): one artifact shown over the
  // live (still-mounted) terminals via the previewHome bus.
  const [mainArtifact, setMainArtifact] = useState<Artifact | null>(null);

  // Needs-you drawer (P12): toggled by the flag rail button; auto-opens on Home
  // when there are items waiting.
  const [needsYouOpen, setNeedsYouOpen] = useState(false);

  const ops = useOps();
  const [selectedOpId, setSelectedOpId] = useState<string | null>(null);
  const retryOp = useCallback((id: string) => { fetch(`/api/ops/${id}/retry`, { method: 'POST' }).catch(() => {}); }, []);

  const [treeW, setTreeW] = useState(() => readSize(TREE_KEY, 240));
  const [panelW, setPanelW] = useState(() => readSize(PANEL_KEY, 320));
  const persist = (k: string, v: number) => { try { localStorage.setItem(k, String(v)); } catch { /* ignore */ } };

  const [inboxCount, setInboxCount] = useState(0);
  const [insightsRefresh, setInsightsRefresh] = useState(0);
  // Sharing (#18): the gallery feed, surfaced as ⌘K "link artifact" targets.
  const [allArtifacts, setAllArtifacts] = useState<Artifact[]>([]);
  // Settings (Theme 4a): read once on mount; consumed additively by consumers that need it.
  // Default null; individual consumers provide their own defaults while loading.
  const [railSettings, setRailSettings] = useState<Record<string, unknown> | null>(null);

  const activeSession = useMemo(() => sessions.find((s) => s.id === activeId) ?? null, [sessions, activeId]);
  const selectedFeature = useMemo(() => features.find((f) => f.id === selectedFid) ?? null, [features, selectedFid]);
  const treeSessions = useMemo(
    () => (selectedFid ? sessions.filter((s) => s.feature === selectedFid) : []),
    [sessions, selectedFid],
  );

  // pseg → display-name list for the tree / board / projects page.
  const projectNames = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of projects) {
      const sess = sessions.find((s) => s.projectPath === p.path);
      m.set(sess?.project ?? psegFromPath(p.path), p.name);
    }
    for (const s of sessions) if (!m.has(s.project)) m.set(s.project, s.projectName || s.project);
    return Array.from(m.entries()).map(([pseg, name]) => ({ pseg, name }));
  }, [projects, sessions]);

  // path for a pseg (for spawning into a project group). Session-derived, then projects.
  const pathForPseg = useCallback((pseg: string): string | null => {
    const sess = sessions.find((s) => s.project === pseg);
    if (sess) return sess.projectPath;
    const proj = projects.find((p) => psegFromPath(p.path) === pseg);
    return proj?.path ?? null;
  }, [sessions, projects]);

  const localNeedsYou = useMemo(() => sessions.filter((s) => s.status === 'needs-you').length, [sessions]);
  const needsYouCount = inboxCount || localNeedsYou;

  // --- boot --------------------------------------------------------------------
  const refresh = useCallback(async () => {
    const [ss, pp, ff] = await Promise.all([getSessions(), getProjects(), getFeatures()]);
    setSessions(ss);
    setProjects(pp);
    setFeatures(ff);
    return { ss, pp, ff };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { ss, ff } = await refresh();
        if (cancelled) return;
        const firstRunning = ss.find((s) => s.running !== false);
        if (firstRunning) {
          setActiveId(firstRunning.id);
          setSelectedFid(firstRunning.feature);
          setView({ kind: 'feature', fid: firstRunning.feature });
        } else if (ss.length > 0) {
          setSelectedFid(ss[0].feature);
          setView({ kind: 'feature', fid: ss[0].feature });
        } else {
          setSelectedFid(ff[0]?.id ?? null);
          setView({ kind: 'global', key: 'home' });
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [refresh]);

  // --- inbox count -------------------------------------------------------------
  const refreshInbox = useCallback(() => {
    fetch('/api/inbox').then((r) => (r.ok ? r.json() : null)).then((r) => setInboxCount(r?.count ?? 0)).catch(() => {});
  }, []);
  useEffect(() => { refreshInbox(); }, [refreshInbox]);

  // --- artifacts feed (⌘K "link artifact" targets) -----------------------------
  useEffect(() => {
    fetch('/api/artifacts').then((r) => r.json()).then((d) => setAllArtifacts(d.artifacts ?? [])).catch(() => {});
  }, [insightsRefresh]);

  // --- settings (Theme 4a) — read once on mount so Rail + future consumers can gate on them.
  useEffect(() => {
    fetch('/api/settings').then((r) => (r.ok ? r.json() : null)).then((d) => { if (d) setRailSettings(d); }).catch(() => {});
  }, []);

  // --- needs-you drawer: close on navigation (so its modal scrim never blocks ---
  // another view). The drawer is modal — focused on the current view — so any
  // genuine view change dismisses it. Keyed on a DERIVED STRING key (view is an
  // object whose identity changes on every setView), so it fires only on real
  // navigation, not on needsYouCount changes. Declared BEFORE the auto-peek effect
  // so on a →Home transition close runs first, then auto-peek re-opens (React runs
  // effects in declaration order).
  const viewKey = view.kind === 'global' ? `g:${view.key}` : view.kind === 'feature' ? `f:${view.fid}` : `p:${view.pseg}`;
  const prevViewKey = useRef(viewKey);
  useEffect(() => {
    if (prevViewKey.current !== viewKey) {
      prevViewKey.current = viewKey;
      setNeedsYouOpen(false);
    }
  }, [viewKey]);

  // --- needs-you drawer: auto-peek ONCE per Home visit (P12) -------------------
  // Keyed to "first time on Home where items are waiting," not to every
  // needsYouCount change — so a manual close stays closed while the user remains
  // on Home, and it only re-peeks on a fresh navigation back to Home. The flag
  // (rather than a prev-view compare) absorbs the async inbox load: a cold boot
  // straight to Home still peeks once the count arrives.
  const peekedThisVisit = useRef(false);
  useEffect(() => {
    const onHome = view.kind === 'global' && view.key === 'home';
    if (!onHome) { peekedThisVisit.current = false; return; }
    if (!peekedThisVisit.current && needsYouCount > 0) {
      peekedThisVisit.current = true;
      setNeedsYouOpen(true);
    }
  }, [view, needsYouCount]);

  // --- live socket updates -----------------------------------------------------
  useEffect(() => {
    const offRenamed = onMessage('renamed', (msg) => {
      setSessions((prev) => prev.map((s) => s.id === msg.sessionId ? { ...s, name: msg.name, name_source: msg.name_source, label: msg.name } : s));
    });
    const offStatus = onMessage('status', (msg) => {
      setSessions((prev) => prev.map((s) => {
        if (s.id !== msg.sessionId) return s;
        // A turn started (status 'working') drains pending peer memory into this turn.
        const cleared = msg.status === 'working' ? { pendingMemory: false, pendingCount: 0 } : {};
        return { ...s, status: msg.status, ...cleared };
      }));
      refreshInbox();
      setInsightsRefresh((n) => n + 1);
    });
    const offTree = onMessage('tree', () => { refresh().catch(() => {}); });
    const offExit = onMessage('exit', (msg) => {
      // The PTY died → dormant. Optimistically mark `inactive` (+ running:false); the
      // server-driven `tree` broadcast triggers a refresh that corrects it to `error`
      // when the exit was a crash (the exit frame carries no code).
      setSessions((prev) => prev.map((s) => s.id === msg.sessionId ? { ...s, status: 'inactive', running: false } : s));
      refreshInbox();
      setInsightsRefresh((n) => n + 1);
    });
    const offOp = onMessage('op', () => { refreshInbox(); setInsightsRefresh((n) => n + 1); });
    // A peer's queued memory delta → flip this session's pending indicator live.
    const offMem = onMessage('memory', (msg) => {
      if (!msg.pending) return;
      setSessions((prev) => prev.map((s) => s.id === msg.sessionId ? { ...s, pendingMemory: true, pendingCount: (s.pendingCount ?? 0) + 1 } : s));
    });
    return () => { offRenamed(); offStatus(); offTree(); offExit(); offOp(); offMem(); };
  }, [onMessage, refresh, refreshInbox]);

  // --- open-in-vault bus -------------------------------------------------------
  useEffect(() => onOpenInVault((relPath) => {
    setVaultOpenPath(relPath);
    setView({ kind: 'global', key: 'vault' });
  }), []);

  // --- open_picker (Theme 2c command system) ------------------------------------
  // An MCP open_picker call from inside a session broadcasts this frame. The client
  // opens the matching overlay so the human can interact (gallery, vault, or ⌘K link-artifact).
  useEffect(() => onMessage('open_picker', (m) => {
    if (m.kind === 'gallery') setView({ kind: 'global', key: 'gallery' });
    else if (m.kind === 'vault') setView({ kind: 'global', key: 'vault' });
    else if (m.kind === 'artifact') { if (m.sessionId) setActiveId(m.sessionId); setPaletteOpen(true); }
  }), [onMessage]);

  // --- shared artifact-drawer bus ----------------------------------------------
  useEffect(() => onOpenArtifactDrawer((a) => {
    setDrawerArtifact(a);
    setDrawerExpanded(false);
  }), []);

  // --- preview-home buses (open-in-main + expand-panel) ------------------------
  useEffect(() => onMainArtifact(setMainArtifact), []);
  useEffect(() => onExpandPanel(() => {
    setPanelCollapsed(false);
    setPanelW((w) => Math.max(w, 560));
    persist(PANEL_KEY, 560);
  }), []);

  // --- ⌘K ----------------------------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); setPaletteOpen((v) => !v); }
      else if (e.key === 'Escape') setPaletteOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // --- navigation --------------------------------------------------------------
  const selectFeature = useCallback((fid: string) => {
    setSelectedFid(fid);
    setView({ kind: 'feature', fid });
    setBoardOpen(false);
    // Activate the first running session of the feature (or first session), if any.
    const inFeat = sessions.filter((s) => s.feature === fid);
    const live = inFeat.find((s) => s.running !== false) ?? inFeat[0];
    setActiveId(live && live.running !== false ? live.id : null);
  }, [sessions]);

  const activate = useCallback(async (id: string) => {
    const s = sessions.find((x) => x.id === id);
    if (s && s.running === false) {
      // Dormant → focus-or-spawn (never dropped, even with a thin/absent transcript).
      try {
        const live = await resumeSession(id, { transcriptId: s.transcriptId, path: s.cwd });
        setSessions((prev) => { const rest = prev.filter((x) => x.id !== id && x.id !== live.id); return [...rest, live]; });
        setActiveId(live.id);
        setSelectedFid(live.feature);
        setView({ kind: 'feature', fid: live.feature });
        setBoardOpen(false);
      } catch (e) {
        await dialog.alert(`Could not resume: ${e instanceof Error ? e.message : String(e)}`, { title: 'Error' });
      }
      return;
    }
    setActiveId(id);
    if (s) { setSelectedFid(s.feature); setView({ kind: 'feature', fid: s.feature }); setBoardOpen(false); }
  }, [sessions, dialog]);

  const jumpToOp = useCallback((id: string) => { setSelectedOpId(id); setView({ kind: 'global', key: 'ops' }); }, []);
  const navigateToConflicts = useCallback(() => {
    setView({ kind: 'global', key: 'memory' });
    requestAnimationFrame(() => requestAnimationFrame(() => { document.getElementById('conflicts')?.scrollIntoView({ block: 'start' }); }));
  }, []);
  const jumpToInboxItem = useCallback((item: InboxItem) => {
    // Close the needs-you drawer so the destination is visible.
    setNeedsYouOpen(false);
    switch (item.kind) {
      case 'session': activate(item.id); break;
      case 'op': jumpToOp(item.id); break;
      case 'conflict': navigateToConflicts(); break;
      case 'preference':
        setView({ kind: 'global', key: 'memory' });
        requestAnimationFrame(() => requestAnimationFrame(() => { document.getElementById('proposed-preferences')?.scrollIntoView({ block: 'start' }); }));
        break;
      default: break;
    }
  }, [activate, jumpToOp, navigateToConflicts]);

  const openProjectDetail = useCallback((p: ProjectSummary) => {
    const sess = sessions.find((s) => s.projectPath === p.path);
    const pseg = sess?.project ?? psegFromPath(p.path);
    setView({ kind: 'project', pseg });
  }, [sessions]);

  // --- actions -----------------------------------------------------------------
  // Spawn a session into the selected feature, optionally into a specific project.
  const spawnInFeature = useCallback(async (pseg?: string) => {
    const feature = selectedFeature;
    if (!feature) return;
    let path: string | null = pseg ? pathForPseg(pseg) : null;
    if (!path) {
      const chosen = await dialog.pick({
        title: `New session in “${feature.name}” — which repo?`,
        options: projects.map((p) => ({ value: p.path, label: p.name })),
        allowCreate: true, // type an absolute path to attach a new repo
      });
      if (!chosen) return;
      path = chosen;
    }
    try {
      const proj = projects.find((p) => p.path === path);
      const s = await apiSpawn({ path, name: proj?.name, feature: feature.name });
      setSessions((prev) => [...prev, s]);
      setActiveId(s.id);
      setSelectedFid(s.feature);
      setView({ kind: 'feature', fid: s.feature });
      setBoardOpen(false);
      refresh().catch(() => {});
    } catch (e) {
      await dialog.alert(`Could not start session: ${e instanceof Error ? e.message : String(e)}`, { title: 'Error' });
    }
  }, [selectedFeature, pathForPseg, projects, dialog, refresh]);

  const addFeature = useCallback(async () => {
    const name = await dialog.prompt('New feature name:', { title: 'New feature' });
    if (!name) return;
    try {
      const r = await createFeature(name);
      const { ff } = await refresh();
      const fid = r.fid ?? ff.find((f) => f.name === name)?.id ?? null;
      if (fid) { setSelectedFid(fid); setView({ kind: 'feature', fid }); setBoardOpen(false); setActiveId(null); }
    } catch (e) {
      await dialog.alert(`Could not create feature: ${e instanceof Error ? e.message : String(e)}`, { title: 'Error' });
    }
  }, [dialog, refresh]);

  const closeSession = useCallback(async (id: string) => {
    const s = sessions.find((x) => x.id === id);
    if (s && s.running === false) {
      const ok = await dialog.confirm(`Hide “${s.name || s.label}”? It stays on disk and can be restored later.`, { title: 'Hide session', okLabel: 'Hide' });
      if (!ok) return;
      try { await archiveSession(id); } catch { /* ignore */ }
      setSessions((prev) => prev.filter((x) => x.id !== id));
      setActiveId((cur) => (cur === id ? null : cur));
      return;
    }
    try { await deleteSession(id); } catch { /* ignore */ }
    setSessions((prev) => prev.filter((x) => x.id !== id));
    setActiveId((cur) => (cur === id ? null : cur));
  }, [sessions, dialog]);

  // --- splitter resize ---------------------------------------------------------
  const nudgeRef = useRef<number | null>(null);
  const nudgeTerminalFit = useCallback(() => {
    if (nudgeRef.current) cancelAnimationFrame(nudgeRef.current);
    nudgeRef.current = requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  }, []);
  useEffect(() => () => { if (nudgeRef.current) cancelAnimationFrame(nudgeRef.current); }, []);
  const onTreeResize = useCallback((dx: number) => { setTreeW((w) => { const next = clamp(w + dx, 140, 480); persist(TREE_KEY, next); return next; }); nudgeTerminalFit(); }, [nudgeTerminalFit]);
  const onPanelResize = useCallback((dx: number) => { setPanelW((w) => { const next = clamp(w - dx, 180, 640); persist(PANEL_KEY, next); return next; }); nudgeTerminalFit(); }, [nudgeTerminalFit]);

  // --- render ------------------------------------------------------------------
  if (loading) {
    return <div className="h-full w-full flex"><div className="flex-1"><Loading label="# booting control tower" /></div></div>;
  }

  const showOverlay = view.kind === 'global' || view.kind === 'project';

  const renderOverlay = () => {
    if (view.kind === 'project') {
      return (
        <ProjectsPage projects={projects} sessions={sessions} features={features} selectedPseg={view.pseg}
          onJumpSession={activate} onOpenFeature={selectFeature} onChanged={() => refresh().catch(() => {})} />
      );
    }
    if (view.kind !== 'global') return null;
    switch (view.key) {
      case 'projects':
        return (
          <ProjectsPage projects={projects} sessions={sessions} features={features} selectedPseg={null}
            onJumpSession={activate} onOpenFeature={selectFeature} onChanged={() => refresh().catch(() => {})} />
        );
      case 'vault':
        return error
          ? <div className="h-full grid place-items-center"><ErrorState message={error} onRetry={() => { setError(null); refresh().catch((e) => setError(String(e))); }} /></div>
          : <VaultPage openPath={vaultOpenPath} />;
      case 'ops':
        return (
          <OpsPage running={ops.running} queue={ops.queue} recent={ops.recent} selectedId={selectedOpId}
            onSelect={setSelectedOpId} onRetry={retryOp} watchLayer={<OpsWatchTerminals ops={ops.all} selectedId={selectedOpId} />} />
        );
      case 'home':
        return (
          <HomePage sessions={sessions} features={features} ops={{ running: ops.running, queue: ops.queue, recent: ops.recent }}
            onJumpSession={activate} onJumpOp={jumpToOp} onJumpFeature={selectFeature}
            onResolveConflicts={navigateToConflicts} refreshSignal={insightsRefresh} />
        );
      case 'memory':
        return <GraphPage />;
      case 'gallery':
        return <GalleryPage features={features} projects={projects} sessions={sessions} />;
      case 'settings':
        return <SettingsPage />;
      default:
        return <div className="h-full w-full grid place-items-center font-mono text-text-3 text-sm">{`# ${(view as { key: string }).key}`}</div>;
    }
  };

  return (
    <div className="h-full w-full flex overflow-hidden bg-bg-0" data-testid="app-shell">
      <Rail
        features={features}
        sessions={sessions}
        activeFid={selectedFid}
        view={view}
        hoverExpand={railSettings != null ? (railSettings.railHoverExpand !== false) : true}
        onView={(v) => {
          // The inbox flag button toggles the drawer instead of navigating to an overlay.
          if (v.kind === 'global' && v.key === 'inbox') {
            setNeedsYouOpen((open) => !open);
          } else {
            setView(v);
          }
        }}
        onSelectFeature={selectFeature}
        onAddFeature={addFeature}
        onSettings={() => setView({ kind: 'global', key: 'settings' })}
        onCommandPalette={() => setPaletteOpen(true)}
        needsYouCount={needsYouCount}
      />

      <div className="flex-1 min-w-0 h-full relative" data-testid="main-area">
        {/* feature shell — ALWAYS mounted so every terminal stays alive. */}
        <div className="absolute inset-0 flex">
          <div style={{ width: treeW }} className="shrink-0 h-full">
            <SessionTree
              feature={selectedFeature}
              sessions={treeSessions}
              projects={projectNames}
              activeId={activeId}
              onActivate={activate}
              onAddSession={(pseg) => spawnInFeature(pseg)}
              onCloseSession={closeSession}
              onOpenBoard={() => setBoardOpen(true)}
              features={features}
            />
          </div>

          <Splitter onResize={onTreeResize} ariaLabel="Resize session tree" />

          <div className="flex-1 min-w-0 h-full flex flex-col">
            <SessionMenuBar
              session={activeSession}
              features={features}
              onRenamed={(id, name) => setSessions((prev) => prev.map((s) => s.id === id ? { ...s, name, name_source: 'manual', label: name } : s))}
              onClose={closeSession}
              onChanged={() => refresh().catch(() => {})}
            />
            <div className="flex-1 min-h-0 relative">
              <Terminals sessions={sessions} activeId={activeId} onNewSession={() => spawnInFeature()} />

              {/* open-in-main artifact overlay (over the terminals; terminals stay mounted) */}
              {mainArtifact && <MainArtifactOverlay artifact={mainArtifact} />}

              {/* feature board overlay (over the terminals; terminals stay mounted) */}
              {boardOpen && selectedFeature && (
                <FeatureBoard feature={selectedFeature} sessions={treeSessions} projects={projectNames}
                  onJumpSession={activate} onClose={() => setBoardOpen(false)} />
              )}

              {!showOverlay && !boardOpen && treeSessions.length === 0 && selectedFeature && (
                <Empty
                  label="# no session"
                  hint={`No sessions in ${selectedFeature.name} yet.`}
                  actionLabel="+ new session"
                  onAction={() => spawnInFeature()}
                  secondaryLabel="▦ board"
                  onSecondary={() => setBoardOpen(true)}
                />
              )}
            </div>
          </div>

          <Splitter onResize={onPanelResize} ariaLabel="Resize panel" />

          <div style={{ width: panelCollapsed ? 36 : panelW }} className="shrink-0 h-full">
            <TabbedPanel session={activeSession} collapsed={panelCollapsed} onToggleCollapse={() => setPanelCollapsed((v) => !v)} />
          </div>
        </div>

        {/* opaque global/project overlay (rail→edge) */}
        {showOverlay && (
          <div className="absolute inset-0 z-20 bg-bg-0" data-testid={view.kind === 'project' ? 'global-projects' : `global-${view.key}`}>
            {renderOverlay()}
          </div>
        )}

        <Disconnected />
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        features={features}
        sessions={sessions}
        projects={projects}
        artifacts={allArtifacts}
        onActivateSession={activate}
        onOpenProject={openProjectDetail}
        onOpenFeature={selectFeature}
        onLinkArtifact={async (a) => {
          if (!activeId) return;
          await fetch(`/api/artifacts/${a.id}/ref`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: activeId }) });
          setPaletteOpen(false);
        }}
      />

      {/* needs-you drawer — right slide-in, z-40, toggled by the flag rail button (P12) */}
      <NeedsYouDrawer
        open={needsYouOpen}
        onClose={() => setNeedsYouOpen(false)}
        onJumpTo={jumpToInboxItem}
        onRetryOp={retryOp}
        refreshSignal={insightsRefresh}
      />

      {/* the single shared artifact drawer — above the global/project overlay (z-40) */}
      <ArtifactDrawer
        artifact={drawerArtifact}
        expanded={drawerExpanded}
        onToggleExpand={() => setDrawerExpanded((v) => !v)}
        onJump={() => { const a = drawerArtifact; setDrawerArtifact(null); if (a) activate(a.session); }}
        onClose={() => setDrawerArtifact(null)}
        onUseIn={async (a) => {
          const target = await dialog.pick({
            title: `Use "${a.title || a.slug}" in…`,
            options: [
              ...sessions.filter((x) => !x.reserved).map((x) => ({ value: `s:${x.id}`, label: `session: ${x.name || x.label}` })),
              ...features.map((f) => ({ value: `f:${f.id}`, label: `feature: ${f.name}` })),
            ],
          });
          if (!target) return;
          const body = target.startsWith('s:') ? { session: target.slice(2) } : { feature: target.slice(2) };
          await fetch(`/api/artifacts/${a.id}/ref`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        }}
      />
    </div>
  );
}
