// The Session column for the SELECTED FEATURE (v6 §5a, mock B refined). Replaces the
// old SessionTree's role in the shell. Structure, top → bottom:
//   • feature-name HEADER — clicking it OPENS THE BOARD (the "return to board" link;
//     testid `tree-open-board` preserved so gallery/feature-board specs stay green).
//     A `⌕` filter (filters sessions within the feature) + a header `+` that spawns into
//     the MOST-RECENTLY-USED project (the picker only appears when the feature has 0 repos).
//   • a ★ STARRED cluster pinned on top (across all project groups).
//   • collapsible PROJECT GROUPS, each ending in a `+ session` that spawns with THAT
//     project as cwd (one click, no folder prompt — §2d).
// 6-state status dots (lib/status.ts), star toggle per row (§5c), drag/keyboard reorder
// (persisted per feature in `tower.tree.order.<fid>`), dormant rows dimmed inline.
//
// The board/session "toggle" buttons are GONE — selection is the model (App owns it):
// a feature is selected → board overlay; a session row click → that terminal (onActivate,
// which only setActiveId — never re-attaches; attach-once invariant).
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Feature, SessionStatus, SessionSummary } from '../types';
import { useContextMenu } from './ContextMenu';
import type { MenuItem } from './ContextMenu';
import { useDialog } from '../hooks/useDialog';
import { STATUS_VAR, STATUS_GLOW, STATUS_LABEL, worstStatus } from '../lib/status';
import { isProjectDisabled } from '../lib/projectState';

// A row is DORMANT (no live PTY) when the server says so: not running, or one of the
// two no-PTY states (inactive / error). `error` keeps its own (red) dot so a crash is
// distinct at a glance — it is NOT folded into the neutral dormant color.
function isDormant(s: SessionSummary): boolean {
  return s.running === false || s.status === 'inactive' || s.status === 'error';
}

function StatusDot({ status, dormant, testid }: { status: SessionStatus; dormant?: boolean; testid: string }) {
  return (
    <span
      data-testid={testid}
      data-status={dormant ? 'dormant' : status}
      title={dormant ? STATUS_LABEL[status] : status}
      // §6d — working pulses (status-pulse is disabled under prefers-reduced-motion, §6e);
      // glow is 0 0 8px on the glowing states (needs-you/working/new/error), flat otherwise.
      className={'inline-block w-2 h-2 rounded-full shrink-0' + (status === 'working' && !dormant ? ' status-pulse' : '')}
      style={{ background: STATUS_VAR[status], boxShadow: STATUS_GLOW[status] && !dormant ? `0 0 8px ${STATUS_VAR[status]}` : undefined }}
    />
  );
}

const orderKey = (fid?: string | null) => `tower.tree.order.${fid || 'none'}`;

export interface SessionColumnProps {
  feature: Feature | null;
  features?: Feature[];                          // for "Move to feature…" menu
  sessions: SessionSummary[];
  projects: { pseg: string; name: string }[];    // pseg→display-name resolution
  activeId: string | null;
  /** Spawn into a project group (its pseg), or omit → spawn into the MRU/0-repo-picker. */
  onAddSession?: (pseg?: string) => void;
  onActivate: (id: string) => void;
  onCloseSession?: (id: string) => void;
  /** Click the feature-name header / "return to board" → open the board overlay. */
  onOpenBoard?: () => void;
  /** Star toggle (§5c) — POST /api/sessions/:id/star {value}. */
  onToggleStar?: (id: string, value: boolean) => void;
  /** §5 — open the "+ project" multi-select modal for this feature (regular features only). */
  onConfigureProjects?: () => void;
  /** §7 — re-activate a disabled project (re-pin it) from its disabled lane. */
  onReaddProject?: (pseg: string) => void;
  /** Extra row context-menu items injected by App (§2e state-gated status actions). */
  rowMenuExtras?: (s: SessionSummary) => MenuItem[];
}

interface Group { pseg: string; name: string; sessions: SessionSummary[] }

// Star glyph (filled = starred). Inline so no icon dep.
function Star({ on }: { on: boolean }) {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden
      fill={on ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
      <path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14l-5-4.87 6.91-1.01z" />
    </svg>
  );
}

