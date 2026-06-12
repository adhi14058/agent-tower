// The Feature ▸ Session tree for the selected project. Status dots roll UP: a
// feature shows its worst child status (needs-you > working > active > idle > exited).
// Supports + feature / + session, an always-present "Unfiled" feature, a by-tag
// grouping toggle, and drag-to-reorder of sessions with a keyboard/ARIA-equivalent
// (focus a session, Space to pick up, ↑/↓ to move, Space to drop). Reorder
// persists to localStorage and survives reload.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectSummary, SessionStatus, SessionSummary } from '../types';

const STATUS_RANK: Record<string, number> = { 'needs-you': 4, working: 3, active: 2, idle: 1, exited: 0, stopped: 0 };
const STATUS_COLOR: Record<string, string> = {
  'needs-you': 'var(--warn)',
  working: 'var(--warn)',   // amber; pulsing via the dot class below
  active: 'var(--ok)',
  idle: 'var(--text-3)',
  exited: 'var(--err)',
  stopped: '#5a6a8c',  // slate — on-disk, resumable, not running
};

function worstStatus(sessions: SessionSummary[]): SessionStatus {
  let worst: SessionStatus | null = null;
  let rank = -1;
  for (const s of sessions) {
    const r = STATUS_RANK[s.status] ?? -1;
    if (r > rank) { rank = r; worst = s.status; }
  }
  return worst || 'idle';
}

function StatusDot({ status, testid }: { status: string; testid: string }) {
  return (
    <span
      data-testid={testid}
      data-status={status}
      title={status}
      className={'inline-block w-2 h-2 rounded-full shrink-0' + (status === 'working' ? ' animate-pulse' : '')}
      style={{ background: STATUS_COLOR[status] || 'var(--text-3)' }}
    />
  );
}

const orderKey = (projectPath?: string | null) => `fleet.tree.order.${projectPath || 'none'}`;

interface SessionTreeProps {
  project: ProjectSummary | null;
  sessions: SessionSummary[];
  features: string[];
  activeId: string | null;
  onActivate: (id: string) => void;
  onAddFeature?: () => void;
  onAddSession?: (feature: string) => void;
  onCloseSession?: (id: string) => void;
}

interface Group { name: string; sessions: SessionSummary[] }

