// §8e — the middle ADAPTIVE TREE for the selected vault scope. One pane handles both
// shapes: it is FLAT when a scope's entries are shallow (preferences/, a session's
// files) and an EXPANDABLE tree when they nest (a session's artifacts/<slug>/…, a
// feature's memory/ + _archive/). A `⌕` filters within the scope.
//
// Rows carry a per-type <FileIcon> (§8f), a READABLE name (§3c — session UUIDs resolve
// to their friendly session name, raw UUID kept as a tooltip), and the existing context
// menu (New file/folder/Rename/Delete) for non-structural rows. Clicking a FILE selects
// it (→ the viewer renders it); clicking a FOLDER selects the folder (→ §3b clears the
// viewer, handled by the parent via onSelectDir). §8a plumbing (`pending.md`, `*.tmp`)
// is hidden by default with a "show system files" toggle.
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import type { VaultEntry, SessionSummary } from '../types';
import type { VaultScope } from './VaultScopeRail';
import FileIcon from './FileIcon';
import { useDialog } from '../hooks/useDialog';
import { useContextMenu } from './ContextMenu';
import type { MenuItem } from './ContextMenu';

// Mirror of the server's isStructural (lib/vault/files-router.js): web.json, any
// meta.json, the scope root dirs, and memory/feature + memory/project are locked
// (no rename/move/delete; locked rows expose only Copy path). digest.md is NOT locked.
const SCOPE_ROOTS = new Set(['features', 'sessions', 'artifacts', 'memory', 'preferences', 'assets']);
function isStructuralClient(rel: string): boolean {
  const parts = String(rel || '').split('/').filter(Boolean);
  const base = parts[parts.length - 1] || '';
  if (rel === 'web.json' || base === 'meta.json') return true;
  if (parts.length === 1 && SCOPE_ROOTS.has(parts[0])) return true;
  if (parts.length === 2 && parts[0] === 'memory' && (parts[1] === 'feature' || parts[1] === 'project')) return true;
  return false;
}

// scope id → on-disk root (vault-rel). MUST match SCOPE_ROOT_MAP in files-router.js.
const SCOPE_ROOT: Record<VaultScope, string> = {
  sessions: 'sessions',
  features: 'features',
  memory: 'memory',
  projects: 'memory/project',
  preferences: 'preferences',
  artifacts: 'artifacts',
  archived: 'archived',   // archived features live at archived/<fid> (sessions folded in via entry.rel)
};

// --- REST helpers -------------------------------------------------------------
async function listScope(scope: VaultScope, system: boolean): Promise<VaultEntry[]> {
  const res = await fetch(`/api/vault/scope/${scope}${system ? '?system=1' : ''}`);
  if (!res.ok) return [];
  const data = await res.json();
  return Array.isArray(data.entries) ? (data.entries as VaultEntry[]) : [];
}
async function listDir(relPath: string, system: boolean): Promise<VaultEntry[]> {
  const res = await fetch(`/api/vault/${relPath}${system ? '?system=1' : ''}`);
  if (!res.ok) return [];
  const data = await res.json();
  return Array.isArray(data.entries) ? (data.entries as VaultEntry[]) : [];
}

// Sort: dirs first, then alpha (stable, locale-aware).
function sortEntries(entries: VaultEntry[]): VaultEntry[] {
  return [...entries].sort((a, b) =>
    a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1);
}

// Shared row context passed down the recursive tree (avoids prop-drilling each callback).
interface TreeCtx {
  scope: VaultScope;
  system: boolean;
  selected: string | null;          // selected FILE rel path
  selectedDir: string;              // selected FOLDER rel path
  filter: string;                   // lowercased ⌕ query
  reloadKey: number;                // bumped to force a children re-fetch
  onSelectFile: (rel: string) => void;
  onSelectDir: (rel: string) => void;
  labelFor: (parentRel: string, name: string, isDir: boolean) => { label: string; title?: string };
  menuFor: (rel: string, isDir: boolean) => MenuItem[];
  onMenu: (e: ReactMouseEvent, items: MenuItem[]) => void;
}

// --- one tree row (folder = expandable; file = leaf) --------------------------
interface NodeProps {
  entry: VaultEntry;
  parentRel: string;     // '' at the scope root
  depth: number;
  ctx: TreeCtx;
}

