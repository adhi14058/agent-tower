// Shared, type-aware artifact viewer (Plan 3 §11 — Produced Interface). Renders ONE
// artifact INLINE by file type. Plan 4 reuses this exact component inside the gallery
// overlay drawer and the feature/project Artifacts tabs (avoids two renderers).
//
// Types: .html → 2px-bordered light <iframe>; .md → rendered via the shared
// renderMarkdown (markdown-it → DOMPurify-sanitized HTML); .json/code → mono <pre>;
// .svg/image → inline <img>.
//
// SECURITY: artifact bytes are LLM/skill-authored. The HTML paths are (1) the sandboxed
// iframe (its own document, served text/html from the artifacts route) and (2) the md
// render, whose HTML is DOMPurify-sanitized before dangerouslySetInnerHTML. Other text
// modes are React text nodes (escaped).
import { useEffect, useRef, useState } from 'react';
import type { Artifact } from '../types';
import { renderMarkdown } from '../lib/markdown';
import { openInMain, requestExpandPanel } from '../lib/previewHome';
import { openArtifactDrawer } from '../lib/artifactDrawer';

type RenderMode = 'html' | 'md' | 'json' | 'image' | 'svg' | 'code';

function modeFor(entry: string): RenderMode {
  const e = (entry || '').toLowerCase();
  if (e.endsWith('.html') || e.endsWith('.htm')) return 'html';
  if (e.endsWith('.md') || e.endsWith('.markdown')) return 'md';
  if (e.endsWith('.json')) return 'json';
  if (e.endsWith('.svg')) return 'svg';
  if (/\.(png|jpe?g|gif|webp|avif|bmp|ico)$/.test(e)) return 'image';
  return 'code';
}

// Build the file URL for an artifact (raw bytes). session + slug + entry live in the URL
// PATH (not a query) so a multi-file artifact's RELATIVE refs (assets/x.css) resolve
// against the right dir. Each segment is encoded individually; the entry's own '/'
// separators are preserved. Flat 3-segment route (Plan 4 §1.4): project/feature are
// session META fields, never path ancestors, so they're gone from the URL — which also
// removes the Plan-3 null-segment edge for an adopted/meta-less session.
export function artifactFileSrc(a: Artifact): string {
  const seg = (s: string) => encodeURIComponent(s);
  const entry = (a.entry || 'index.html').split('/').map(seg).join('/');
  return `/api/artifacts/file/${seg(a.id)}/${entry}`;
}

// The cached thumbnail URL (404s when none exists → caller falls back to a type card).
export function artifactThumbSrc(a: Artifact): string {
  return `/api/artifacts/thumb/${encodeURIComponent(a.id)}`;
}

const MODE_LABEL: Record<RenderMode, string> = {
  html: 'html', md: 'md', json: 'json', image: 'image', svg: 'svg', code: 'code',
};

// Markdown render via the single shared renderer (markdown-it → DOMPurify). The HTML
// is sanitized, so dangerouslySetInnerHTML is safe here (security note above).
function Markdown({ text }: { text: string }) {
  return (
    <div
      data-testid="artifact-md"
      className="markdown text-text-1 text-xs p-3 font-ui"
      dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }}
    />
  );
}

