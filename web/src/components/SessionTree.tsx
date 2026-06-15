// The Session tree for the SELECTED FEATURE, grouped by PROJECT (a feature spans
// repos). The feature header shows repo chips + "spans N repos · M sessions" and a
// board link. Each project group rolls up its sessions' status; each session row shows
// a status dot, the `<feature>-<n>` name, a project badge, a ⟳ pending-memory glyph,
// a tag chip, and a close-×. DORMANT rows (running:false / status 'inactive'|'error', §2a)
// render dimmed with a "○ <state>" label (a crash keeps its red `error` dot/label, distinct
// from a clean `inactive`); clicking one is focus-or-spawn (never silently dropped). Drag +
// keyboard reorder persists per feature.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Feature, SessionStatus, SessionSummary } from '../types';
import { useContextMenu } from './ContextMenu';
import { useDialog } from '../hooks/useDialog';
import { STATUS_VAR, STATUS_GLOW, STATUS_LABEL, worstStatus } from '../lib/status';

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
      className={'inline-block w-2 h-2 rounded-full shrink-0' + (status === 'working' && !dormant ? ' animate-pulse' : '')}
      style={{ background: STATUS_VAR[status], boxShadow: STATUS_GLOW[status] && !dormant ? `0 0 4px ${STATUS_VAR[status]}` : undefined }}
    />
  );
}

const orderKey = (fid?: string | null) => `tower.tree.order.${fid || 'none'}`;

interface SessionTreeProps {
  feature: Feature | null;
  features?: Feature[];  // optional — wired by orchestrator at merge; used by "Move to feature…" menu
  sessions: SessionSummary[];
  projects: { pseg: string; name: string }[]; // pseg→display-name resolution
  activeId: string | null;
  onActivate: (id: string) => void;
  onAddSession?: (pseg?: string) => void;   // group's pseg, or undefined → pick a project
  onCloseSession?: (id: string) => void;
  onOpenBoard?: () => void;
}

interface Group { pseg: string; name: string; sessions: SessionSummary[] }

