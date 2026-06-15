// Shared artifact thumbnail card (v6 §4d). ONE tile used everywhere artifacts are listed
// as cards — the Gallery grid today, and the projects page / feature board later (P13/P14
// consume this same component; do NOT edit their files here). Implements the frozen
// `ArtifactCardProps` (web/src/types.ts).
//
// Render: a thumbnail tile (the cached thumb.png) over a title + scope line. When no thumb
// exists (or it fails to load) it degrades to a type-badge card (spec §17). A LIVE badge
// marks a meta-only `type:'url'` live-server artifact.
//
// TESTIDS (preserved from the inline Gallery markup the gallery e2e asserts):
//   gallery-card-<session>/<slug>   — the card button (also the data-testid root)
//   gallery-thumb-<session>/<slug>  — the <img> when a thumbnail renders
//   gallery-badge-<session>/<slug>  — the type-badge fallback when no thumb
// The key is session/slug (stable, unique, survives sharing) — NOT a.key (the artifact id).
//
// All text is rendered as React text nodes (escaped) — never innerHTML (spec §16).
import { useState } from 'react';
import type { Artifact, ArtifactCardProps } from '../types';
import { artifactThumbSrc } from './ArtifactViewer';

// The stable display/test key for a card. Pinned to session/slug, matching the Gallery's
// historical `keyOf` so existing e2e selectors keep resolving.
export const cardKeyOf = (a: Artifact) => `${a.session}/${a.slug}`;

export default function ArtifactCard({
  artifact: a,
  onOpen,
  selected,
  scopeLine,
}: ArtifactCardProps & { scopeLine?: string }) {
  const [thumbFailed, setThumbFailed] = useState(false);
  const k = cardKeyOf(a);
  const showImg = !!a.thumb && !thumbFailed;
  const isUrl = a.type === 'url';

  return (
    <button
      type="button"
      data-testid={`gallery-card-${k}`}
      data-selected={selected ? 'true' : 'false'}
      onClick={() => onOpen?.(a)}
      className={
        // §6b card surface (--surface) + §6c elevation: cards lift on hover (translate-y +
        // shadow + accent-tinted border). transition-all so the lift + border animate together.
        'group text-left rounded border bg-surface shadow-card overflow-hidden transition-all hover:-translate-y-0.5 hover:shadow-overlay '
        + (selected ? 'border-accent' : 'border-border-1 hover:border-accent')
      }
    >
      <div
        className="relative aspect-[10/7] bg-white grid place-items-center overflow-hidden"
        style={{ borderBottom: '2px solid var(--border-2)' }}
      >
        {isUrl && (
          <span
            data-testid={`gallery-live-${k}`}
            className="absolute top-1 left-1 z-10 flex items-center gap-1 px-1.5 py-0.5 rounded-sm bg-bg-0/80 font-mono text-[9px] text-ok"
          >
            <span aria-hidden>●</span>LIVE
          </span>
        )}
        {showImg ? (
          <img
            data-testid={`gallery-thumb-${k}`}
            src={artifactThumbSrc(a)}
            alt={a.title}
            className="w-full h-full object-cover object-top"
            onError={() => setThumbFailed(true)}
          />
        ) : (
          <div
            data-testid={`gallery-badge-${k}`}
            className="font-mono text-text-3 text-xs uppercase tracking-widest"
          >
            {a.type || 'html'}
          </div>
        )}
      </div>
      <div className="p-2 min-w-0">
        <div className="font-mono text-text-1 text-[12px] truncate" title={a.title}>{a.title || a.slug}</div>
        {scopeLine != null && (
          <div className="font-mono text-text-3 text-[10px] truncate mt-0.5">{scopeLine}</div>
        )}
      </div>
    </button>
  );
}
