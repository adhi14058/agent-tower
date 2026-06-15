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
import TopBar from './components/TopBar';
import SessionColumn from './components/SessionColumn';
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
import ImportPage from './pages/ImportPage';
import SettingsPage from './pages/SettingsPage';
import ArtifactDrawer from './components/ArtifactDrawer';
import NeedsYouDrawer from './components/NeedsYouDrawer';
import MainArtifactOverlay from './components/MainArtifactOverlay';
import ArchivedView from './components/ArchivedView';
import ProjectsModal from './components/ProjectsModal';
import ProjectPickerModal from './components/ProjectPickerModal';
import { useOps } from './pages/useOps';
import { onOpenInVault } from './lib/vaultNav';
import { onOpenArtifactDrawer } from './lib/artifactDrawer';
import { onMainArtifact, onExpandPanel } from './lib/previewHome';
import { applyThemeSettings } from './lib/theme';
import { useTowerSocket } from './hooks/useTowerSocket';
import {
  getFeatures, getProjects, getSessions, createFeature, spawnSession as apiSpawn,
  resumeSession, archiveSession, deleteSession,
} from './lib/api';
import type { MenuItem } from './components/ContextMenu';
import type {
  AppView, Artifact, Feature, GlobalViewKey, InboxItem, PanelScope, ProjectSummary,
  SessionStatus, SessionSummary,
} from './types';

// v6 §5a — the shell selection model (replaces the session/board toggle). Selecting a
// feature avatar → board overlay; selecting a session row → that terminal. Local to App
// (P11-only; the cross-plan contract is PanelScope in types.ts).
type Selection =
  | { kind: 'feature'; id: string }
  | { kind: 'session'; id: string }
  | null;

// §2e state-gated soft moves (mirrors the server's SOFT_MOVES; the server enforces the
// lock — the UI also hides options while `working`). Each entry = a manual status pick.
const SOFT_MOVES: Partial<Record<SessionStatus, { to: SessionStatus; label: string }[]>> = {
  new: [{ to: 'idle', label: 'Mark seen' }, { to: 'needs-you', label: 'Flag for me' }],
  'needs-you': [{ to: 'idle', label: 'Mark handled' }],
  idle: [{ to: 'needs-you', label: 'Flag for me' }],
};

const TREE_KEY = 'tower.layout.treeW';
const PANEL_KEY = 'tower.layout.panelW';
// §5f — corner-lock layout keys (persist the pinned terminal width + locked flag).
const TERM_LOCK_KEY = 'tower.layout.termLocked';
const TERM_PIN_KEY = 'tower.layout.termPinnedPx';
const readSize = (k: string, fallback: number) => {
  const v = Number(localStorage.getItem(k));
  return Number.isFinite(v) && v > 0 ? v : fallback;
};
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

