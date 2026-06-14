// The "open in main" artifact home (spec §1.5 #6). Renders the shared <ArtifactViewer>
// as an overlay over the live <Terminals> column. The terminals stay MOUNTED underneath
// (hidden, not disposed), so the attach-once replay invariant is preserved — exactly like
// the FeatureBoard overlay. App renders this as a sibling of <Terminals>, driven by the
// previewHome bus. `⛶` hands off to the shared fullscreen drawer; `✕` returns to the term.
import type { Artifact } from '../types';
import ArtifactViewer from './ArtifactViewer';
import { closeMain } from '../lib/previewHome';
import { openArtifactDrawer } from '../lib/artifactDrawer';

export default function MainArtifactOverlay({ artifact }: { artifact: Artifact }) {
  return (
    <div className="absolute inset-0 z-10 flex flex-col bg-bg-0" data-testid="main-artifact-overlay">
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-border-1 shrink-0">
        <span className="font-mono text-text-2 text-xs truncate" title={artifact.title || artifact.slug}>
          {artifact.title || artifact.slug}
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            data-testid="main-fullscreen"
            title="Fullscreen"
            onClick={() => openArtifactDrawer(artifact)}
            className="font-mono text-[11px] text-text-2 border border-border-2 rounded-sm px-2 py-0.5 hover:border-accent hover:text-text-1 transition-colors"
          >⛶</button>
          <button
            type="button"
            data-testid="main-close"
            title="Back to terminal"
            onClick={closeMain}
            className="font-mono text-[11px] text-text-2 border border-border-2 rounded-sm px-2 py-0.5 hover:border-accent hover:text-text-1 transition-colors"
          >✕</button>
        </div>
      </div>
      <div className="flex-1 min-h-0"><ArtifactViewer artifact={artifact} /></div>
    </div>
  );
}
