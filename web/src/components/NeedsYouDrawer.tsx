// Global right slide-in drawer that houses the needs-you inbox queue.
// Opened by the flag (flag) rail button from any view; auto-peeks on Home.
// Mirrors ArtifactDrawer's structure: fixed inset-0 z-40, scrim + panel.
// Escape key closes the drawer (capture phase so it beats other Escape handlers).
import { useEffect } from 'react';
import InboxPage from '../pages/InboxPage';
import type { InboxItem } from '../types';

interface NeedsYouDrawerProps {
  open: boolean;
  onClose: () => void;
  onJumpTo: (item: InboxItem) => void;
  onRetryOp: (id: string) => void;
  refreshSignal: number;
}

export default function NeedsYouDrawer({
  open, onClose, onJumpTo, onRetryOp, refreshSignal,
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

  return (
    <div className="fixed inset-0 z-40 flex justify-end" data-testid="needs-you-drawer">
      {/* scrim */}
      <button
        type="button"
        aria-label="Close"
        data-testid="needs-you-scrim"
        onClick={onClose}
        className="absolute inset-0 bg-black/40 cursor-default"
      />
      {/* panel */}
      <div className="relative h-full w-[420px] max-w-[92vw] bg-bg-1 border-l border-border-1 shadow-2xl flex flex-col">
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
        <div className="flex-1 min-h-0">
          <InboxPage onJumpTo={onJumpTo} onRetryOp={onRetryOp} refreshSignal={refreshSignal} />
        </div>
      </div>
    </div>
  );
}