// §5f layout geometry. JetBrains Mono @13.5px ≈ 8.13px per column; the terminal host adds
// p-1.5 (6px) of horizontal padding each side. These convert a `minTerminalCols` SETTING
// (the automatic floor below which the terminal never shrinks) and a live width into columns.
const CHAR_PX = 8.13;
const TERM_PAD_X = 12;         // p-1.5 left+right
const SPLITTER_PX = 4;         // Splitter is w-1
const colsForWidth = (px: number) => Math.max(1, Math.floor((px - TERM_PAD_X) / CHAR_PX));
const widthForCols = (cols: number) => Math.round(cols * CHAR_PX + TERM_PAD_X);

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
  // v6 §5a selection model. Selecting a feature → board overlay; a session → its terminal.
  // (The board always opens for a selected feature now — even empty — so there's no "forced" flag.)
  const [selection, setSelection] = useState<Selection>(null);
  // §5 — the "+ project" modal target feature (null = closed). Opened from the panel button or
  // the feature-avatar context menu; configures that feature's active project set.
  const [projectsFeature, setProjectsFeature] = useState<Feature | null>(null);
  // The adhoc spawn project-picker target feature (Untracked "+ session"). null = closed.
  const [spawnPickerFeature, setSpawnPickerFeature] = useState<Feature | null>(null);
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

  // §5f — push-then-overlay + corner lock. `mainW` is the measured width of the main area
  // (everything right of the rail spacer), tracked by a ResizeObserver so the overlay decision
  // reflows on any container change. `termLocked` pins the terminal at `termPinnedPx` and forces
  // the panel to overlay immediately; unlocked, the panel pushes the terminal down to the
  // configured min before overlaying. Both persist to the tower.layout.* keys.
  const [mainW, setMainW] = useState(0);
  const mainAreaRef = useRef<HTMLDivElement>(null);
  const [termLocked, setTermLocked] = useState(() => localStorage.getItem(TERM_LOCK_KEY) === '1');
  const [termPinnedPx, setTermPinnedPx] = useState(() => readSize(TERM_PIN_KEY, 0));
  // §5f — live mirrors of the layout widths so the memoized onPanelResize clamps the
  // drawer against the CURRENT main-area width (not a stale closure). The drawer may grow
  // until ~5% of the terminal still peeks (95% cover) — far past the old fixed 640 cap, so
  // dragging now actually reaches the floor → push-then-overlay becomes reachable.
  const mainWRef = useRef(mainW); mainWRef.current = mainW;
  const treeWRef = useRef(treeW); treeWRef.current = treeW;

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

  // §4 — the "+ session" picker shows ONLY this feature's LINKED projects (its `projects` psegs
  // ∪ the psegs its sessions already live in). An empty set → an empty picker whose "Link new
  // project…" is the way in, so a session always starts in a project that belongs to the feature.
  const pickerProjects = useMemo(() => {
    const f = spawnPickerFeature;
    if (!f) return [] as ProjectSummary[];
    const linked = new Set<string>([...(f.projects ?? []), ...sessions.filter((s) => s.feature === f.id).map((s) => s.project)]);
    return projects.filter((p) => linked.has(p.pseg ?? psegFromPath(p.path)));
  }, [spawnPickerFeature, projects, sessions]);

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
          setSelection({ kind: 'session', id: firstRunning.id });
          setView({ kind: 'feature', fid: firstRunning.feature });
        } else if (ss.length > 0) {
          setSelectedFid(ss[0].feature);
          setSelection({ kind: 'feature', id: ss[0].feature });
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

  // --- settings (Theme 4a) — read on mount AND whenever the Settings page saves a change
  // (it fires `tower:settings`), so live consumers like the Rail (hover delay / pin) update
  // without a page reload.
  useEffect(() => {
    const load = () => fetch('/api/settings').then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (d) {
        setRailSettings(d);
        // §6a/§6e — apply the persisted theme + reduce-transparency to <html>. This makes the
        // server's settings.json the durable source of truth (the pre-paint script in
        // index.html only seeds from localStorage to avoid a flash); a save elsewhere fires
        // `tower:settings` → this re-applies without a page reload.
        applyThemeSettings(d);
      }
    }).catch(() => {});
    load();
    window.addEventListener('tower:settings', load);
    return () => window.removeEventListener('tower:settings', load);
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

  // The needs-you drawer NEVER auto-opens (user request) — it opens only when the user
  // clicks the Inbox pill. The red Inbox count still signals there are items waiting.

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
  // Selecting a feature avatar → its BOARD (overlay). The board is "a feature is selected,
  // no specific session" — not a mode button. The terminals stay mounted underneath.
  const selectFeature = useCallback((fid: string) => {
    setSelectedFid(fid);
    setSelection({ kind: 'feature', id: fid });
    setView({ kind: 'feature', fid });
    // Keep a sensible activeId under the board (so drilling back shows a live terminal),
    // but do NOT change the visible layer — the board overlay covers it.
    const inFeat = sessions.filter((s) => s.feature === fid);
    const live = inFeat.find((s) => s.running !== false);
    if (live) setActiveId(live.id);
  }, [sessions]);

  // Explicitly open the board for the selected feature (the feature-name header / "return
  // to board" link) — forces it even when the feature is empty.
  const openBoard = useCallback((fid?: string) => {
    const id = fid ?? selectedFid;
    if (!id) return;
    setSelectedFid(id);
    setSelection({ kind: 'feature', id });
    setView({ kind: 'feature', fid: id });
  }, [selectedFid]);

  // Selecting a SESSION row → its terminal (attach-once: setActiveId only, never re-attach).
  const activate = useCallback(async (id: string) => {
    const s = sessions.find((x) => x.id === id);
    if (s && s.running === false) {
      // Dormant → focus-or-spawn (never dropped, even with a thin/absent transcript).
      try {
        const live = await resumeSession(id, { transcriptId: s.transcriptId, path: s.cwd });
        setSessions((prev) => { const rest = prev.filter((x) => x.id !== id && x.id !== live.id); return [...rest, live]; });
        setActiveId(live.id);
        setSelectedFid(live.feature);
        setSelection({ kind: 'session', id: live.id });
        setView({ kind: 'feature', fid: live.feature });
      } catch (e) {
        await dialog.alert(`Could not resume: ${e instanceof Error ? e.message : String(e)}`, { title: 'Error' });
      }
      return;
    }
    setActiveId(id);
    if (s) { setSelectedFid(s.feature); setSelection({ kind: 'session', id }); setView({ kind: 'feature', fid: s.feature }); }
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

  // --- actions -----------------------------------------------------------------
  // Spawn a session into a feature at a concrete project path.
  const doSpawn = useCallback(async (feature: Feature, path: string) => {
    try {
      const proj = projects.find((p) => p.path === path);
      // Spawn by feature ID (stable) — never the name (a renamed feature's name no longer
      // matches its fid, which used to mint a duplicate feature on spawn).
      const s = await apiSpawn({ path, name: proj?.name, feature: feature.id });
      setSessions((prev) => [...prev, s]);
      setActiveId(s.id);
      setSelectedFid(s.feature);
      setSelection({ kind: 'session', id: s.id });
      setView({ kind: 'feature', fid: s.feature });
      refresh().catch(() => {});
    } catch (e) {
      await dialog.alert(`Could not start session: ${e instanceof Error ? e.message : String(e)}`, { title: 'Error' });
    }
  }, [projects, dialog, refresh]);

  // Spawn into the selected feature. A specific project pseg (per-group "+ session") spawns
  // directly; no pseg (Untracked top "+ session") opens the project PICKER modal (choose an
  // existing project or "Link new project" via the folder chooser — no free-text path input).
  const spawnInFeature = useCallback((pseg?: string) => {
    const feature = selectedFeature;
    if (!feature) return;
    const path = pseg ? pathForPseg(pseg) : null;
    if (path) { doSpawn(feature, path); return; }
    setSpawnPickerFeature(feature);
  }, [selectedFeature, pathForPseg, doSpawn]);

  const addFeature = useCallback(async () => {
    const name = await dialog.prompt('New feature name:', { title: 'New feature' });
    if (!name) return;
    try {
      const r = await createFeature(name);
      const { ff } = await refresh();
      const fid = r.fid ?? ff.find((f) => f.name === name)?.id ?? null;
      if (fid) {
        setSelectedFid(fid); setSelection({ kind: 'feature', id: fid }); setView({ kind: 'feature', fid }); setActiveId(null);
        // Next dialog: choose this feature's projects (the §5 ProjectsModal multi-select).
        const created = ff.find((f) => f.id === fid);
        if (created) setProjectsFeature(created);
      }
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

  // --- §5d open an artifact (from a search hit) in the shared drawer -----------
  // The id-keyed feed (allArtifacts) is usually already loaded; if a just-created artifact
  // isn't in it yet, fetch the gallery feed once and find it. A best-effort in-flight guard
  // avoids stacking redundant full-feed fetches on rapid uncached clicks.
  const artifactFetchInFlight = useRef(false);
  const openArtifactById = useCallback((id: string) => {
    const a = allArtifacts.find((x) => x.id === id);
    if (a) { setDrawerArtifact(a); setDrawerExpanded(false); return; }
    if (artifactFetchInFlight.current) return;
    artifactFetchInFlight.current = true;
    fetch('/api/artifacts').then((r) => r.json()).then((d) => {
      const found = (d.artifacts as Artifact[] | undefined)?.find((x) => x.id === id);
      if (found) { setDrawerArtifact(found); setDrawerExpanded(false); }
    }).catch(() => {}).finally(() => { artifactFetchInFlight.current = false; });
  }, [allArtifacts]);

  // --- §5c star + §2e status override ------------------------------------------
  const toggleStar = useCallback((id: string, value: boolean) => {
    // optimistic; the server broadcasts {type:'tree'} → refresh reconciles
    setSessions((prev) => prev.map((s) => s.id === id ? { ...s, starred: value } : s));
    fetch(`/api/sessions/${id}/star`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value }) }).catch(() => {});
  }, []);

  // POST a §2e soft status move (needs-you ↔ idle, + new → those). The server rejects with
  // 409 while `working` (status locked); the menu also hides the options there.
  const setStatusOverride = useCallback(async (id: string, status: SessionStatus) => {
    setSessions((prev) => prev.map((s) => s.id === id ? { ...s, status } : s));
    await fetch(`/api/sessions/${id}/status-override`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status }) }).catch(() => {});
    refreshInbox();
  }, [refreshInbox]);

  // The §2e state-gated status options + lifecycle actions for a session row (injected into
  // the standardized row context menu in SessionColumn). `working` → no options (locked).
  const statusMenuExtras = useCallback((s: SessionSummary): MenuItem[] => {
    const items: MenuItem[] = [];
    const moves = SOFT_MOVES[s.status];
    if (s.status !== 'working' && moves) {
      for (const m of moves) items.push({ label: `${m.label} → ${m.to}`, onClick: () => setStatusOverride(s.id, m.to) });
    }
    // lifecycle actions for the no-PTY states (§2e Lifecycle column). NOTE: Restart is
    // already in the standard row vocabulary (SessionColumn.sessionMenu) — do NOT re-add it
    // here for `error` (that produced a duplicate "Restart" item). Only `Dismiss` is
    // §2e-specific (acknowledge a crash → inactive).
    if (s.status === 'inactive') {
      items.push({ label: 'Reopen', onClick: () => activate(s.id) });
    } else if (s.status === 'error') {
      items.push({ label: 'Dismiss (acknowledge crash)', onClick: () => fetch(`/api/sessions/${s.id}/dismiss`, { method: 'POST' }) });
    }
    return items;
  }, [setStatusOverride, activate]);

  // The standardized feature-avatar context menu (§5e): rename · configure projects · archive.
  // (feature-avatar "star": §5e's vocabulary line lists it, but §5c — the feature that
  // DEFINES stars — scopes stars to SESSIONS only; there is no Feature.starred field, no
  // /api/features/:id/star route, and no consumer in any wave. Treated as an orphaned
  // spec-gap, not built — see the P11 progress "Known spec-gaps".)
  const featureMenu = useCallback((f: Feature): MenuItem[] => [
    {
      label: 'Rename feature',
      onClick: async () => {
        const name = await dialog.prompt('New feature name:', { title: 'Rename feature', default: f.name });
        if (name) await fetch(`/api/features/${f.id}/rename`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
      },
    },
    // §5 — the multi-select projects modal (Untracked is adhoc; it has no fixed project set).
    ...(f.id === 'untracked' ? [] : [{
      label: 'Configure projects…',
      onClick: () => setProjectsFeature(f),
    }]),
    {
      // §9b — archive feature (route owned by P14). If the route 404s (not yet built), the
      // action degrades gracefully (we surface a note instead of crashing).
      label: 'Archive feature',
      onClick: async () => {
        const ok = await dialog.confirm(`Archive “${f.name}”? Its sessions stay attached and it moves to the Archived view.`, { title: 'Archive feature', okLabel: 'Archive' });
        if (!ok) return;
        const r = await fetch(`/api/features/${f.id}/archive`, { method: 'POST' }).catch(() => null);
        if (!r || !r.ok) {
          await dialog.alert('Archive is not available yet (coming soon).', { title: 'Archive feature' });
          return;
        }
        // Don't strand the user on the (now archived) board they were viewing — drop them onto
        // the Untracked feature board. (Only when the archived feature is the one on screen.)
        if (view.kind === 'feature' && view.fid === f.id) selectFeature('untracked');
        refresh().catch(() => {});
      },
    },
  ], [dialog, refresh, view, selectFeature]);

  // --- splitter resize ---------------------------------------------------------
  const nudgeRef = useRef<number | null>(null);
  const nudgeTerminalFit = useCallback(() => {
    if (nudgeRef.current) cancelAnimationFrame(nudgeRef.current);
    nudgeRef.current = requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  }, []);
  useEffect(() => () => { if (nudgeRef.current) cancelAnimationFrame(nudgeRef.current); }, []);
  const onTreeResize = useCallback((dx: number) => { setTreeW((w) => { const next = clamp(w + dx, 140, 480); persist(TREE_KEY, next); return next; }); nudgeTerminalFit(); }, [nudgeTerminalFit]);
  const onPanelResize = useCallback((dx: number) => {
    setPanelW((w) => {
      // 95% cover: the drawer can grow until only ~5% of the terminal still peeks. Clamp
      // against the live main-area width so a wide screen can actually reach the overlay.
      const avail = mainWRef.current > 0 ? mainWRef.current - treeWRef.current - SPLITTER_PX : 640;
      const max = Math.max(360, Math.round(avail * 0.95));
      const next = clamp(w - dx, 180, max);
      persist(PANEL_KEY, next);
      return next;
    });
    nudgeTerminalFit();
  }, [nudgeTerminalFit]);

  // §5f — measure the main area so the push-then-overlay decision (below) reflows on any
  // container resize. The Terminal's own ResizeObserver handles the fit() when its host width
  // actually changes; this just feeds the layout math.
  // DEPS: [loading] — the main-area div is NOT mounted during the loading early-return, so a
  // mount-only ([]) effect finds mainAreaRef.current === null, bails, and never re-runs — leaving
  // mainW pegged at 0, which disables the ENTIRE §5f overlay math (panelOverlay needs mainW > 0).
  // Re-running when loading flips to false attaches the observer once the node actually exists.
  useEffect(() => {
    const el = mainAreaRef.current;
    if (!el) return;
    // Prefer the fractional layout width (getBoundingClientRect) over clientWidth, and re-measure
    // across the next two frames: the first post-mount paint can catch the main area mid-settle
    // (fonts/rail/flex), yielding a too-small width that would set the §5f floor too low (the
    // terminal then shrinks past where it should before the drawer takes over). rAF convergence +
    // the ResizeObserver keep mainW pinned to the real width.
    const measure = () => setMainW(Math.round(el.getBoundingClientRect().width));
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    const r1 = requestAnimationFrame(() => { measure(); });
    const r2 = requestAnimationFrame(() => requestAnimationFrame(measure));
    return () => { ro.disconnect(); cancelAnimationFrame(r1); cancelAnimationFrame(r2); };
  }, [loading]);

  // --- render ------------------------------------------------------------------
  if (loading) {
    return <div className="h-full w-full flex"><div className="flex-1"><Loading label="# booting control tower" /></div></div>;
  }

  const showOverlay = view.kind === 'global' || view.kind === 'project';

  // A feature is selected (board overlay) whenever no session is selected and we're on a
  // feature view — ALWAYS land on the board, even for an empty feature (it shows its empty
  // project swimlanes). Selecting a session row switches to that terminal (selection.kind).
  const boardOpen = !showOverlay
    && selection?.kind === 'feature'
    && !!selectedFeature;

  // §5a/§13 panel-scope (PRE-WIRED for P13 — keep the FULL union payload; do NOT simplify to
  // just .kind). Feature/board selected → feature-scoped panel; a session selected →
  // session-scoped. Stamped on the panel region today (data-panel-scope); P13 adds
  // `scope?: PanelScope` to TabbedPanelProps and passes `scope={panelScope}` from App. The
  // `fid`/`id` payload is intentional — P13 reads it to scope the tile content.
  const panelScope: PanelScope = selection?.kind === 'feature'
    ? { kind: 'feature', fid: selection.id }
    : { kind: 'session', id: (selection?.kind === 'session' ? selection.id : activeId) ?? '' };

  // §5f push-then-overlay + corner lock. Settings (P11, wired): `minTerminalCols` is the floor
  // below which the terminal never shrinks; `panelOverlayPastMin` lets the user opt OUT of the
  // overlay (then the panel just stops at the floor as a sibling). The math runs on the MEASURED
  // main-area width so it's resolution-independent.
  const minTerminalCols = railSettings != null ? Math.max(20, Number(railSettings.minTerminalCols ?? 60)) : 60;
  const panelOverlayPastMin = railSettings != null ? (railSettings.panelOverlayPastMin !== false) : true;
  const panelPx = panelCollapsed ? 36 : panelW;
  // Space the terminal column gets when the panel is a flex sibling (two splitters: tree + seam);
  // and the space it gets when the panel OVERLAYS (only the tree splitter remains in flow).
  const siblingTermPx = mainW > 0 ? mainW - treeW - SPLITTER_PX * 2 - panelPx : 0;
  const overlayTermPx = mainW > 0 ? mainW - treeW - SPLITTER_PX : 0;
  // The terminal floor (px), CLAMPED to the width the terminal could ever occupy. A
  // misconfigured `minTerminalCols` (e.g. 1000 → ~8000px, wider than any screen) must not make
  // the floor unreachable — that would peg the column readout (999c) and break the overlay math.
  // Clamped, a huge value simply means "terminal stays full width; the panel is always a drawer".
  const minTerminalPx = overlayTermPx > 0 ? Math.min(widthForCols(minTerminalCols), overlayTermPx) : widthForCols(minTerminalCols);
  // The pinned floor: when locked, the user's pinned width (or the live width at lock time);
  // unlocked, the configured min. The terminal never renders narrower than this.
  const termFloorPx = termLocked && termPinnedPx > 0 ? termPinnedPx : minTerminalPx;
  // Overlay the panel when (a) the user locked the corner, or (b) pushing the panel as a sibling
  // would take the terminal below the floor AND overlay-past-min is enabled. Below the floor with
  // overlay DISABLED, the panel stays a sibling (it just can't push past the floor — clamped).
  const wouldUnderflow = mainW > 0 && siblingTermPx < termFloorPx;
  const panelOverlay = mainW > 0 && (termLocked || (wouldUnderflow && panelOverlayPastMin));
  // The terminal column's actual width. As a sibling it's flex (no explicit width → null).
  // When the panel overlays, the terminal is FROZEN at the floor (locked → the pinned width;
  // unlocked → the min floor) and the drawer floats OVER it — so the sibling→overlay flip is
  // seamless (no reflow: the terminal is already AT the floor when overlay triggers) and the
  // drawer truly slides over a fixed-width terminal. `null` = let flex decide.
  const termColPx: number | null = !panelOverlay
    ? (wouldUnderflow && !panelOverlayPastMin ? termFloorPx : null) // clamp at floor when not overlaying
    : Math.min(termFloorPx, overlayTermPx); // frozen at the floor, but never wider than the space
  // Live column readout for the corner lock (from the actual terminal width when known).
  const liveTermPx = termColPx ?? Math.max(termFloorPx, siblingTermPx);
  const liveCols = colsForWidth(liveTermPx);

  // Toggle the corner lock. Locking PINS the terminal at its current live width (so the panel
  // overlays immediately at exactly today's width); unlocking releases it back to push-then-min.
  // NOTE: a plain function, NOT useCallback — it sits below the `if (loading) return` guard above
  // (it depends on minTerminalPx/liveTermPx, which are computed after the guard). A hook here would
  // make the hook count differ between the loading and loaded renders → React #310 (blank page).
  // It's only an onClick handler, so recreating it per render is harmless. Do not re-memoize it.
  const toggleTermLock = () => {
    setTermLocked((wasLocked) => {
      const next = !wasLocked;
      persist(TERM_LOCK_KEY, next ? 1 : 0);
      if (next) {
        // pin at the current live width (clamped to the min floor).
        const pin = Math.max(minTerminalPx, liveTermPx);
        setTermPinnedPx(pin);
        persist(TERM_PIN_KEY, pin);
      }
      return next;
    });
    nudgeTerminalFit();
  };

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
            onResolveConflicts={navigateToConflicts} onToggleStar={toggleStar} onCloseSession={closeSession}
            refreshSignal={insightsRefresh} />
        );
      case 'memory':
        return <GraphPage />;
      case 'gallery':
        return <GalleryPage features={features} projects={projects} sessions={sessions} />;
      case 'import':
        return <ImportPage features={features} onChanged={() => refresh().catch(() => {})} />;
      case 'settings':
        return <SettingsPage />;
      case 'archived':
        // §9b — Archived view (P14). Self-fetches archived features + un-archive; opening an
        // archived feature routes through selectFeature. Reached via {kind:'global', key:'archived'}.
        return <ArchivedView onOpenFeature={selectFeature} />;
      default:
        return <div className="h-full w-full grid place-items-center font-mono text-text-3 text-sm">{`# ${(view as { key: string }).key}`}</div>;
    }
  };

  // Route a global view key (from the TopBar) — Inbox is a drawer, not an overlay.
  const onGlobalView = (key: GlobalViewKey) => {
    if (key === 'inbox') setNeedsYouOpen((open) => !open);
    else setView({ kind: 'global', key });
  };

  return (
    <div className="h-full w-full flex flex-col overflow-hidden bg-bg-0" data-testid="app-shell">
      {/* TOP BAR (§5a): brand + 6 view-pills left; search → Inbox → settings right. */}
      <TopBar
        view={view}
        onView={onGlobalView}
        onOpenPalette={() => setPaletteOpen(true)}
        inboxCount={needsYouCount}
        onOpenInbox={() => setNeedsYouOpen((open) => !open)}
        onOpenSettings={() => setView({ kind: 'global', key: 'settings' })}
        onAddedRepo={() => { refresh().catch(() => {}); }}
      />

      <div className="flex-1 min-h-0 flex overflow-hidden relative">
        {/* LEFT RAIL (§5a/§5b): feature avatars only + `+`. Renders as a LEFT OVERLAY drawer
            (a fixed-width spacer holds the slot; the rail expands over the content). */}
        <Rail
          features={features}
          sessions={sessions}
          activeFid={selectedFid}
          view={view}
          onSelectFeature={selectFeature}
          onAddFeature={addFeature}
          featureMenu={featureMenu}
          hoverExpand={railSettings != null ? (railSettings.railHoverExpand !== false) : true}
          hoverDelayMs={railSettings != null ? Number(railSettings.railHoverDelayMs ?? 700) : 700}
          expandPinned={railSettings != null ? !!railSettings.railExpandPinned : false}
        />

        <div ref={mainAreaRef} className="flex-1 min-w-0 h-full relative" data-testid="main-area">
          {/* feature shell — ALWAYS mounted so every terminal stays alive. `isolate` makes this an
              own stacking context so an inner z (e.g. the panel-seam handle at z-30 in drawer mode)
              can't paint OVER the global/board overlays (z-20/z-10) that sit at the main-area level. */}
          <div className="absolute inset-0 flex isolate">
            <div style={{ width: treeW }} className="shrink-0 h-full">
              <SessionColumn
                feature={selectedFeature}
                features={features}
                sessions={treeSessions}
                projects={projectNames}
                activeId={activeId}
                onActivate={activate}
                onAddSession={(pseg) => spawnInFeature(pseg)}
                onCloseSession={closeSession}
                onOpenBoard={() => openBoard()}
                onToggleStar={toggleStar}
                onConfigureProjects={() => selectedFeature && setProjectsFeature(selectedFeature)}
                onReaddProject={(pseg) => { if (selectedFeature) fetch(`/api/features/${selectedFeature.id}/repos`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pseg }) }).then(() => refresh().catch(() => {})).catch(() => {}); }}
                rowMenuExtras={statusMenuExtras}
              />
            </div>

            <Splitter onResize={onTreeResize} ariaLabel="Resize session tree" />

            {/* §5f terminal column — flex sibling by default; gets an explicit width when the
                panel overlays (locked → pinned floor; unlocked → fills the space the overlay
                slides over) or is clamped at the min floor when overlay-past-min is OFF. */}
            <div
              style={termColPx != null ? { width: termColPx } : undefined}
              className={(termColPx != null ? 'shrink-0' : 'flex-1') + ' min-w-0 h-full flex flex-col'}
            >
              <SessionMenuBar
                session={activeSession}
                features={features}
                onRenamed={(id, name) => setSessions((prev) => prev.map((s) => s.id === id ? { ...s, name, name_source: 'manual', label: name } : s))}
                onClose={closeSession}
                onChanged={() => refresh().catch(() => {})}
                termLocked={termLocked}
                liveCols={liveCols}
                showLock={!showOverlay && !boardOpen && !!activeSession}
                onToggleLock={toggleTermLock}
              />
              <div className="flex-1 min-h-0 relative">
                <Terminals
                  sessions={sessions}
                  activeId={activeId}
                  features={features}
                  onNewSession={() => spawnInFeature()}
                  liveServer={railSettings != null ? !!railSettings.liveServer : false}
                />

                {/* §5f-iii terminal-width lock moved into the SessionMenuBar (between the live pill
                    and the ⋯ menu) — see <SessionMenuBar showLock …/> above. */}

                {/* open-in-main artifact overlay (over the terminals; terminals stay mounted) */}
                {mainArtifact && <MainArtifactOverlay artifact={mainArtifact} />}

                {/* feature board renders at MAIN-AREA level (full width), not here — see below.
                    (Its root is absolute inset-0; nested in the §5f-constrained terminal column it
                    inherited the terminal's width, so it lived narrow. Hoisted to span rail→edge.) */}

                {!showOverlay && !boardOpen && treeSessions.length === 0 && selectedFeature && (
                  <Empty
                    label="# no session"
                    hint={`No sessions in ${selectedFeature.name} yet.`}
                    actionLabel="+ new session"
                    onAction={() => spawnInFeature()}
                    secondaryLabel="▦ board"
                    onSecondary={() => openBoard()}
                  />
                )}
              </div>
            </div>

            {/* §8 — the right panel is HIDDEN when the feature board is open (the board is
                self-contained: board · memory · notes · artifacts). Drilling into a session
                brings it back, session-scoped. §5f: the seam splitter only exists when the panel
                is a FLEX sibling; in overlay mode the panel floats over the live terminal. */}
            {/* §5f seam — ALWAYS the SAME wrapper element so an in-progress pointer-drag's
                capture survives the sibling↔overlay flip (swapping element TYPES here would
                unmount the Splitter mid-drag and kill the drag exactly as the drawer opens).
                Only its positioning toggles: a flex sibling normally; an absolute handle pinned
                to the drawer's left edge (right: panelPx, z-30 > panel z-10) in overlay. `flex`
                stretches the w-1 Splitter to full height in both modes. */}
            {!boardOpen && (
              <div
                className={'flex ' + (panelOverlay ? 'absolute top-0 bottom-0 z-30' : 'shrink-0')}
                style={panelOverlay ? { right: panelPx } : undefined}
                data-testid="panel-seam"
              >
                <Splitter onResize={onPanelResize} ariaLabel="Resize panel" />
              </div>
            )}
            {!boardOpen && (
              <div
                style={{ width: panelPx }}
                // §6c — this panel is TEXT-DENSE content, so it stays SOLID even as an overlay
                // (glass is only for floating chrome). The seam drop shadow conveys §5f-ii depth.
                className={'h-full ' + (panelOverlay
                  ? 'absolute right-0 top-0 z-10 bg-bg-1 shadow-overlay border-l border-border-1'
                  : 'shrink-0')}
                data-testid="panel-region"
                data-panel-scope={panelScope.kind}
                data-panel-overlay={panelOverlay ? 'true' : 'false'}
              >
                <TabbedPanel session={activeSession} collapsed={panelCollapsed} onToggleCollapse={() => setPanelCollapsed((v) => !v)} scope={panelScope} />
              </div>
            )}
          </div>

          {/* §5a feature board — a FULL main-area overlay (rail→edge), above the feature shell.
              Hoisted out of the terminal column so the §5f terminal width never constrains it; the
              terminals stay mounted behind it (attach-once). Mutually exclusive with showOverlay
              (boardOpen requires !showOverlay), so it never collides with the global overlay. */}
          {boardOpen && selectedFeature && (
            <FeatureBoard feature={selectedFeature} sessions={treeSessions} projects={projectNames}
              onJumpSession={activate} onNewSession={() => spawnInFeature()}
              onAddProject={() => setProjectsFeature(selectedFeature)}
              onClose={() => { if (activeId) setSelection({ kind: 'session', id: activeId }); }} />
          )}

          {/* opaque global/project overlay (rail→edge, below the top bar) */}
          {showOverlay && (
            <div className="absolute inset-0 z-20 bg-bg-0" data-testid={view.kind === 'project' ? 'global-projects' : `global-${view.key}`}>
              {renderOverlay()}
            </div>
          )}

          <Disconnected />
        </div>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        features={features}
        sessions={sessions}
        projects={projects}
        onActivateSession={activate}
        onOpenProjectPseg={(pseg) => setView({ kind: 'project', pseg })}
        onOpenFeature={selectFeature}
        onOpenArtifact={openArtifactById}
        onOpenNote={(relPath) => { setVaultOpenPath(relPath); setView({ kind: 'global', key: 'vault' }); }}
      />

      {/* needs-you drawer — right slide-in, z-40, toggled by the Inbox pill (top bar) */}
      <NeedsYouDrawer
        open={needsYouOpen}
        onClose={() => setNeedsYouOpen(false)}
        onJumpTo={jumpToInboxItem}
        onRetryOp={retryOp}
        refreshSignal={insightsRefresh}
        needsYouSessions={sessions.filter((s) => s.status === 'needs-you')}
        onDismissSession={(id) => setStatusOverride(id, 'idle')}
      />

      {/* §5 — the "+ project" multi-select modal (configure a feature's active project set) */}
      {projectsFeature && (
        <ProjectsModal
          feature={projectsFeature}
          projects={projects}
          sessions={sessions}
          onClose={() => setProjectsFeature(null)}
          onSaved={() => refresh().catch(() => {})}
        />
      )}

      {/* §4 — adhoc spawn project picker (Untracked "+ session"): pick a project or link a new one */}
      {spawnPickerFeature && (
        <ProjectPickerModal
          title={`New session in “${spawnPickerFeature.name}” — which project?`}
          projects={pickerProjects}
          onPick={(path) => doSpawn(spawnPickerFeature, path)}
          onClose={() => setSpawnPickerFeature(null)}
        />
      )}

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