export default function ArtifactViewer({
  artifact, controls,
}: {
  artifact: Artifact;
  controls?: ('expand' | 'main' | 'fullscreen')[];
}) {
  const entry = artifact.entry || 'index.html';
  const mode = modeFor(entry);
  const src = artifactFileSrc(artifact);
  const fileName = entry.split('/').pop() || entry;

  // Text modes (md/json/code) fetch the raw bytes and render them as escaped text.
  const isText = mode === 'md' || mode === 'json' || mode === 'code';
  const [text, setText] = useState<{ kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; value: string }>(
    { kind: 'loading' },
  );
  const srcRef = useRef(src);
  srcRef.current = src;

  useEffect(() => {
    if (!isText) return;
    let cancelled = false;
    setText({ kind: 'loading' });
    fetch(src)
      .then(async (r) => {
        if (!r.ok) throw new Error(`${r.status}`);
        return r.text();
      })
      .then((value) => { if (!cancelled) setText({ kind: 'ready', value }); })
      .catch((e) => { if (!cancelled) setText({ kind: 'error', message: e instanceof Error ? e.message : String(e) }); });
    return () => { cancelled = true; };
  }, [src, isText]);

  // Live-server (Artifacts v2): a `url` artifact is meta-only (entry:null) — render it as a
  // proxied <iframe src="/api/live/<port>/"> with a LIVE badge. Placed AFTER the hooks (so
  // hook order stays stable when this same instance switches between file and url artifacts)
  // but BEFORE the file-mode JSX. The text effect is a no-op for url (isText is false).
  if (artifact.type === 'url' && artifact.url) {
    const port = artifact.url.replace(/^https?:\/\/(?:localhost|127\.0\.0\.1):/, '').replace(/\/.*$/, '');
    return (
      <div className="h-full flex flex-col" data-testid="artifact-viewer" data-mode="url" data-slug={artifact.slug}>
        <div className="flex items-center gap-2 px-2 py-1 border-b border-border-1 text-[11px]">
          <span className="text-ok">●</span><span className="text-text-2">LIVE</span>
          <span className="font-mono text-text-3">{artifact.url}</span>
        </div>
        <iframe data-testid="artifact-live-iframe" title={artifact.title} src={`/api/live/${port}/`}
          className="flex-1 w-full bg-white" style={{ border: '2px solid var(--border-2)' }} />
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col min-w-0" data-testid="artifact-viewer" data-mode={mode} data-slug={artifact.slug}>
      {/* viewer bar: filename + (optional toolbar) + render mode */}
      <div className="flex items-center gap-2 px-2 py-1 border-b border-border-1 shrink-0">
        <span className="font-mono text-text-2 text-[11px] truncate" title={entry}>{fileName}</span>
        <div className="ml-auto flex items-center gap-1.5 shrink-0">
          {controls?.includes('expand') && (
            <button
              type="button"
              data-testid="viewer-expand"
              title="Expand panel"
              onClick={requestExpandPanel}
              className="font-mono text-[11px] text-text-2 border border-border-2 rounded-sm px-2 py-0.5 hover:border-accent hover:text-text-1 transition-colors"
            >⤢</button>
          )}
          {controls?.includes('main') && (
            <button
              type="button"
              data-testid="viewer-main"
              title="Open in main"
              onClick={() => openInMain(artifact)}
              className="font-mono text-[11px] text-text-2 border border-border-2 rounded-sm px-2 py-0.5 hover:border-accent hover:text-text-1 transition-colors"
            >⧉</button>
          )}
          {controls?.includes('fullscreen') && (
            <button
              type="button"
              data-testid="viewer-fullscreen"
              title="Fullscreen"
              onClick={() => openArtifactDrawer(artifact)}
              className="font-mono text-[11px] text-text-2 border border-border-2 rounded-sm px-2 py-0.5 hover:border-accent hover:text-text-1 transition-colors"
            >⛶</button>
          )}
          <span data-testid="artifact-mode" className="font-mono text-[10px] text-text-3 border border-border-2 rounded-pill px-1.5 py-0.5">
            {MODE_LABEL[mode]}
          </span>
        </div>
      </div>

      <div className="flex-1 min-h-0 p-2 flex">
        {mode === 'html' && (
          <iframe
            key={src}
            data-testid="artifact-iframe"
            title={artifact.title}
            src={src}
            className="flex-1 w-full h-full rounded bg-white"
            style={{ border: '2px solid var(--border-2)' }}
          />
        )}

        {(mode === 'image' || mode === 'svg') && (
          <div className="flex-1 grid place-items-center overflow-auto rounded" style={{ border: '2px solid var(--border-2)', background: '#fff' }}>
            {/* eslint-disable-next-line jsx-a11y/img-redundant-alt */}
            <img data-testid="artifact-image" src={src} alt={artifact.title} className="max-w-full max-h-full object-contain" />
          </div>
        )}

        {isText && (
          <div className="flex-1 min-w-0 overflow-auto rounded bg-bg-0/60" style={{ border: '1px solid var(--border-2)' }}>
            {text.kind === 'loading' && <div className="font-mono text-text-3 text-[11px] p-2">loading…</div>}
            {text.kind === 'error' && <div className="font-mono text-err text-[11px] p-2">load failed: {text.message}</div>}
            {text.kind === 'ready' && mode === 'md' && <Markdown text={text.value} />}
            {text.kind === 'ready' && mode !== 'md' && (
              <pre data-testid="artifact-text" className="whitespace-pre-wrap break-words p-3 text-xs leading-relaxed font-mono text-text-2">
                {text.value}
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