function TreeNode({ entry, parentRel, depth, ctx }: NodeProps) {
  // `entry.rel` (Archived scope) overrides the derived path so a folded-in archived session
  // resolves to its real sessions/<id> dir rather than archived/<name>.
  const rel = entry.rel ?? (parentRel ? `${parentRel}/${entry.name}` : entry.name);
  const isDir = entry.type === 'dir';
  const [open, setOpen] = useState(false);
  const [children, setChildren] = useState<VaultEntry[] | null>(null);

  const loadChildren = useCallback(() => {
    listDir(rel, ctx.system).then((entries) => setChildren(sortEntries(entries)));
  }, [rel, ctx.system]);

  useEffect(() => {
    if (isDir && open) loadChildren();
  }, [isDir, open, loadChildren, ctx.reloadKey]);

  const { label, title } = ctx.labelFor(parentRel, entry.name, isDir);
  const isSelected = isDir ? ctx.selectedDir === rel : ctx.selected === rel;
  const indent = 6 + depth * 14;

  // ⌕ filter: a node stays if it (or, for a dir, any loaded descendant) matches. We
  // keep it simple — filter on this node's own label; an expanded dir reveals matching
  // children naturally. An empty filter keeps everything.
  const matches = !ctx.filter || label.toLowerCase().includes(ctx.filter) || entry.name.toLowerCase().includes(ctx.filter);

  if (!matches && !isDir) return null;

  const select = () => {
    if (isDir) { setOpen(true); ctx.onSelectDir(rel); }
    else ctx.onSelectFile(rel);
  };

  return (
    <div>
      <div
        role="treeitem"
        aria-selected={isSelected}
        aria-expanded={isDir ? open : undefined}
        tabIndex={0}
        data-testid={isDir ? `vault-folder-${rel}` : `vault-file-${rel}`}
        onClick={select}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(); } }}
        onContextMenu={(e) => { e.stopPropagation(); ctx.onMenu(e, ctx.menuFor(rel, isDir)); }}
        title={title}
        className={
          'group w-full flex items-center gap-1.5 px-1.5 py-0.5 text-left font-mono text-xs rounded-sm cursor-pointer ' +
          'transition-colors border ' +
          (isSelected
            ? 'bg-bg-2 text-text-1 border-accent'
            : 'text-text-2 hover:text-text-1 hover:bg-bg-2/50 border-transparent')
        }
        style={{ paddingLeft: `${indent}px` }}
      >
        {isDir ? (
          <button
            type="button"
            tabIndex={-1}
            aria-label={open ? 'collapse' : 'expand'}
            data-testid={`vault-folder-toggle-${rel}`}
            onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
            className="text-text-3 w-3 shrink-0 leading-none"
          >
            {open ? '▾' : '▸'}
          </button>
        ) : (
          <span className="w-3 shrink-0" />
        )}
        <FileIcon name={entry.name} isDir={isDir} open={open} />
        <span className="truncate">{label}</span>
      </div>
      {isDir && open && children && (
        <div role="group">
          {children.map((c) => (
            <TreeNode key={c.name} entry={c} parentRel={rel} depth={depth + 1} ctx={ctx} />
          ))}
        </div>
      )}
    </div>
  );
}

// --- the tree pane ------------------------------------------------------------
interface VaultTreeProps {
  scope: VaultScope;
  selected: string | null;
  selectedDir: string;
  onSelectFile: (rel: string) => void;
  onSelectDir: (rel: string) => void;
  reloadKey: number;          // bumped by the parent after a mutation / save
  onMutated: () => void;      // tell the parent to re-render (bump reloadKey)
}

