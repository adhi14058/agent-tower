// The session menu bar above the terminal: a feature ▸ project ▸ session breadcrumb
// (names RESOLVED from the fid/pseg — never the raw ids), an editable title
// (✎ / double-click / F2 → POST /rename, sets name_source:manual), a live/reconnecting
// pill from the socket, a ⟳ pending-memory chip, and a ⋯ overflow menu (rename ·
// duplicate · close · restart · add-dir · git diff drawer · move-to-feature[fid] ·
// reveal vault). 1px-bordered, mono, accent-on-hover (no filled buttons) — Slate.
import { useEffect, useRef, useState } from 'react';
import { useTowerSocket } from '../hooks/useTowerSocket';
import { useDialog } from '../hooks/useDialog';
import { openInVault } from '../lib/vaultNav';
import { focusTab } from '../lib/panelNav';
import { moveSession as apiMove } from '../lib/api';
import DiffTab from './tabs/DiffTab';
import type { Feature, SessionSummary } from '../types';

async function post(path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(await res.text());
  return res.status === 204 ? null : res.json();
}

type MenuAction = 'rename' | 'duplicate' | 'restart' | 'add-dir' | 'reveal' | 'move' | 'diff' | 'close';

interface SessionMenuBarProps {
  session: SessionSummary | null;
  features: Feature[];
  onRenamed?: (id: string, name: string) => void;
  onClose?: (id: string) => void;
  onChanged?: () => void;
  // §5f terminal-width lock, relocated into the bar (sits between the live pill and the ⋯ menu).
  // App owns the layout math; the bar just renders the toggle + the live column readout.
  termLocked?: boolean;
  liveCols?: number;
  showLock?: boolean;
  onToggleLock?: () => void;
}