export default function SessionColumn({
  feature, features, sessions, projects, activeId,
  onAddSession, onActivate, onCloseSession, onOpenBoard, onToggleStar,
  onConfigureProjects, onReaddProject, rowMenuExtras,
}: SessionColumnProps) {
  const openMenu = useContextMenu();
  const dialog = useDialog();
  const fid = feature?.id ?? null;
  const isUntracked = feature?.id === 'untracked';
  // Inline feature rename (§3) — the ✎ next to the name. Propagates everywhere via the rename
  // route's `tree` broadcast (App refetches features; every name display re-resolves by fid).
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const commitRename = async () => {
    setRenaming(false);
    const name = renameDraft.trim();
    if (!feature || !name || name === feature.name) return;
    try { await fetch(`/api/features/${feature.id}/rename`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) }); }
    catch { /* the tree broadcast reconciles */ }
  };

  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [filter, setFilter] = useState('');
  const [order, setOrder] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem(orderKey(fid)) || '[]'); } catch { return []; }
  });
  const [grabbedId, setGrabbedId] = useState<string | null>(null);

  useEffect(() => {
    try { setOrder(JSON.parse(localStorage.getItem(orderKey(fid)) || '[]')); } catch { setOrder([]); }
    setFilter('');
    setGrabbedId(null);   // a stale grabbed id from the previous feature must not carry over
  }, [fid]);

  // Persist a reorder. `next` only carries the CURRENTLY-VISIBLE ids (a filter scopes them),
  // so we MERGE it into the existing saved order instead of overwriting — otherwise a reorder
  // while filtering would silently drop filtered-out sessions from the saved order. The
  // visible ids are repositioned in place; any saved id NOT in `next` keeps its slot relative
  // to the surrounding visible ids.
  const persistOrder = (next: string[]) => {
    const nextSet = new Set(next);
    const prev = order;
    const merged: string[] = [];
    let cursor = 0;
    for (const id of prev) {
      if (nextSet.has(id)) {
        // pour in the visible ids in their new relative order at the first visible slot
        while (cursor < next.length) merged.push(next[cursor++]);
      } else {
        merged.push(id);   // a not-currently-visible id keeps its position
      }
    }
    while (cursor < next.length) merged.push(next[cursor++]);   // visible ids new to `order`
    // de-dupe defensively (an id could appear in both prev and next)
    const seen = new Set<string>();
    const final = merged.filter((id) => (seen.has(id) ? false : (seen.add(id), true)));
    setOrder(final);
    try { localStorage.setItem(orderKey(fid), JSON.stringify(final)); } catch { /* ignore */ }
  };

  const applyOrder = (list: SessionSummary[]): SessionSummary[] => {
    const idx = new Map(order.map((id, i) => [id, i]));
    return [...list].sort((a, b) => {
      const ia = idx.has(a.id) ? idx.get(a.id)! : Infinity;
      const ib = idx.has(b.id) ? idx.get(b.id)! : Infinity;
      return ia - ib;
    });
  };

  const nameFor = useMemo(() => {
    const m = new Map(projects.map((p) => [p.pseg, p.name]));
    return (pseg: string) => m.get(pseg) || pseg;
  }, [projects]);

  // Filter sessions within the feature (by name/label/project) before grouping.
  const matches = (s: SessionSummary) => {
    const q = filter.trim().toLowerCase();
    if (!q) return true;
    return (s.name || s.label || '').toLowerCase().includes(q)
      || nameFor(s.project).toLowerCase().includes(q)
      || (s.tags || []).some((t) => t.toLowerCase().includes(q));
  };
  const visible = useMemo(() => sessions.filter(matches), [sessions, filter, nameFor]);

  // Starred sessions float to the ★ cluster (across all groups), in saved order.
  const starred = useMemo(() => applyOrder(visible.filter((s) => s.starred)), [visible, order]);

  // Group the (visible, non-starred) sessions by project (pseg). Include every pseg the
  // feature touches (feature.projects) so an attached-but-empty repo still shows a group.
  const groups = useMemo<Group[]>(() => {
    const byPseg = new Map<string, SessionSummary[]>();
    for (const s of visible) {
      if (s.starred) continue;
      if (!byPseg.has(s.project)) byPseg.set(s.project, []);
      byPseg.get(s.project)!.push(s);
    }
    const psegs = Array.from(new Set([...(feature?.projects ?? []), ...byPseg.keys()]));
    return psegs.map((pseg) => ({
      pseg,
      name: nameFor(pseg) || (visible.find((s) => s.project === pseg)?.projectName ?? pseg),
      sessions: applyOrder(byPseg.get(pseg) ?? []),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, feature, order, nameFor]);

  // The most-recently-used project (by lastActive) — the header `+` default (§2d). Falls
  // back to the feature's first pinned repo, then any group with a path.
  const mruPseg = useMemo<string | undefined>(() => {
    let best: { pseg: string; at: number } | null = null;
    for (const s of sessions) {
      const at = s.lastActive ?? 0;
      if (!best || at > best.at) best = { pseg: s.project, at };
    }
    if (best) return best.pseg;
    return feature?.projects?.[0];
  }, [sessions, feature]);

  // Flat order across the ★ cluster then groups (for drag/keyboard reorder).
  const flatOrder = useMemo(
    () => [...starred.map((s) => s.id), ...groups.flatMap((g) => g.sessions.map((s) => s.id))],
    [starred, groups],
  );

  const moveSession = (id: string, dir: number) => {
    const cur = flatOrder.indexOf(id);
    const next = cur + dir;
    if (cur === -1 || next < 0 || next >= flatOrder.length) return;
    const arr = [...flatOrder];
    [arr[cur], arr[next]] = [arr[next], arr[cur]];
    persistOrder(arr);
  };

  const dragId = useRef<string | null>(null);
  const onDragStart = (id: string) => { dragId.current = id; };
  const onDropOn = (targetId: string) => {
    const src = dragId.current;
    dragId.current = null;
    if (!src || src === targetId) return;
    const arr = flatOrder.filter((x) => x !== src);
    const at = arr.indexOf(targetId);
    arr.splice(at < 0 ? arr.length : at, 0, src);
    persistOrder(arr);
  };

  const onRowKeyDown = (e: React.KeyboardEvent<HTMLLIElement>, id: string) => {
    if (e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); setGrabbedId((g) => (g === id ? null : id)); }
    else if (grabbedId === id && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); moveSession(id, e.key === 'ArrowUp' ? -1 : 1); }
    else if (e.key === 'Enter') { e.preventDefault(); onActivate(id); }
  };

  const toggleCollapse = (key: string) => {
    setCollapsed((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  };

  // The standardized session-row context menu (§5e). App injects the §2e state-gated
  // status options + lifecycle via `rowMenuExtras`; the rest of the vocabulary is here.
  const sessionMenu = (s: SessionSummary): MenuItem[] => {
    const items: MenuItem[] = [
      { label: 'Open', onClick: () => onActivate(s.id) },
      { label: s.starred ? 'Unstar' : 'Star', onClick: () => onToggleStar && onToggleStar(s.id, !s.starred) },
    ];
    const extras = rowMenuExtras ? rowMenuExtras(s) : [];
    if (extras.length) items.push({ separator: true, label: '' }, ...extras);
    items.push(
      { separator: true, label: '' },
      { label: 'Move to feature…', onClick: async () => {
          const target = await dialog.pick({ title: 'Move to feature', options: (features ?? []).map((f) => ({ value: f.id, label: f.name })) });
          if (target) await fetch(`/api/sessions/${s.id}/move`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ feature: target }) });
        } },
      { label: 'Rename', onClick: async () => {
          const name = await dialog.prompt('New name:', { title: 'Rename session', default: s.name || s.label });
          if (name) await fetch(`/api/sessions/${s.id}/rename`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
        } },
      { label: 'Rename with AI', onClick: () => fetch(`/api/sessions/${s.id}/rename-with-ai`, { method: 'POST' }) },
      { label: 'Duplicate', onClick: () => fetch(`/api/sessions/${s.id}/duplicate`, { method: 'POST' }) },
      { label: 'Restart', onClick: () => fetch(`/api/sessions/${s.id}/restart`, { method: 'POST' }) },
      { separator: true, label: '' },
      { label: 'Close', danger: true, onClick: () => onCloseSession && onCloseSession(s.id) },
    );
    return items;
  };

  if (!feature) {
    return (
      <div className="h-full flex flex-col bg-bg-1 border-r border-border-1" data-testid="session-tree">
        <div className="px-2 py-1.5 text-text-3 text-xs font-mono"># sessions</div>
        <div className="flex-1 grid place-items-center text-text-3 text-xs font-mono px-3 text-center"># select a feature from the rail</div>
      </div>
    );
  }

  // Lanes = active (pinned) projects ∪ projects a session lives in. A lane not in the active set
  // is DISABLED (its project was removed via the modal; sessions stay, view-only).
  const laneProjects = [...new Set([...(feature.projects ?? []), ...sessions.map((s) => s.project)])];
  const activeCount = (feature.projects ?? []).filter((p) => laneProjects.includes(p)).length;
  const disabledCount = laneProjects.filter((p) => isProjectDisabled(feature, p)).length;

  // A single session row (shared by the ★ cluster + project groups).
  const renderRow = (s: SessionSummary) => {
    const active = s.id === activeId;
    const grabbed = grabbedId === s.id;
    const dormant = isDormant(s);
    return (
      <li
        key={s.id}
        role="treeitem"
        aria-selected={active}
        aria-grabbed={grabbed}
        tabIndex={0}
        draggable
        data-testid={`tree-session-${s.id}`}
        data-dormant={dormant ? 'true' : 'false'}
        onClick={() => onActivate(s.id)}
        onKeyDown={(e) => onRowKeyDown(e, s.id)}
        onDragStart={() => onDragStart(s.id)}
        onDragOver={(e) => e.preventDefault()}
        onDrop={() => onDropOn(s.id)}
        onContextMenu={(e) => openMenu(e, sessionMenu(s))}
        className={
          // §6b — the ACTIVE row uses the tinted gradient + inset 3px accent bar (.active-row);
          // the border-l-2 transparent keeps the geometry consistent with inactive rows.
          'group flex items-center gap-2 pl-2 pr-1 py-1 text-xs cursor-pointer outline-none border-l-2 -ml-px transition-colors '
          + (active ? 'border-transparent text-text-1 active-row' : 'border-transparent ' + (dormant ? 'text-text-3' : 'text-text-2 hover:text-text-1'))
          + (grabbed ? ' bg-bg-2 ring-1 ring-accent' : '')
        }
      >
        <StatusDot status={s.status} dormant={dormant} testid={`session-dot-${s.id}`} />
        <span className={'truncate flex-1 ' + (dormant ? 'italic' : '')}>{s.name || s.label}</span>
        {dormant && (
          <span
            className={'text-[9px] shrink-0 ' + (s.status === 'error' ? 'text-err' : 'text-text-3')}
            data-testid={`session-dormant-${s.id}`}
          >
            ○ {STATUS_LABEL[s.status]}
          </span>
        )}
        {s.pendingMemory && (
          <span className="text-accent text-[10px] shrink-0 animate-pulse" data-testid={`session-pending-${s.id}`} title={`${s.pendingCount ?? ''} memory updates inject next turn`}>⟳</span>
        )}
        {s.tags && s.tags.length > 0 && <span className="text-text-3 text-[10px] truncate">#{s.tags[0]}</span>}
        {/* star toggle (§5c) — always shown when starred, on hover otherwise */}
        <button
          type="button"
          data-testid={`session-star-${s.id}`}
          aria-label={s.starred ? `Unstar ${s.name || s.label}` : `Star ${s.name || s.label}`}
          aria-pressed={!!s.starred}
          onClick={(e) => { e.stopPropagation(); onToggleStar && onToggleStar(s.id, !s.starred); }}
          className={'shrink-0 px-0.5 transition-all ' + (s.starred ? 'text-accent' : 'opacity-0 group-hover:opacity-100 text-text-3 hover:text-accent')}
        >
          <Star on={!!s.starred} />
        </button>
        <button
          type="button"
          title="Close session"
          aria-label={`Close ${s.name || s.label}`}
          onClick={(e) => { e.stopPropagation(); onCloseSession && onCloseSession(s.id); }}
          className="opacity-0 group-hover:opacity-100 px-1 text-text-3 hover:text-err transition-all"
        >
          ×
        </button>
      </li>
    );
  };

  return (
    <div className="h-full flex flex-col bg-bg-1 border-r border-border-1 min-w-0" data-testid="session-tree" data-fid={feature.id}>
      {/* feature header — the feature NAME is the "return to board" link (no board button) */}
      <div className="px-2 py-1.5 border-b border-border-1 flex flex-col gap-1">
        <div className="flex items-center justify-between gap-1">
          {renaming ? (
            <input
              autoFocus
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => { if (e.key === 'Enter') commitRename(); else if (e.key === 'Escape') setRenaming(false); }}
              data-testid="tree-feature-rename"
              aria-label="Rename feature"
              className="flex-1 min-w-0 bg-bg-0 border border-accent rounded-sm px-1.5 py-0.5 text-text-1 text-xs font-mono outline-none"
            />
          ) : (
            <div className="flex items-center gap-1 min-w-0 flex-1">
              <button
                type="button"
                onClick={onOpenBoard}
                title="Open feature board"
                aria-label={`Open ${feature.name} board`}
                data-testid="tree-open-board"
                className="text-text-1 text-xs font-mono truncate text-left hover:text-accent transition-colors min-w-0"
              >
                <span data-testid="tree-feature-name"># {feature.name}</span>
              </button>
              {!isUntracked && (
                <button
                  type="button"
                  onClick={() => { setRenameDraft(feature.name); setRenaming(true); }}
                  title="Rename feature"
                  aria-label="Rename feature"
                  data-testid="tree-feature-edit"
                  className="shrink-0 px-0.5 text-text-3 hover:text-accent transition-colors"
                >✎</button>
              )}
            </div>
          )}
          <div className="flex items-center gap-1 shrink-0">
            {isUntracked ? (
              // Untracked is adhoc: a top "+ session" picks a project then spawns (§4).
              <button
                type="button"
                onClick={() => onAddSession && onAddSession(undefined)}
                title="New adhoc session — pick a project"
                aria-label="New session"
                data-testid="tree-add-session"
                className="px-1.5 py-0.5 text-xs rounded-sm border border-border-2 text-text-2 hover:border-accent transition-colors font-mono"
              >+ session</button>
            ) : (
              // Regular features configure a project SET (§3); sessions are added per-group below.
              <button
                type="button"
                onClick={() => onConfigureProjects && onConfigureProjects()}
                title="Configure this feature's projects"
                aria-label="Configure projects"
                data-testid="tree-add-project"
                className="px-1.5 py-0.5 text-xs rounded-sm border border-accent/60 text-accent hover:border-accent transition-colors font-mono"
              >+ project</button>
            )}
          </div>
        </div>
        <div className="text-text-3 text-[10px] font-mono" data-testid="tree-feature-spans">
          {isUntracked
            ? `${laneProjects.length} project${laneProjects.length === 1 ? '' : 's'} · ${sessions.length} session${sessions.length === 1 ? '' : 's'}`
            : `${activeCount} project${activeCount === 1 ? '' : 's'}${disabledCount ? ` · ${disabledCount} disabled` : ''} · ${sessions.length} session${sessions.length === 1 ? '' : 's'}`}
        </div>
        {/* ⌕ filter within the feature */}
        <div className="flex items-center gap-1.5 px-1.5 py-0.5 rounded-sm border border-border-2 bg-bg-0">
          <span className="text-text-3 text-[11px]" aria-hidden>⌕</span>
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="filter sessions"
            data-testid="tree-filter"
            aria-label="Filter sessions in this feature"
            className="flex-1 min-w-0 bg-transparent text-text-1 text-[11px] font-mono outline-none placeholder:text-text-3"
          />
          {filter && (
            <button type="button" onClick={() => setFilter('')} aria-label="Clear filter" className="text-text-3 hover:text-text-1 text-[11px]">×</button>
          )}
        </div>
        {(feature.projects ?? []).length > 0 && (
          <div className="flex flex-wrap gap-1" data-testid="tree-feature-chips">
            {feature.projects.map((pseg) => (
              <span key={pseg} className="px-1.5 py-0.5 rounded-pill border border-border-2 text-text-2 text-[10px] font-mono truncate max-w-[110px]" title={pseg}>
                {nameFor(pseg)}
              </span>
            ))}
          </div>
        )}
      </div>

      <div role="tree" aria-label="Sessions" className="flex-1 overflow-y-auto py-1 font-mono">
        {/* ★ Starred cluster — pinned atop the project groups */}
        {starred.length > 0 && (
          <div role="treeitem" aria-expanded className="select-none" data-testid="tree-starred">
            <div className="flex items-center gap-1.5 px-2 py-1 text-xs text-accent">
              <span className="w-3 text-center" aria-hidden>★</span>
              <span className="truncate flex-1"># starred</span>
              <span className="text-text-3 text-[10px]">{starred.length}</span>
            </div>
            <ul role="group" className="ml-3 border-l border-accent/30">
              {starred.map(renderRow)}
            </ul>
          </div>
        )}

        {groups.map((g) => {
          const isCollapsed = collapsed.has(g.pseg);
          const rollup = worstStatus(g.sessions);
          // §7 — a lane is DISABLED when its project was removed from the feature's active set
          // but sessions still live there. The lane + sessions stay (view-only); no new session.
          const disabled = isProjectDisabled(feature, g.pseg);
          return (
            <div key={g.pseg} role="treeitem" aria-expanded={!isCollapsed} className="select-none" data-disabled={disabled ? 'true' : 'false'}>
              <div className={'group flex items-center gap-1.5 px-2 py-1 text-xs ' + (disabled ? 'text-text-3' : 'text-text-2 hover:text-text-1')}>
                <button type="button" onClick={() => toggleCollapse(g.pseg)} aria-label={isCollapsed ? `Expand ${g.name}` : `Collapse ${g.name}`} className="w-3 text-text-3 hover:text-text-1">
                  {isCollapsed ? '▸' : '▾'}
                </button>
                {g.sessions.length > 0 && <StatusDot status={rollup} testid={`project-dot-${g.pseg}`} />}
                <span className={'truncate flex-1 ' + (disabled ? 'line-through' : '')} title={g.pseg}># {g.name}</span>
                {disabled && <span className="text-[8px] text-text-3 border border-border-2 rounded-pill px-1.5 shrink-0" data-testid={`tree-project-disabled-${g.pseg}`}>disabled</span>}
                <span className="text-text-3 text-[10px]">{g.sessions.length}</span>
                {!disabled && (
                  <button
                    type="button"
                    onClick={() => onAddSession && onAddSession(g.pseg)}
                    title={`New session in ${g.name}`}
                    aria-label={`New session in ${g.name}`}
                    data-testid={`tree-add-session-${g.pseg}`}
                    className="opacity-0 group-hover:opacity-100 px-1 rounded-sm border border-border-2 text-text-2 hover:border-accent transition-all"
                  >
                    +
                  </button>
                )}
              </div>

              {!isCollapsed && (
                <ul role="group" className="ml-3 border-l border-border-1">
                  {g.sessions.map(renderRow)}
                  {disabled ? (
                    // removed project: no new sessions; offer to re-add (re-pin) it.
                    <li className="pl-3 py-1 text-[10px] flex items-center gap-2.5">
                      <span className="text-text-3 line-through" data-testid={`tree-group-disabled-add-${g.pseg}`}>+ session</span>
                      <button type="button" data-testid={`tree-readd-${g.pseg}`} onClick={() => onReaddProject && onReaddProject(g.pseg)} className="text-accent hover:underline">↻ re-add project</button>
                    </li>
                  ) : (
                    // every active group ends in a `+ session` that spawns into THIS project
                    <li className="pl-3 py-1 text-[10px] text-text-3 flex items-center gap-2">
                      {g.sessions.length === 0 && <span># empty</span>}
                      <button
                        type="button"
                        data-testid={g.sessions.length === 0 ? `tree-empty-add-${g.pseg}` : `tree-group-add-${g.pseg}`}
                        onClick={() => onAddSession && onAddSession(g.pseg)}
                        className="px-1 rounded-sm border border-border-2 text-text-2 hover:border-accent transition-colors"
                      >+ session</button>
                    </li>
                  )}
                </ul>
              )}
            </div>
          );
        })}
        {groups.length === 0 && starred.length === 0 && (
          <div className="px-3 py-2 text-text-3 text-[11px] italic flex flex-col gap-1.5">
            <span>{filter ? '# no matching sessions' : '# no sessions in this feature'}</span>
            <button
              type="button"
              data-testid="tree-empty-add"
              onClick={() => onAddSession && onAddSession(mruPseg)}
              className="self-start px-2 py-1 rounded-sm border border-border-2 text-text-2 hover:border-accent transition-colors"
            >+ session</button>
          </div>
        )}
      </div>
    </div>
  );
}