export default function VaultTree({
  scope, selected, selectedDir, onSelectFile, onSelectDir, reloadKey, onMutated,
}: VaultTreeProps) {
  const dialog = useDialog();
  const openMenu = useContextMenu();
  const [roots, setRoots] = useState<VaultEntry[] | null>(null);
  const [filter, setFilter] = useState('');
  const [system, setSystem] = useState(false);
  // §3c: UUID→name. /api/sessions returns live ∪ dormant rows (server/routes/sessions.ts),
  // so it is the friendly-name source for sessions/<uuid> entries — no prop-drilling.
  const [sessionNames, setSessionNames] = useState<Map<string, string>>(new Map());
  // Artifact id→title for the Artifacts scope (artifacts are id-keyed on disk; the gallery
  // feed carries id + title). Same idea as §3c for sessions; degrades to the raw id.
  const [artifactNames, setArtifactNames] = useState<Map<string, string>>(new Map());
  // Feature fid→name for the Features scope (a feature's dir stays keyed by its stable fid
  // even after a rename — show the friendly name, keep the fid as a tooltip).
  const [featureNames, setFeatureNames] = useState<Map<string, string>>(new Map());

  const loadRoots = useCallback(() => {
    listScope(scope, system).then((entries) => setRoots(sortEntries(entries)));
  }, [scope, system]);
  useEffect(() => { loadRoots(); }, [loadRoots, reloadKey]);

  // §3c: fetch session names only when the Sessions scope is active (the only scope that
  // renders sessions/<uuid> rows). Refresh on reloadKey so a newly-created session resolves.
  // Failures degrade gracefully — the row then shows the raw UUID.
  useEffect(() => {
    if (scope !== 'sessions') return;
    let alive = true;
    fetch('/api/sessions')
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: SessionSummary[]) => {
        if (!alive) return;
        const m = new Map<string, string>();
        for (const s of Array.isArray(rows) ? rows : []) if (s.id) m.set(s.id, s.name || s.id);
        setSessionNames(m);
      })
      .catch(() => { /* names stay raw — graceful */ });
    return () => { alive = false; };
  }, [scope, reloadKey]);

  // Artifact id→title (only when the Artifacts scope is active).
  useEffect(() => {
    if (scope !== 'artifacts') return;
    let alive = true;
    fetch('/api/artifacts')
      .then((r) => (r.ok ? r.json() : { artifacts: [] }))
      .then((data) => {
        if (!alive) return;
        const m = new Map<string, string>();
        for (const a of Array.isArray(data.artifacts) ? data.artifacts : []) if (a.id) m.set(a.id, a.title || a.slug || a.id);
        setArtifactNames(m);
      })
      .catch(() => { /* names stay raw — graceful */ });
    return () => { alive = false; };
  }, [scope, reloadKey]);

  // Feature fid→name (only when the Features scope is active). Refreshes on reloadKey so a
  // rename (which broadcasts tree → bumps reloadKey) reflects in the vault too.
  useEffect(() => {
    if (scope !== 'features') return;
    let alive = true;
    fetch('/api/features')
      .then((r) => (r.ok ? r.json() : []))
      .then((rows) => {
        if (!alive) return;
        const list = Array.isArray(rows) ? rows : (rows && Array.isArray(rows.features) ? rows.features : []);
        const m = new Map<string, string>();
        for (const f of list) if (f && f.id) m.set(f.id, f.name || f.id);
        setFeatureNames(m);
      })
      .catch(() => { /* names stay raw — graceful */ });
    return () => { alive = false; };
  }, [scope, reloadKey]);

  // §3c readable label: a top-level sessions/<uuid> dir (parent = the `sessions` scope
  // root) resolves to its friendly name, keeping the raw UUID as a tooltip. Everything
  // else shows its on-disk name.
  const labelFor = useCallback((parentRel: string, name: string, isDir: boolean): { label: string; title?: string } => {
    if (isDir && scope === 'sessions' && parentRel === 'sessions') {
      const friendly = sessionNames.get(name);
      if (friendly && friendly !== name) return { label: friendly, title: name };
    }
    if (isDir && scope === 'artifacts' && parentRel === 'artifacts') {
      const friendly = artifactNames.get(name);
      if (friendly && friendly !== name) return { label: friendly, title: name };
    }
    if (isDir && scope === 'features' && parentRel === 'features') {
      const friendly = featureNames.get(name);
      if (friendly && friendly !== name) return { label: friendly, title: name };
    }
    // §8a: when revealed via the system toggle, pending.md gets an explanatory tooltip
    // (it's the per-session memory delta inbox, normal noise — not a bug).
    if (name === 'pending.md') {
      return { label: name, title: 'System file: this session’s memory delta inbox — peer remember() deltas land here and are injected on the next prompt. Normal, not a bug.' };
    }
    return { label: name, title: name.length > 24 ? name : undefined };
  }, [scope, sessionNames, artifactNames, featureNames]);

  // --- mutations (carried from the old VaultPage) -----------------------------
  const reload = useCallback(() => { loadRoots(); onMutated(); }, [loadRoots, onMutated]);

  const moveTo = useCallback(async (src: string, to: string) => {
    if (isStructuralClient(src) || isStructuralClient(to) || to === src) return;
    await fetch(`/api/vault/${src}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to }),
    });
    reload();
  }, [reload]);

  const menuFor = useCallback((rel: string, isDir: boolean): MenuItem[] => {
    const locked = isStructuralClient(rel);
    const base = rel.split('/').pop() || '';
    if (isDir) {
      return [
        { label: 'New file', onClick: async () => {
          const n = await dialog.prompt('File name:', { title: 'New file', default: 'note.md' });
          if (n) { await fetch(`/api/vault/${rel}/${n}`, {
            method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: '' }),
          }); reload(); }
        } },
        { label: 'New folder', onClick: async () => {
          const n = await dialog.prompt('Folder name:', { title: 'New folder' });
          if (n) { await fetch(`/api/vault/${rel}/${n}`, { method: 'POST' }); reload(); }
        } },
        ...(locked ? [] : [
          { label: 'Rename', onClick: async () => {
            const n = await dialog.prompt('New name:', { title: 'Rename', default: base });
            if (n) await moveTo(rel, rel.split('/').slice(0, -1).concat(n).join('/'));
          } },
          { separator: true, label: '' },
          { label: 'Delete', danger: true, onClick: async () => {
            if (await dialog.confirm(`Delete ${rel}?`, { title: 'Delete folder', danger: true, okLabel: 'Delete' })) {
              await fetch(`/api/vault/${rel}`, { method: 'DELETE' }); reload();
            }
          } },
        ] as MenuItem[]),
      ];
    }
    return [
      { label: 'Open', onClick: () => onSelectFile(rel) },
      ...(locked ? [
        { label: 'Copy path', onClick: () => navigator.clipboard?.writeText(rel) },
      ] as MenuItem[] : [
        { label: 'Rename', onClick: async () => {
          const n = await dialog.prompt('New name:', { title: 'Rename', default: base });
          if (n) await moveTo(rel, rel.split('/').slice(0, -1).concat(n).join('/'));
        } },
        { label: 'Delete', danger: true, onClick: async () => {
          if (await dialog.confirm(`Delete ${rel}?`, { title: 'Delete file', danger: true, okLabel: 'Delete' })) {
            await fetch(`/api/vault/${rel}`, { method: 'DELETE' }); reload();
          }
        } },
      ] as MenuItem[]),
    ];
  }, [dialog, moveTo, onSelectFile, reload]);

  const ctx: TreeCtx = useMemo(() => ({
    scope, system, selected, selectedDir, filter: filter.trim().toLowerCase(), reloadKey,
    onSelectFile, onSelectDir, labelFor, menuFor, onMenu: openMenu,
  }), [scope, system, selected, selectedDir, filter, reloadKey, onSelectFile, onSelectDir, labelFor, menuFor, openMenu]);

  const visibleRoots = useMemo(() => {
    if (!roots) return null;
    const q = filter.trim().toLowerCase();
    if (!q) return roots;
    // Keep matching files + all dirs (a dir may hold matches once expanded).
    return roots.filter((e) => e.type === 'dir' || e.name.toLowerCase().includes(q));
  }, [roots, filter]);

  return (
    <div
      data-testid="vault-tree-pane"
      className="w-60 shrink-0 h-full flex flex-col bg-bg-1 border-r border-border-1"
      onContextMenu={(e) => { e.preventDefault(); openMenu(e, menuFor(SCOPE_ROOT[scope], true)); }}
    >
      {/* header: scope label + ⌕ filter + show-system toggle */}
      <div className="px-2.5 py-2 border-b border-border-1 flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <span className="font-mono text-text-3 text-xs truncate"># {scope}</span>
          <button
            type="button"
            data-testid="vault-system-toggle"
            aria-pressed={system}
            onClick={() => setSystem((v) => !v)}
            title="Show system/plumbing files (pending.md, *.tmp)"
            className={
              'px-1.5 py-0.5 rounded-sm border font-mono text-[10px] transition-colors ' +
              (system ? 'border-accent text-accent' : 'border-border-2 text-text-3 hover:text-text-2')
            }
          >
            ⚙ system
          </button>
        </div>
        <div className="flex items-center gap-1.5 px-1.5 py-0.5 rounded-sm border border-border-1 bg-bg-0/40">
          <span className="text-text-3 text-xs" aria-hidden="true">⌕</span>
          <input
            data-testid="vault-tree-filter"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="filter…"
            aria-label={`Filter ${scope}`}
            className="flex-1 min-w-0 bg-transparent outline-none font-mono text-xs text-text-1 placeholder:text-text-3"
          />
        </div>
      </div>

      {/* tree body */}
      <div className="flex-1 overflow-auto py-1.5 px-1" role="tree" aria-label={`${scope} files`} data-testid="vault-tree">
        {visibleRoots == null && <div className="px-2 py-1 text-text-3 text-xs">loading…</div>}
        {visibleRoots != null && visibleRoots.length === 0 && (
          <div className="px-2 py-2 text-text-3 text-xs italic" data-testid="vault-tree-empty">
            {filter.trim() ? 'no matches' : `no ${scope} yet`}
          </div>
        )}
        {visibleRoots?.map((e) => (
          // Root nodes are anchored at the scope's on-disk root, so every row's `rel` is a
          // real vault-rel path (e.g. `sessions/<uuid>`) — drill-down, selection, and
          // mutations all hit the correct path. The key is scope-qualified so a same-named
          // root entry in two scopes (e.g. a `demo` feature vs a `demo` project) doesn't
          // reconcile to the same TreeNode and carry stale open/children across a switch.
          <TreeNode key={`${scope}/${e.rel ?? e.name}`} entry={e} parentRel={SCOPE_ROOT[scope]} depth={0} ctx={ctx} />
        ))}
      </div>
    </div>
  );
}
