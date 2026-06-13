// Shared, type-aware artifact viewer (Plan 3 §11 — Produced Interface). Renders ONE
// artifact INLINE by file type. Plan 4 reuses this exact component inside the gallery
// overlay drawer and the feature/project Artifacts tabs (avoids two renderers).
//
// Types: .html → 2px-bordered light <iframe>; .md → rendered (XSS-safe preformatted —
// no markdown lib / sanitizer is bundled, so artifact-authored markdown is shown as a
// React text node, never innerHTML); .json/code → mono <pre>; .svg/image → inline <img>.
//
// SECURITY: artifact bytes are LLM/skill-authored. The ONLY HTML path is the sandboxed
// iframe (its own document, served text/html from the artifacts route). Text modes are
// React text nodes (escaped). We never set innerHTML.
import { useEffect, useRef, useState } from 'react';
import type { Artifact } from '../types';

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
  return `/api/artifacts/file/${seg(a.session)}/${seg(a.slug)}/${entry}`;
}

// The cached thumbnail URL (404s when none exists → caller falls back to a type card).
export function artifactThumbSrc(a: Artifact): string {
  const seg = (s: string) => encodeURIComponent(s);
  return `/api/artifacts/thumb/${seg(a.session)}/${seg(a.slug)}`;
}

const MODE_LABEL: Record<RenderMode, string> = {
  html: 'html', md: 'md', json: 'json', image: 'image', svg: 'svg', code: 'code',
};

// Minimal, XSS-SAFE markdown render — headings, fenced code, bullet lists, and
// paragraphs with inline `code`/**bold**/*italic*. Every piece is a React text node
// or element (never innerHTML), so artifact-authored markdown can't execute. No
// markdown lib / sanitizer is bundled, so this stays deliberately small.
function inlineMd(text: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let last = 0; let m: RegExpExecArray | null; let i = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith('`')) out.push(<code key={i++} className="font-mono bg-bg-0/60 px-1 rounded-sm">{t.slice(1, -1)}</code>);
    else if (t.startsWith('**')) out.push(<strong key={i++}>{t.slice(2, -2)}</strong>);
    else out.push(<em key={i++}>{t.slice(1, -1)}</em>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0; let key = 0;
  const HSIZE = ['text-lg', 'text-base', 'text-sm', 'text-sm', 'text-xs', 'text-xs'];
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim().startsWith('```')) {
      const buf: string[] = []; i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) { buf.push(lines[i]); i++; }
      i++;
      blocks.push(<pre key={key++} className="font-mono text-[11px] bg-bg-0/60 rounded-sm p-2 overflow-auto my-2">{buf.join('\n')}</pre>);
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) { blocks.push(<div key={key++} className={`font-semibold text-text-1 mt-3 mb-1 ${HSIZE[h[1].length - 1]}`}>{inlineMd(h[2])}</div>); i++; continue; }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*[-*+]\s+/, '')); i++; }
      blocks.push(<ul key={key++} className="list-disc ml-5 my-1">{items.map((it, j) => <li key={j}>{inlineMd(it)}</li>)}</ul>);
      continue;
    }
    if (line.trim() === '') { i++; continue; }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() !== '' && !lines[i].trim().startsWith('```') && !/^(#{1,6})\s/.test(lines[i]) && !/^\s*[-*+]\s+/.test(lines[i])) { para.push(lines[i]); i++; }
    blocks.push(<p key={key++} className="my-1.5 leading-relaxed">{inlineMd(para.join(' '))}</p>);
  }
  return <div data-testid="artifact-md" className="text-text-1 text-xs p-3 font-ui">{blocks}</div>;
}

export default function ArtifactViewer({ artifact }: { artifact: Artifact }) {
  const mode = modeFor(artifact.entry);
  const src = artifactFileSrc(artifact);
  const fileName = (artifact.entry || 'index.html').split('/').pop() || artifact.entry;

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

  return (
    <div className="h-full flex flex-col min-w-0" data-testid="artifact-viewer" data-mode={mode} data-slug={artifact.slug}>
      {/* viewer bar: filename + render mode */}
      <div className="flex items-baseline gap-2 px-2 py-1 border-b border-border-1 shrink-0">
        <span className="font-mono text-text-2 text-[11px] truncate" title={artifact.entry}>{fileName}</span>
        <span data-testid="artifact-mode" className="ml-auto font-mono text-[10px] text-text-3 border border-border-2 rounded-pill px-1.5 py-0.5">
          {MODE_LABEL[mode]}
        </span>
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
