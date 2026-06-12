// The session menu bar above the terminal: editable title (✎ / double-click / F2),
// a project ▸ feature breadcrumb, a live/reconnecting pill driven by the socket,
// and a ⋯ overflow menu wired to the Task-4 REST routes (rename / duplicate /
// restart / add-dir / close / reveal vault). Every control is 1px-bordered, mono,
// accent-on-hover (no filled buttons).
import { useEffect, useRef, useState } from 'react';
import { useFleetSocket } from '../hooks/useFleetSocket';
import { useDialog } from '../hooks/useDialog';
import type { SessionSummary } from '../types';

async function post(path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(await res.text());
  return res.status === 204 ? null : res.json();
}

type MenuAction = 'rename' | 'duplicate' | 'restart' | 'add-dir' | 'reveal' | 'move' | 'close';

interface SessionMenuBarProps {
  session: SessionSummary | null;
  onRenamed?: (id: string, name: string) => void;
  onClose?: (id: string) => void;
  onChanged?: () => void;
}

export default function SessionMenuBar({ session, onRenamed, onClose, onChanged }: SessionMenuBarProps) {
  const dialog = useDialog();
  const { status } = useFleetSocket();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const title = session ? (session.name || session.label) : '';

  function startEdit() {
    setDraft(title);
    setEditing(true);
    setTimeout(() => inputRef.current?.select(), 0);
  }

  useEffect(() => {
    const onDocKey = (e: KeyboardEvent) => {
      if (e.key === 'F2' && session && !editing) { startEdit(); }
      else if (e.key === 'Escape' && menuOpen) { setMenuOpen(false); }
    };
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('keydown', onDocKey);
    document.addEventListener('mousedown', onDocClick);
    return () => { document.removeEventListener('keydown', onDocKey); document.removeEventListener('mousedown', onDocClick); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, editing, menuOpen]);

  if (!session) {
    return (
      <div className="flex items-center justify-between px-3 h-9 bg-bg-1 border-b border-border-1 font-mono text-xs text-text-3">
        <span># no session</span>
      </div>
    );
  }

  async function commitEdit() {
    setEditing(false);
    const name = draft.trim();
    if (!name || name === title || !session) return;
    try {
      await post(`/api/sessions/${session.id}/rename`, { name });
      onRenamed && onRenamed(session.id, name);
    } catch { /* the renamed WS broadcast will reconcile; ignore */ }
  }

  async function action(kind: MenuAction) {
    setMenuOpen(false);
    if (!session) return;
    try {
      if (kind === 'rename') { startEdit(); return; }
      if (kind === 'duplicate') { await post(`/api/sessions/${session.id}/duplicate`); }
      else if (kind === 'restart') { await post(`/api/sessions/${session.id}/restart`); }
      else if (kind === 'add-dir') {
        const dir = await dialog.prompt('Add a directory to this session:', { title: 'Add dir' });
        if (dir) await post(`/api/sessions/${session.id}/add-dir`, { dir });
      } else if (kind === 'reveal') {
        // Vault reveal is a Plan-2/host concern; surface the derived path.
        await dialog.alert(`vault scope:\nprojects/${session.project}/features/${session.feature}/sessions/${session.id}`, { title: 'Reveal vault' });
        return;
      } else if (kind === 'move') {
        const res = await fetch(`/api/features?project=${encodeURIComponent(session.project)}`);
        const features: string[] = res.ok ? await res.json() : ['Unfiled'];
        const choice = await dialog.pick({
          title: 'Move to feature',
          options: features.map((f) => ({ value: f, label: f })),
          allowCreate: true,
        });
        if (!choice) return;
        await post(`/api/sessions/${session.id}/move`, { feature: choice });
        onChanged && onChanged();
        return;
      } else if (kind === 'close') {
        await fetch(`/api/sessions/${session.id}`, { method: 'DELETE' });
        onClose && onClose(session.id);
        return;
      }
      onChanged && onChanged();
    } catch (e) {
      await dialog.alert(`Action failed: ${e instanceof Error ? e.message : String(e)}`, { title: 'Error' });
    }
  }

  const pillLive = status === 'live';

  return (
    <div className="flex items-center gap-2 px-3 h-9 bg-bg-1 border-b border-border-1 font-mono text-xs shrink-0">
      {/* breadcrumb */}
      <span className="text-text-3 truncate shrink min-w-0" title={`${session.project} ▸ ${session.feature}`}>
        {session.project} <span className="text-border-2">▸</span> {session.feature}
      </span>
      <span className="text-border-2">/</span>

      {/* editable title */}
      {editing ? (
        <input
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitEdit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitEdit();
            else if (e.key === 'Escape') setEditing(false);
          }}
          data-testid="title-input"
          className="bg-bg-0 text-text-1 px-1.5 py-0.5 rounded-sm border border-accent outline-none min-w-0"
        />
      ) : (
        <button
          type="button"
          onDoubleClick={startEdit}
          onClick={startEdit}
          title="Rename (double-click / F2)"
          data-testid="title"
          className="group flex items-center gap-1 text-text-1 truncate"
        >
          <span className="truncate">{title}</span>
          <span className="text-text-3 opacity-0 group-hover:opacity-100">✎</span>
        </button>
      )}

      <div className="flex-1" />

      {/* live / reconnecting pill */}
      <span
        data-testid="conn-pill"
        className={'flex items-center gap-1 px-1.5 py-0.5 rounded-sm border ' +
          (pillLive ? 'border-border-2 text-ok' : 'border-warn text-warn')}
      >
        <span
          className={'inline-block w-1.5 h-1.5 rounded-full ' + (pillLive ? 'bg-ok' : 'bg-warn animate-pulse')}
          aria-hidden
        />
        {pillLive ? 'live' : 'reconnecting'}
      </span>

      {/* ⋯ menu */}
      <div className="relative" ref={menuRef}>
        <button
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title="Session actions"
          data-testid="session-menu"
          className="px-1.5 py-0.5 rounded-sm border border-border-2 text-text-2 hover:border-accent hover:text-text-1 transition-colors"
        >
          ⋯
        </button>
        {menuOpen && (
          <div
            role="menu"
            className="absolute right-0 top-7 z-30 w-40 rounded-sm border border-border-2 bg-bg-1 py-1 shadow-xl"
          >
            {([
              ['rename', 'Rename'],
              ['duplicate', 'Duplicate'],
              ['restart', 'Restart'],
              ['add-dir', 'Add dir…'],
              ['reveal', 'Reveal vault'],
              ['move', 'Move to feature…'],
              ['close', 'Close'],
            ] as [MenuAction, string][]).map(([k, label]) => (
              <button
                key={k}
                type="button"
                role="menuitem"
                onClick={() => action(k)}
                data-testid={`menu-${k}`}
                className={'w-full text-left px-3 py-1 hover:bg-bg-2 transition-colors ' +
                  (k === 'close' ? 'text-err' : 'text-text-1')}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