export default function SessionMenuBar({ session, features, onRenamed, onClose, onChanged, termLocked, liveCols, showLock, onToggleLock }: SessionMenuBarProps) {
  const dialog = useDialog();
  const { status } = useTowerSocket();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const title = session ? (session.name || session.label) : '';
  const featureName = session ? (features.find((f) => f.id === session.feature)?.name ?? session.feature) : '';
  const projectName = session ? (session.projectName || session.project) : '';

  function startEdit() {
    setDraft(title);
    setEditing(true);
    setTimeout(() => inputRef.current?.select(), 0);
  }

  useEffect(() => {
    const onDocKey = (e: KeyboardEvent) => {
      if (e.key === 'F2' && session && !editing) { startEdit(); }
      else if (e.key === 'Escape') { if (menuOpen) setMenuOpen(false); if (diffOpen) setDiffOpen(false); }
    };
    const onDocClick = (e: MouseEvent) => { if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false); };
    document.addEventListener('keydown', onDocKey);
    document.addEventListener('mousedown', onDocClick);
    return () => { document.removeEventListener('keydown', onDocKey); document.removeEventListener('mousedown', onDocClick); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, editing, menuOpen, diffOpen]);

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
      } else if (kind === 'diff') { setDiffOpen(true); return; }
      else if (kind === 'reveal') { openInVault(`sessions/${session.id}`); return; }
      else if (kind === 'move') {
        // Pick an EXISTING feature; move sends its fid (Plan-1 §0.6a).
        const choice = await dialog.pick({
          title: 'Move to feature',
          options: features.map((f) => ({ value: f.id, label: f.name })),
        });
        if (!choice) return;
        await apiMove(session.id, choice);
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
      {/* breadcrumb (resolved names) */}
      <span className="text-text-3 truncate shrink min-w-0" title={`${featureName} ▸ ${projectName}`}>
        {featureName} <span className="text-border-2">▸</span> {projectName}
      </span>
      <span className="text-border-2">/</span>

      {editing ? (
        <input
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitEdit}
          onKeyDown={(e) => { if (e.key === 'Enter') commitEdit(); else if (e.key === 'Escape') setEditing(false); }}
          data-testid="title-input"
          className="bg-bg-0 text-text-1 px-1.5 py-0.5 rounded-sm border border-accent outline-none min-w-0"
        />
      ) : (
        <button type="button" onDoubleClick={startEdit} onClick={startEdit} title="Rename (double-click / F2)" data-testid="title" className="group flex items-center gap-1 text-text-1 truncate">
          <span className="truncate">{title}</span>
          <span className="text-text-3 opacity-0 group-hover:opacity-100">✎</span>
        </button>
      )}

      {session.pendingMemory && (
        <button
          type="button"
          data-testid="menubar-pending"
          onClick={() => focusTab('memory')}
          title="Queued memory will inject next turn — view in the Memory tab"
          className="flex items-center gap-1 px-1.5 py-0.5 rounded-pill border border-accent/60 text-accent hover:bg-accent-bg transition-colors"
        >
          <span className="animate-pulse">⟳</span>{session.pendingCount ?? ''}
        </button>
      )}

      <div className="flex-1" />

      <span data-testid="conn-pill" className={'flex items-center gap-1 px-1.5 py-0.5 rounded-sm border ' + (pillLive ? 'border-border-2 text-ok' : 'border-warn text-warn')}>
        <span className={'inline-block w-1.5 h-1.5 rounded-full ' + (pillLive ? 'bg-ok' : 'bg-warn animate-pulse')} aria-hidden />
        {pillLive ? 'live' : 'reconnecting'}
      </span>

      {/* §5f terminal-width lock — between the live pill and the ⋯ menu. Live column readout +
          🔒/🔓; locked pins the width so the right panel overlays as a drawer instead of shrinking it. */}
      {showLock && onToggleLock && (
        <button
          type="button"
          data-testid="term-corner-lock"
          aria-pressed={!!termLocked}
          aria-label={termLocked ? `Terminal width locked at ${liveCols} columns — click to unlock` : `Terminal width unlocked (${liveCols} columns) — click to lock`}
          title={termLocked ? 'Unlock terminal width' : 'Lock terminal width (panel overlays as a drawer)'}
          onClick={onToggleLock}
          className={'flex items-center gap-1 px-1.5 py-0.5 rounded-sm border transition-colors '
            + (termLocked ? 'border-accent/60 text-accent' : 'border-border-2 text-text-2 hover:border-accent hover:text-text-1')}
        >
          <span data-testid="term-cols-readout">{liveCols}c</span>
          <span aria-hidden>{termLocked ? '🔒' : '🔓'}</span>
        </button>
      )}

      <div className="relative" ref={menuRef}>
        <button type="button" onClick={() => setMenuOpen((v) => !v)} aria-haspopup="menu" aria-expanded={menuOpen} title="Session actions" data-testid="session-menu" className="px-1.5 py-0.5 rounded-sm border border-border-2 text-text-2 hover:border-accent hover:text-text-1 transition-colors">
          ⋯
        </button>
        {menuOpen && (
          <div role="menu" className="glass-overlay animate-panelFade absolute right-0 top-7 z-30 w-40 rounded-md border border-border-hairline py-1 shadow-overlay">
            {([
              ['rename', 'Rename'],
              ['duplicate', 'Duplicate'],
              ['restart', 'Restart'],
              ['add-dir', 'Add dir…'],
              ['diff', 'Git diff'],
              ['move', 'Move to feature…'],
              ['reveal', 'Reveal vault'],
              ['close', 'Close'],
            ] as [MenuAction, string][]).map(([k, label]) => (
              <button key={k} type="button" role="menuitem" onClick={() => action(k)} data-testid={`menu-${k}`} className={'w-full text-left px-3 py-1 hover:bg-bg-2 transition-colors ' + (k === 'close' ? 'text-err' : 'text-text-1')}>
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* git-diff drawer (moved here from the removed Diff tab) */}
      {diffOpen && (
        <div className="fixed inset-0 z-50 flex justify-end" data-testid="diff-drawer">
          <div className="glass-scrim absolute inset-0" onClick={() => setDiffOpen(false)} aria-hidden />
          <div role="dialog" aria-label="Git diff" className="glass-overlay animate-drawerIn relative w-[min(720px,90vw)] h-full border-l border-border-hairline shadow-overlay flex flex-col">
            <div className="flex items-center justify-between px-3 h-9 border-b border-border-1 shrink-0">
              <span className="font-mono text-text-2 text-xs"># git diff · {title}</span>
              <button type="button" onClick={() => setDiffOpen(false)} aria-label="Close diff" className="px-1.5 py-0.5 rounded-sm border border-border-2 text-text-2 hover:border-accent hover:text-text-1 transition-colors">×</button>
            </div>
            <div className="flex-1 min-h-0 overflow-auto">
              <DiffTab session={session} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