export default function SessionTree({
  feature, features, sessions, projects, activeId,
  onActivate, onAddSession, onCloseSession, onOpenBoard,
}: SessionTreeProps) {
  const openMenu = useContextMenu();
  const dialog = useDialog();

  const sessionMenu = (s: SessionSummary) => [
    { label: 'Open', onClick: () => onActivate(s.id) },
    { label: 'Rename', onClick: async () => {
        const name = await dialog.prompt('New name:', { title: 'Rename session', default: s.name || s.label });
        if (name) await fetch(`/api/sessions/${s.id}/rename`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
      } },
    { label: 'Rename with AI', onClick: () => fetch(`/api/sessions/${s.id}/rename-with-ai`, { method: 'POST' }) },
    { label: 'Move to feature…', onClick: async () => {
        const fid = await dialog.pick({ title: 'Move to feature', options: (features ?? []).map((f) => ({ value: f.id, label: f.name })) });
        if (fid) await fetch(`/api/sessions/${s.id}/move`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ feature: fid }) });
      } },
    { label: 'Duplicate', onClick: () => fetch(`/api/sessions/${s.id}/duplicate`, { method: 'POST' }) },
    { label: 'Restart', onClick: () => fetch(`/api/sessions/${s.id}/restart`, { method: 'POST' }) },
    { separator: true, label: '' },
    { label: 'Close', danger: true, onClick: () => onCloseSession && onCloseSession(s.id) },
  ];
  const fid = feature?.id ?? null;
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [order, setOrder] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem(orderKey(fid)) || '[]'); } catch { return []; }
  });
  const [grabbedId, setGrabbedId] = useState<string | null>(null);

  useEffect(() => {
    try { setOrder(JSON.parse(localStorage.getItem(orderKey(fid)) || '[]')); } catch { setOrder([]); }
  }, [fid]);

  const persistOrder = (next: string[]) => {
    setOrder(next);
    try { localStorage.setItem(orderKey(fid), JSON.stringify(next)); } catch { /* ignore */ }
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

  // Group the feature's sessions by project (pseg). Include every pseg the feature
  // touches (feature.projects) so an attached-but-empty repo still shows a group.
  const groups = useMemo<Group[]>(() => {
    const byPseg = new Map<string, SessionSummary[]>();
    for (const s of sessions) {
      if (!byPseg.has(s.project)) byPseg.set(s.project, []);
      byPseg.get(s.project)!.push(s);
    }
    const psegs = Array.from(new Set([...(feature?.projects ?? []), ...byPseg.keys()]));
    return psegs.map((pseg) => ({
      pseg,
      name: nameFor(pseg) || (sessions.find((s) => s.project === pseg)?.projectName ?? pseg),
      sessions: applyOrder(byPseg.get(pseg) ?? []),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions, feature, order, nameFor]);

  const flatOrder = useMemo(() => groups.flatMap((g) => g.sessions.map((s) => s.id)), [groups]);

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

  if (!feature) {
    return (
      <div className="h-full flex flex-col bg-bg-1 border-r border-border-1">
        <div className="px-2 py-1.5 text-text-3 text-xs font-mono"># sessions</div>
        <div className="flex-1 grid place-items-center text-text-3 text-xs font-mono px-3 text-center"># select a feature from the rail</div>
      </div>
    );
  }

  const repoCount = new Set([...(feature.projects ?? []), ...sessions.map((s) => s.project)]).size;

  return (
    <div className="h-full flex flex-col bg-bg-1 border-r border-border-1 min-w-0" data-testid="session-tree" data-fid={feature.id}>
      {/* feature header */}
      <div className="px-2 py-1.5 border-b border-border-1 flex flex-col gap-1">
        <div className="flex items-center justify-between gap-1">
          <span className="text-text-1 text-xs font-mono truncate" data-testid="tree-feature-name"># {feature.name}</span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onOpenBoard}
              title="Feature board"
              aria-label="Feature board"
              data-testid="tree-open-board"
              className="px-1.5 py-0.5 text-[10px] rounded-sm border border-border-2 text-text-2 hover:border-accent transition-colors font-mono"
            >
              ▦ board
            </button>
            <button
              type="button"
              onClick={() => onAddSession && onAddSession()}
              title="New session"
              aria-label="New session"
              data-testid="tree-add-session"
              className="px-1.5 py-0.5 text-xs rounded-sm border border-border-2 text-text-2 hover:border-accent transition-colors font-mono"
            >
              + session
            </button>
          </div>
        </div>
        <div className="text-text-3 text-[10px] font-mono" data-testid="tree-feature-spans">
          spans {repoCount} repo{repoCount === 1 ? '' : 's'} · {sessions.length} session{sessions.length === 1 ? '' : 's'}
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
        {groups.map((g) => {
          const isCollapsed = collapsed.has(g.pseg);
          const rollup = worstStatus(g.sessions);
          return (
            <div key={g.pseg} role="treeitem" aria-expanded={!isCollapsed} className="select-none">
              <div className="group flex items-center gap-1.5 px-2 py-1 text-xs text-text-2 hover:text-text-1">
                <button type="button" onClick={() => toggleCollapse(g.pseg)} aria-label={isCollapsed ? `Expand ${g.name}` : `Collapse ${g.name}`} className="w-3 text-text-3 hover:text-text-1">
                  {isCollapsed ? '▸' : '▾'}
                </button>
                {g.sessions.length > 0 && <StatusDot status={rollup} testid={`project-dot-${g.pseg}`} />}
                <span className="truncate flex-1" title={g.pseg}># {g.name}</span>
                <span className="text-text-3 text-[10px]">{g.sessions.length}</span>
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
              </div>

              {!isCollapsed && (
                <ul role="group" className="ml-3 border-l border-border-1">
                  {g.sessions.map((s) => {
                    const isActive = s.id === activeId;
                    const grabbed = grabbedId === s.id;
                    const dormant = isDormant(s);
                    return (
                      <li
                        key={s.id}
                        role="treeitem"
                        aria-selected={isActive}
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
                          'group flex items-center gap-2 pl-2 pr-1 py-1 text-xs cursor-pointer outline-none border-l-2 -ml-px transition-colors '
                          + (isActive ? 'border-accent text-text-1 bg-bg-2' : 'border-transparent ' + (dormant ? 'text-text-3' : 'text-text-2 hover:text-text-1'))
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
                  })}
                  {g.sessions.length === 0 && (
                    <li className="pl-3 py-1 text-[10px] text-text-3 flex items-center gap-2">
                      <span># empty</span>
                      <button
                        type="button"
                        data-testid={`tree-empty-add-${g.pseg}`}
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
        {groups.length === 0 && (
          <div className="px-3 py-2 text-text-3 text-[11px] italic flex flex-col gap-1.5">
            <span># no sessions in this feature</span>
            <button
              type="button"
              data-testid="tree-empty-add"
              onClick={() => onAddSession && onAddSession()}
              className="self-start px-2 py-1 rounded-sm border border-border-2 text-text-2 hover:border-accent transition-colors"
            >+ session</button>
          </div>
        )}
      </div>
    </div>
  );
}
