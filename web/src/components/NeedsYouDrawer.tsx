// Global right slide-in drawer that houses the needs-you inbox queue.
// Opened by the Inbox pill (top bar) from any view; auto-peeks on Home.
// Mirrors ArtifactDrawer's structure: fixed inset-0 z-40, scrim + panel.
// Escape key closes the drawer (capture phase so it beats other Escape handlers).
//
// v6 §2a/§2e triage: needs-you is an INBOX YOU TRIAGE — focusing/opening a session does
// NOT clear it; a "Mark handled" dismiss does (→ idle, via the status-override route). The
// drawer surfaces a per-session "✓ handled" affordance for every needs-you session at the
// top (the dismiss action the spec asks for); the queue below is the broader inbox.
import { useEffect } from 'react';
import InboxPage from '../pages/InboxPage';
import type { InboxItem, SessionSummary } from '../types';

interface NeedsYouDrawerProps {
  open: boolean;
  onClose: () => void;
  onJumpTo: (item: InboxItem) => void;
  onRetryOp: (id: string) => void;
  refreshSignal: number;
  /** The needs-you sessions to offer a "mark handled" dismiss for (§2a exit). */
  needsYouSessions?: SessionSummary[];
  /** Dismiss a needs-you session → idle (status-override). Does NOT navigate. */
  onDismissSession?: (id: string) => void;
}

export default function NeedsYouDrawer({
  open, onClose, onJumpTo, onRetryOp, refreshSignal,
  needsYouSessions = [], onDismissSession,
}: NeedsYouDrawerProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const triage = needsYouSessions.filter((s) => s.status === 'needs-you');

  return (
    <div className="fixed inset-0 z-40 flex justify-end" data-testid="needs-you-drawer">
      {/* scrim */}
      <button
        type="button"
        aria-label="Close"
        data-testid="needs-you-scrim"
        onClick={onClose}
        className="glass-scrim absolute inset-0 cursor-default"
      />
      {/* panel */}
      <div className="glass-overlay animate-drawerIn relative h-full w-[420px] max-w-[92vw] border-l border-border-hairline shadow-overlay flex flex-col">
        <div className="flex items-center px-3 py-2 border-b border-border-1 shrink-0">
          <span className="font-mono text-text-1 text-xs">Needs you</span>
          <button
            type="button"
            data-testid="needs-you-close"
            onClick={onClose}
            className="ml-auto font-mono text-[11px] text-text-2 border border-border-2 rounded-sm px-2 py-0.5 hover:border-accent"
          >
            X
          </button>
        </div>

        {/* triage strip: per-session "mark handled → idle" dismiss (§2a needs-you exit) */}
        {triage.length > 0 && onDismissSession && (
          <div className="shrink-0 border-b border-border-1" data-testid="needs-you-triage">
            <div className="px-3 py-1 font-mono text-[10px] text-text-3 select-none"># your turn — mark handled to clear</div>
            <ul>
              {triage.map((s) => (
                <li
                  key={s.id}
                  data-testid={`needs-you-triage-${s.id}`}
                  className="flex items-center gap-2 px-3 py-1.5 hover:bg-bg-2 transition-colors min-w-0"
                >
                  <button
                    type="button"
                    data-testid={`needs-you-jump-${s.id}`}
                    onClick={() => onJumpTo({ kind: 'session', id: s.id } as InboxItem)}
                    className="flex-1 min-w-0 text-left"
                    title={s.name || s.label}
                  >
                    <span className="text-text-1 text-xs truncate block">{s.name || s.label || s.id}</span>
                    <span className="text-text-3 text-[10px] truncate block">{s.projectName || s.project || ''}</span>
                  </button>
                  <button
                    type="button"
                    data-testid={`needs-you-dismiss-${s.id}`}
                    onClick={() => onDismissSession(s.id)}
                    title="Mark handled — clears to idle without a reply"
                    className="shrink-0 px-1.5 py-0.5 rounded-sm border border-border-2 text-text-2 hover:border-accent hover:text-text-1 transition-colors text-[11px] font-mono"
                  >
                    ✓ handled
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex-1 min-h-0">
          <InboxPage onJumpTo={onJumpTo} onRetryOp={onRetryOp} refreshSignal={refreshSignal} />
        </div>
      </div>
    </div>
  );
}