export default function SessionTree({
  project, sessions, features, activeId,
  onActivate, onAddFeature, onAddSession, onCloseSession,
}: SessionTreeProps) {
  const [byTag, setByTag] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  // Persisted manual session order (array of session ids); applied on top of the
  // server's ordering. Survives reload.
  const [order, setOrder] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem(orderKey(project?.path)) || '[]'); }
    catch { return []; }
  });
  const [grabbedId, setGrabbedId] = useState<string | null>(null);

  useEffect(() => {
    try { setOrder(JSON.parse(localStorage.getItem(orderKey(project?.path)) || '[]')); }
    catch { setOrder([]); }
  }, [project?.path]);

  const persistOrder = (next: string[]) => {
    setOrder(next);
    try { localStorage.setItem(orderKey(project?.path), JSON.stringify(next)); } catch { /* ignore */ }
  };

  // Apply the persisted order to a session list: known ids first (in saved order),
  // then any new sessions in arrival order.
  const applyOrder = (list: SessionSummary[]): SessionSummary[] => {
    const idx = new Map(order.map((id, i) => [id, i]));
    return [...list].sort((a, b) => {
      const ia = idx.has(a.id) ? idx.get(a.id)! : Infinity;
      const ib = idx.has(b.id) ? idx.get(b.id)! : Infinity;
      if (ia !== ib) return ia - ib;
      return 0;
    });
  };

  // Group sessions by feature (always include Unfiled + any server features).
  const groups = useMemo<Group[]>(() => {
    const featNames = Array.from(new Set([...(features || []), 'Unfiled', ...sessions.map((s) => s.feature)]));
    if (byTag) {
      const tagMap = new Map<string, SessionSummary[]>();
      for (const s of sessions) {
        const tags = (s.tags && s.tags.length) ? s.tags : ['untagged'];
        for (const t of tags) {
          if (!tagMap.has(t)) tagMap.set(t, []);
          tagMap.get(t)!.push(s);
        }
      }
      return [...tagMap.entries()].map(([name, ss]) => ({ name, sessions: applyOrder(ss) }));
    }
    return featNames.map((name) => ({
      name,
      sessions: applyOrder(sessions.filter((s) => s.feature === name)),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions, features, byTag, order]);

  // Move a grabbed session up/down within the FLAT visible session order, then
  // persist. (Keyboard equivalent of drag-reorder.)
  const flatOrder = useMemo(() => groups.flatMap((g) => g.sessions.map((s) => s.id)), [groups]);

  const moveSession = (id: string, dir: number) => {
    const cur = flatOrder.indexOf(id);
    const next = cur + dir;
    if (cur === -1 || next < 0 || next >= flatOrder.length) return;
    const arr = [...flatOrder];
    [arr[cur], arr[next]] = [arr[next], arr[cur]];
    persistOrder(arr);
  };

  // Native drag-reorder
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
    if (e.key === ' ' || e.key === 'Spacebar') {
      e.preventDefault();
      setGrabbedId((g) => (g === id ? null : id));
    } else if (grabbedId === id && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      moveSession(id, e.key === 'ArrowUp' ? -1 : 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      onActivate(id);
    }
  };

  const toggleCollapse = (name: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name); else next.add(name);
      return next;
    });
  };

  if (!project) {
    return (
      <div className="h-full flex flex-col bg-bg-1 border-r border-border-1">
        <div className="px-2 py-1.5 text-text-3 text-xs font-mono"># sessions</div>
        <div className="flex-1 grid place-items-center text-text-3 text-xs font-mono px-3 text-center">
          # select a project from the rail
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col bg-bg-1 border-r border-border-1 min-w-0" data-testid="session-tree">
      <div className="flex items-center justify-between px-2 py-1.5 border-b border-border-1">
        <span className="text-text-3 text-xs font-mono truncate"># {project.name}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setByTag((v) => !v)}
            title="Group by tag"
            aria-pressed={byTag}
            data-testid="tree-bytag"
            className={'px-1.5 py-0.5 text-[10px] rounded-sm border font-mono transition-colors ' +
              (byTag ? 'border-accent text-text-1' : 'border-border-2 text-text-2 hover:border-accent')}
          >
            #tag
          </button>
          <button
            type="button"
            onClick={() => onAddFeature && onAddFeature()}
            title="New feature"
            aria-label="New feature"
            data-testid="tree-add-feature"
            className="px-1.5 py-0.5 text-xs rounded-sm border border-border-2 text-text-2 hover:border-accent transition-colors font-mono"
          >
            +feat
          </button>
        </div>
      </div>

      <div role="tree" aria-label="Sessions" className="flex-1 overflow-y-auto py-1 font-mono">
        {groups.map((g) => {
          const isCollapsed = collapsed.has(g.name);
          const rollup = worstStatus(g.sessions);
          return (
            <div key={g.name} role="treeitem" aria-expanded={!isCollapsed} className="select-none">
              <div className="group flex items-center gap-1.5 px-2 py-1 text-xs text-text-2 hover:text-text-1">
                <button
                  type="button"
                  onClick={() => toggleCollapse(g.name)}
                  aria-label={isCollapsed ? `Expand ${g.name}` : `Collapse ${g.name}`}
                  className="w-3 text-text-3 hover:text-text-1"
                >
                  {isCollapsed ? '▸' : '▾'}
                </button>
                {g.sessions.length > 0 && (
                  <StatusDot status={rollup} testid={`feature-dot-${g.name}`} />
                )}
                <span className="truncate flex-1">{g.name}</span>
                <span className="text-text-3 text-[10px]">{g.sessions.length}</span>
                {!byTag && (
                  <button
                    type="button"
                    onClick={() => onAddSession && onAddSession(g.name)}
                    title={`New session in ${g.name}`}
                    aria-label={`New session in ${g.name}`}
                    data-testid={`tree-add-session-${g.name}`}
                    className="opacity-0 group-hover:opacity-100 px-1 rounded-sm border border-border-2 text-text-2 hover:border-accent transition-all"
                  >
                    +
                  </button>
                )}
              </div>

              {!isCollapsed && (
                <ul role="group" className="ml-3 border-l border-border-1">
                  {g.sessions.map((s) => {
                    const isActive = s.id === activeId;
                    const grabbed = grabbedId === s.id;
                    return (
                      <li
                        key={s.id}
                        role="treeitem"
                        aria-selected={isActive}
                        aria-grabbed={grabbed}
                        tabIndex={0}
                        draggable
                        data-testid={`tree-session-${s.id}`}
                        onClick={() => onActivate(s.id)}
                        onKeyDown={(e) => onRowKeyDown(e, s.id)}
                        onDragStart={() => onDragStart(s.id)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={() => onDropOn(s.id)}
                        className={
                          'group flex items-center gap-2 pl-2 pr-1 py-1 text-xs cursor-pointer outline-none ' +
                          'border-l-2 -ml-px transition-colors ' +
                          (isActive ? 'border-accent text-text-1 bg-bg-2' : 'border-transparent text-text-2 hover:text-text-1') +
                          (grabbed ? ' bg-bg-2 ring-1 ring-accent' : '')
                        }
                      >
                        <StatusDot status={s.status} testid={`session-dot-${s.id}`} />
                        <span className="truncate flex-1">{s.name || s.label}</span>
                        {s.tags && s.tags.length > 0 && (
                          <span className="text-text-3 text-[10px] truncate">#{s.tags[0]}</span>
                        )}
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
                      {!byTag && (
                        <button
                          type="button"
                          data-testid={`tree-empty-add-${g.name}`}
                          onClick={() => onAddSession && onAddSession(g.name)}
                          className="px-1 rounded-sm border border-border-2 text-text-2 hover:border-accent transition-colors"
                        >+ session</button>
                      )}
                    </li>
                  )}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
