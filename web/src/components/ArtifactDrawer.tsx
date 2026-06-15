// The shared artifact overlay DRAWER (Plan 4 §5.2, spec §10.1). A dim scrim + a panel
// sliding in from the right, on TOP of everything (above the global/project overlay), that
// shows the artifact in the shared <ArtifactViewer> (the single renderer — no second one).
// `⤢ expand` widens it; `open in session ↗` jumps to the owning session. Reused by the
// Gallery grid AND the feature/project Artifacts tabs via the artifactDrawer bus, so there
// is exactly ONE instance of this in the DOM (mounted once in App).
import { useEffect } from 'react';
import type { Artifact } from '../types';
import ArtifactViewer from './ArtifactViewer';

export default function ArtifactDrawer({
  artifact, expanded, onToggleExpand, onJump, onClose, onUseIn,
}: {
  artifact: Artifact | null;
  expanded: boolean;
  onToggleExpand: () => void;
  onJump: () => void;
  onClose: () => void;
  // Sharing (#18): "＋ Use in" — pick a session/feature to reference this artifact into.
  onUseIn?: (a: Artifact) => void;
}) {
  // Escape closes the drawer (does not bubble to the ⌘K / palette handler in App,
  // which only acts on its own open state).
  useEffect(() => {
    if (!artifact) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [artifact, onClose]);

  if (!artifact) return null;

  return (
    <div className="fixed inset-0 z-40 flex justify-end" data-testid="artifact-drawer">
      {/* dim scrim — click to close */}
      <button
        type="button"
        aria-label="Close artifact"
        data-testid="artifact-drawer-scrim"
        onClick={onClose}
        className="glass-scrim absolute inset-0 cursor-default"
      />

      {/* panel */}
      <div
        className={`glass-overlay animate-drawerIn relative h-full border-l border-border-hairline shadow-overlay flex flex-col min-w-0 transition-[width] duration-150 ${expanded ? 'w-screen' : 'w-[640px] max-w-[92vw]'}`}
        data-testid="artifact-drawer-panel"
        data-expanded={expanded ? 'true' : 'false'}
      >
        <div className="flex items-center gap-2 px-3 py-2 border-b border-border-1 shrink-0">
          <span className="font-mono text-text-2 text-xs truncate" title={artifact.title}>{artifact.title || artifact.slug}</span>
          <span className="font-mono text-[10px] text-text-3 border border-border-2 rounded-pill px-1.5 py-0.5 shrink-0">
            {artifact.type || 'html'}
          </span>
          <div className="ml-auto flex items-center gap-1.5 shrink-0">
            {onUseIn && (
              <button
                type="button"
                data-testid="artifact-drawer-usein"
                onClick={() => onUseIn(artifact)}
                title="Use in a session or feature"
                className="font-mono text-[11px] text-text-2 border border-border-2 rounded-sm px-2 py-0.5 hover:border-accent hover:text-text-1 transition-colors"
              >
                ＋ Use in
              </button>
            )}
            <button
              type="button"
              data-testid="artifact-drawer-jump"
              onClick={onJump}
              title="Open in session"
              className="font-mono text-[11px] text-text-2 border border-border-2 rounded-sm px-2 py-0.5 hover:border-accent hover:text-text-1 transition-colors"
            >
              open in session ↗
            </button>
            <button
              type="button"
              data-testid="artifact-drawer-expand"
              onClick={onToggleExpand}
              title={expanded ? 'Collapse' : 'Expand'}
              className="font-mono text-[11px] text-text-2 border border-border-2 rounded-sm px-2 py-0.5 hover:border-accent hover:text-text-1 transition-colors"
            >
              ⤢
            </button>
            <button
              type="button"
              data-testid="artifact-drawer-close"
              onClick={onClose}
              title="Close"
              className="font-mono text-[11px] text-text-2 border border-border-2 rounded-sm px-2 py-0.5 hover:border-accent hover:text-text-1 transition-colors"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0">
          <ArtifactViewer artifact={artifact} />
        </div>
      </div>
    </div>
  );
}
