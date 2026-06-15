// §8d — the universal, type-aware vault file viewer. Implements the FROZEN
// `VaultFileViewerProps` (web/src/types.ts): { relPath, onLink?, onSaved? }. P8's vault
// shell renders this in its right pane and supplies onLink (wikilink → vault-rel path)
// and onSaved (refresh listings). A renderer registry keyed by extension drives the pane;
// every file is viewable or degrades to a download link — nothing is a dead end.
//
// LAZY-LOADING (§8d): the heavy renderers are React.lazy code-split chunks —
//   • JsonEditor  → highlight.js (json mode), tree⇄raw           (json)
//   • CsvTable    → papaparse                                    (csv/tsv)
//   • CodeView    → highlight.js (common languages)              (code)
// so the base bundle stays lean; a chunk-load failure is caught by <DegradeBoundary>
// (an error boundary — a render-time throw can't be caught by try/catch) which falls
// back to the download view. PDF uses the native <embed> (no package). The MARKDOWN
// path keeps the Toast-UI WYSIWYG editor + the window.__vaultEditor test seam (ported
// from the prior VaultPage right pane — the vault-editor-css/vault-ui specs depend on it).
//
// SECURITY: vault bytes can be LLM/skill-authored. The html path is a sandboxed iframe
// served text/html from the raw endpoint; svg renders sanitized via DOMPurify; markdown
// is DOMPurify-sanitized before innerHTML; every other text path is a React text node.
import { Component, Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import DOMPurify from 'dompurify';
import Editor from '@toast-ui/editor';
import '@toast-ui/editor/dist/toastui-editor.css';
import '@toast-ui/editor/dist/theme/toastui-editor-dark.css';
import type { VaultFileViewerProps } from '../types';
import { renderMarkdownWithLinks, parseFrontmatter, reassemble, validateJson } from '../lib/markdown';
import '../styles/vault-editor.css';

// The JSON editor is the only heavy renderer that's its own file (§8b). It is
// React.lazy-split so highlight.js loads only when a .json file is opened. The CSV
// table + code view are inline components that lazily `await import()` papaparse /
// highlight.js *inside an effect* (same code-splitting effect, no extra files).
const JsonEditor = lazy(() => import('./JsonEditor'));

// --- file-kind classifier (the renderer registry key) ------------------------
type Kind = 'md' | 'json' | 'image' | 'svg' | 'html' | 'pdf' | 'csv' | 'code' | 'binary';
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico']);
// The "code" set (recorded for REVIEW-ME): syntax-highlightable, inline-editable text.
const CODE_EXT = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'sh', 'bash', 'css',
  'scss', 'yaml', 'yml', 'toml', 'xml', 'log', 'txt', 'ini', 'env', 'sql', 'rb', 'go', 'rs',
  'java', 'c', 'cpp', 'h', 'hpp']);
function classify(rel: string): Kind {
  const ext = (rel.split('.').pop() || '').toLowerCase();
  if (ext === 'md' || ext === 'markdown') return 'md';
  if (ext === 'json') return 'json';
  if (ext === 'svg') return 'svg';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (ext === 'html' || ext === 'htm') return 'html';
  if (ext === 'pdf') return 'pdf';
  if (ext === 'csv' || ext === 'tsv') return 'csv';
  if (CODE_EXT.has(ext)) return 'code';
  return 'binary';
}
const EDITABLE = new Set<Kind>(['md', 'json', 'code', 'html']);
const TEXT_FETCH = new Set<Kind>(['md', 'json', 'code', 'html']); // need raw text in JS

function rawUrl(rel: string): string { return `/api/vault/${rel}?raw=1`; }
// Path-based raw passthrough — used by the HTML preview iframe so a multi-file page's
// RELATIVE sub-resources (assets/x.css, x.js) resolve against the document URL and are
// served raw with the right Content-Type (the `?raw=1` query can't survive relative
// resolution; see lib/vault/files-router.js#/api/vault-raw). Segments are encoded.
function vaultRawUrl(rel: string): string {
  return '/api/vault-raw/' + rel.split('/').map(encodeURIComponent).join('/');
}
async function getText(rel: string): Promise<string> {
  const r = await fetch(`/api/vault/${rel}`);
  if (!r.ok) throw new Error(`GET ${rel} → ${r.status}`);
  const j = await r.json();
  return typeof j.content === 'string' ? j.content : '';
}
async function putText(rel: string, content: string): Promise<void> {
  const r = await fetch(`/api/vault/${rel}`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content }),
  });
  if (!r.ok) {
    let msg = `${r.status}`;
    try { msg = (await r.json()).error || msg; } catch { /* keep status */ }
    throw new Error(msg);
  }
}

// --- error boundary → degrade-to-download (a lazy chunk throws on render) -----
// Keyed on relPath by the caller (<DegradeBoundary key={relPath}>) so a transient
// chunk-load failure on one file doesn't latch the download fallback for later files.
class DegradeBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  constructor(props: { fallback: ReactNode; children: ReactNode }) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

function DownloadView({ rel, note }: { rel: string; note?: string }) {
  const name = rel.split('/').pop() || rel;
  return (
    <div className="h-full grid place-items-center" data-testid="vault-download">
      <div className="text-center font-mono">
        <p className="text-text-2 text-sm mb-1">{note || 'binary file'}</p>
        <p className="text-text-3 text-[11px] mb-3 break-all">{name}</p>
        <a href={rawUrl(rel)} download
          className="px-3 py-1 rounded-sm border border-border-2 text-text-1 text-xs hover:border-accent hover:text-accent transition-colors">
          ↓ download
        </a>
      </div>
    </div>
  );
}

const Loading = () => <div className="font-mono text-text-3 text-[11px] p-3" data-testid="vault-loading">loading…</div>;

type Mode = 'edit' | 'preview'; // for md + html (source ⇄ render)

export default function VaultFileViewer({ relPath, onLink, onSaved }: VaultFileViewerProps) {
  const kind = relPath ? classify(relPath) : null;

  // Editable-text state (md/json/code/html). md body lives in Toast (codeText unused for md).
  const [codeText, setCodeText] = useState('');
  const [fm, setFm] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<Mode>('edit');
  const [jsonInvalid, setJsonInvalid] = useState<ReturnType<typeof validateJson> | null>(null);

  const editorRef = useRef<Editor | null>(null);
  const fmRef = useRef<Record<string, string>>({});
  fmRef.current = fm;
  const pendingMdRef = useRef<string | null>(null);
  const previewHostRef = useRef<HTMLDivElement | null>(null);
  // Guards Toast's `change` event while WE call setMarkdown (loading a file): an
  // editor.setMarkdown() fires `change`, which would otherwise flip a freshly-loaded
  // pristine file to "unsaved". True only across our own programmatic writes.
  const programmaticRef = useRef(false);
  // Whether the current file's editable text was loaded SUCCESSFULLY — Save is blocked
  // until then, so a transient load failure can't PUT an empty body over the file.
  const loadedRef = useRef(false);
  // onLink may change identity per render; keep the latest in a ref so the preview
  // effect (and the buttons it creates) always call the current resolver.
  const onLinkRef = useRef(onLink);
  onLinkRef.current = onLink;

  // Apply markdown to the editor without tripping the dirty flag (wraps the change-event
  // guard around the synchronous setMarkdown call).
  const setEditorMarkdown = useCallback((body: string) => {
    if (!editorRef.current) return;
    programmaticRef.current = true;
    try { editorRef.current.setMarkdown(body); } finally { programmaticRef.current = false; }
  }, []);

  // Toast WYSIWYG host: a callback ref creates/destroys the editor with the host node,
  // so init never races the conditional mount. Mirrors the prior VaultPage behavior +
  // the window.__vaultEditor deterministic test seam.
  const attachEditor = useCallback((host: HTMLDivElement | null) => {
    if (host) {
      if (editorRef.current) return;
      const ed = new Editor({
        el: host, height: '100%', initialEditType: 'wysiwyg', previewStyle: 'vertical',
        theme: 'dark', usageStatistics: false, hideModeSwitch: true,
        initialValue: pendingMdRef.current ?? '',
        events: { change: () => { if (!programmaticRef.current) setDirty(true); } },
      });
      pendingMdRef.current = null;
      editorRef.current = ed;
      window.__vaultEditor = {
        setMarkdown: (md: string) => ed.setMarkdown(md),
        getMarkdown: () => ed.getMarkdown(),
      };
    } else if (editorRef.current) {
      try { editorRef.current.destroy(); } catch { /* ignore */ }
      editorRef.current = null;
      delete window.__vaultEditor;
    }
  }, []);

  // Load the selected file's content. Reset per-file state; fetch text for editable
  // kinds; md feeds the Toast editor (or queues the body if the host isn't mounted yet).
  useEffect(() => {
    setError(null); setDirty(false); setMode('edit'); setJsonInvalid(null); setFm({}); setCodeText('');
    loadedRef.current = false;
    if (!relPath || !kind) return;
    if (!TEXT_FETCH.has(kind)) return; // image/svg/pdf/csv/binary stream via ?raw=1 or fetch in-child
    let cancelled = false;
    setLoading(true);
    getText(relPath)
      .then((raw) => {
        if (cancelled) return;
        if (kind === 'md') {
          const { fm: parsed, body } = parseFrontmatter(raw);
          setFm(parsed);
          // setMarkdown via the guard (or queue) so loading never trips the dirty flag.
          if (editorRef.current) setEditorMarkdown(body);
          else pendingMdRef.current = body;
        } else {
          setCodeText(raw);
        }
        loadedRef.current = true;
        setLoading(false);
      })
      .catch((e) => { if (!cancelled) { setError(e instanceof Error ? e.message : String(e)); setLoading(false); } });
    return () => { cancelled = true; };
  }, [relPath, kind, setEditorMarkdown]);

  // Render the md preview (sanitized + clickable wikilinks) whenever we flip to preview.
  useEffect(() => {
    if (kind !== 'md' || mode !== 'preview' || !previewHostRef.current || !editorRef.current) return;
    const src = reassemble(fmRef.current, editorRef.current.getMarkdown());
    renderMarkdownWithLinks(previewHostRef.current, src, (target) => onLinkRef.current?.(target));
  }, [kind, mode]);

  const onSave = useCallback(async () => {
    if (!relPath || !kind) return;
    // Never write a body that never successfully loaded (a transient load failure must
    // not let an empty buffer clobber the file). md is driven by the editor, not codeText.
    if (kind !== 'md' && !loadedRef.current) { setError('not saved: file failed to load'); return; }
    let content: string;
    if (kind === 'md') {
      if (!editorRef.current) return;
      content = reassemble(fmRef.current, editorRef.current.getMarkdown());
    } else if (kind === 'json') {
      // validate-on-save: a corrupt write is BLOCKED with a clear, located error.
      const v = validateJson(codeText);
      if (!v.ok) { setJsonInvalid(v); setError(`invalid JSON${v.line ? ` (line ${v.line})` : ''}: ${v.message}`); return; }
      setJsonInvalid(null);
      content = codeText;
    } else {
      content = codeText; // code / html
    }
    setSaving(true); setError(null);
    try {
      await putText(relPath, content);
      setDirty(false);
      onSaved?.(relPath);
    } catch (e) {
      setError(`save failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setSaving(false); }
  }, [relPath, kind, codeText, onSaved]);

  // --- empty state -----------------------------------------------------------
  if (!relPath || !kind) {
    return (
      <div className="h-full w-full grid place-items-center bg-bg-1 font-mono" data-testid="vault-viewer-empty">
        <div className="text-center text-text-3">
          <p className="text-sm mb-1"># vault</p>
          <p className="text-[11px]">Select a file from the tree to view or edit it.</p>
        </div>
      </div>
    );
  }

  const fileName = relPath.split('/').pop() || relPath;
  const showSave = EDITABLE.has(kind);
  const showModeToggle = kind === 'md' || kind === 'html';
  const fallback = <DownloadView rel={relPath} note="couldn't render — download instead" />;

  return (
    <div className="h-full w-full flex flex-col bg-bg-1 font-mono min-w-0" data-testid="vault-viewer" data-kind={kind}>
      {/* header: filename + save state + actions */}
      <div className="flex items-center gap-3 px-4 py-2 border-b border-border-1 bg-bg-1 shrink-0">
        <span className="font-mono text-text-1 text-sm truncate" data-testid="vault-viewer-title" title={relPath}>{fileName}</span>
        {showSave && (
          <span className={'font-mono text-[11px] shrink-0 ' + (dirty ? 'text-warn' : 'text-ok')} data-testid="vault-save-state">
            ● {dirty ? 'unsaved' : 'saved'}
          </span>
        )}
        <span className="ml-auto flex items-center gap-2 shrink-0">
          {showModeToggle && (
            <span className="inline-flex rounded-sm border border-border-2 overflow-hidden" role="group" aria-label="Edit/Preview">
              <button type="button" data-testid="vault-mode-edit" aria-pressed={mode === 'edit'}
                onClick={() => setMode('edit')}
                className={'px-2.5 py-1 font-mono text-xs transition-colors ' + (mode === 'edit' ? 'bg-bg-2 text-accent' : 'text-text-2 hover:text-text-1')}>✎ Edit</button>
              <button type="button" data-testid="vault-mode-preview" aria-pressed={mode === 'preview'}
                onClick={() => setMode('preview')}
                className={'px-2.5 py-1 font-mono text-xs border-l border-border-2 transition-colors ' + (mode === 'preview' ? 'bg-bg-2 text-accent' : 'text-text-2 hover:text-text-1')}>👁 Preview</button>
            </span>
          )}
          {showSave && (
            <button type="button" data-testid="vault-save" onClick={onSave} disabled={saving}
              className="px-3 py-1 rounded-sm border border-border-2 font-mono text-xs text-text-1 hover:border-accent hover:text-accent transition-colors disabled:opacity-50">
              {saving ? 'saving…' : 'Save'}
            </button>
          )}
        </span>
      </div>

      {/* frontmatter chips (md only) */}
      {kind === 'md' && (
        <div className="flex flex-wrap items-center gap-1.5 px-4 py-1.5 border-b border-border-1 bg-bg-1 shrink-0" data-testid="vault-frontmatter">
          {Object.entries(fm).filter(([k]) => k !== 'title' && k !== 'summary').slice(0, 8).map(([k, v]) => (
            <span key={k} className="px-2 py-0.5 rounded-full border border-border-1 bg-bg-0/40 font-mono text-[10px] text-text-2">{k}: {v}</span>
          ))}
          {Object.keys(fm).length === 0 && <span className="font-mono text-[10px] text-text-3 italic">no frontmatter</span>}
        </div>
      )}

      {/* body */}
      <div className="flex-1 min-h-0 relative" data-testid="vault-body">
        {loading && <div className="absolute inset-0 grid place-items-center font-mono text-text-3 text-xs z-10 bg-bg-1/80">loading…</div>}
        {error && <div className="absolute top-2 left-4 right-4 font-mono text-err text-xs z-10" data-testid="vault-error">{error}</div>}

        {/* markdown: Toast WYSIWYG (edit) + sanitized preview (with wikilinks) */}
        {kind === 'md' && (
          <div ref={attachEditor} data-testid="vault-editor" className="h-full" style={{ display: mode === 'edit' ? 'block' : 'none' }} />
        )}
        {kind === 'md' && mode === 'preview' && (
          <div ref={previewHostRef} data-testid="vault-preview" className="h-full overflow-auto px-6 py-5 text-text-1 vault-preview markdown" />
        )}

        {/* json: the §8b editor (lazy highlight.js; tree⇄raw; format; validate-on-save) */}
        {kind === 'json' && (
          <DegradeBoundary key={relPath} fallback={fallback}>
            <Suspense fallback={<Loading />}>
              <JsonEditor value={codeText} validation={jsonInvalid}
                onChange={(next) => { setCodeText(next); setDirty(true); if (jsonInvalid) setJsonInvalid(null); }} />
            </Suspense>
          </DegradeBoundary>
        )}

        {/* code: syntax-highlighted + inline-editable */}
        {kind === 'code' && (
          <DegradeBoundary key={relPath} fallback={fallback}>
            <CodeView relPath={relPath} value={codeText}
              onChange={(next) => { setCodeText(next); setDirty(true); }} />
          </DegradeBoundary>
        )}

        {/* html: raw source (edit) + sandboxed iframe (preview, served from saved bytes) */}
        {kind === 'html' && mode === 'edit' && (
          <textarea data-testid="vault-code" value={codeText} spellCheck={false}
            onChange={(e) => { setCodeText(e.target.value); setDirty(true); }}
            className="h-full w-full resize-none bg-bg-0 text-text-1 font-mono text-xs p-3 outline-none" />
        )}
        {kind === 'html' && mode === 'preview' && (
          <div className="flex flex-col h-full">
            {dirty && (
              <div data-testid="vault-html-preview-stale" className="px-3 py-1 font-mono text-[10px] text-warn border-b border-border-1">
                Preview shows the last saved version — Save to update.
              </div>
            )}
            {/* Path-based raw src so external CSS/JS sub-resources load with correct MIME;
                sandbox=allow-scripts runs the artifact's JS as an opaque origin (no
                allow-same-origin → it can't reach the app's REST APIs or storage). */}
            <iframe data-testid="vault-html-iframe" title={relPath} src={vaultRawUrl(relPath)} sandbox="allow-scripts"
              className="w-full flex-1 bg-white" style={{ border: '2px solid var(--border-2)' }} />
          </div>
        )}

        {/* image */}
        {kind === 'image' && (
          <div className="h-full overflow-auto grid place-items-center bg-bg-0">
            {/* eslint-disable-next-line jsx-a11y/img-redundant-alt */}
            <img data-testid="vault-image" src={rawUrl(relPath)} alt={relPath} className="max-w-full max-h-full object-contain" />
          </div>
        )}

        {/* svg: sanitized inline render + a source toggle */}
        {kind === 'svg' && <SvgView relPath={relPath} />}

        {/* pdf: native embedded viewer (no package); degrade-to-download if unsupported */}
        {kind === 'pdf' && (
          <div className="h-full w-full flex flex-col">
            <embed data-testid="vault-pdf" type="application/pdf" src={rawUrl(relPath)} className="flex-1 w-full" />
            <div className="px-3 py-1.5 border-t border-border-1 text-[10px] text-text-3">
              PDF not rendering? <a className="text-accent hover:underline" href={rawUrl(relPath)} download>download it</a>.
            </div>
          </div>
        )}

        {/* csv/tsv: lazy papaparse table */}
        {kind === 'csv' && (
          <DegradeBoundary key={relPath} fallback={fallback}>
            <CsvTable relPath={relPath} />
          </DegradeBoundary>
        )}

        {/* binary / unknown: metadata + download */}
        {kind === 'binary' && <BinaryView relPath={relPath} />}
      </div>
    </div>
  );
}

// --- svg: source toggle ------------------------------------------------------
function SvgView({ relPath }: { relPath: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setSrc(null);
    getText(relPath).then((t) => { if (!cancelled) setSrc(t); }).catch(() => { if (!cancelled) setSrc(''); });
    return () => { cancelled = true; };
  }, [relPath]);
  const clean = src ? DOMPurify.sanitize(src, { USE_PROFILES: { svg: true, svgFilters: true } }) : '';
  return (
    <div className="h-full w-full flex flex-col" data-testid="vault-svg">
      <div className="flex items-center gap-2 px-3 py-1 border-b border-border-1 shrink-0">
        <button type="button" data-testid="vault-svg-source-toggle"
          onClick={() => setShowSource((s) => !s)}
          className="font-mono text-[10px] text-text-2 border border-border-2 rounded-sm px-2 py-0.5 hover:border-accent hover:text-text-1 transition-colors">
          {showSource ? 'render' : 'source'}
        </button>
      </div>
      {showSource ? (
        <pre data-testid="vault-svg-source" className="flex-1 overflow-auto p-3 text-[11px] text-text-2 whitespace-pre-wrap break-words">{src ?? 'loading…'}</pre>
      ) : (
        <div className="flex-1 grid place-items-center overflow-auto bg-white"
          // sanitized SVG (no scripts/foreignObject) — safe for innerHTML
          dangerouslySetInnerHTML={{ __html: clean }} />
      )}
    </div>
  );
}

// --- binary: metadata + download --------------------------------------------
function BinaryView({ relPath }: { relPath: string }) {
  const [size, setSize] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch(rawUrl(relPath), { method: 'HEAD' })
      .then((r) => { const len = r.headers.get('content-length'); if (!cancelled) setSize(len ? Number(len) : null); })
      .catch(() => { /* size is best-effort */ });
    return () => { cancelled = true; };
  }, [relPath]);
  const ext = (relPath.split('.').pop() || '').toLowerCase();
  const note = size != null ? `binary file · ${ext || 'unknown'} · ${humanSize(size)}` : 'binary file';
  return <DownloadView rel={relPath} note={note} />;
}

function humanSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// --- code: lazy highlight.js (common languages) + inline edit ----------------
// `highlight.js/lib/common` ships the ~35 most-used grammars (lean vs the full bundle,
// recorded in REVIEW-ME). Loaded via `await import()` inside the effect, so the grammars
// are a code-split chunk; on import failure we throw → DegradeBoundary → download.
function CodeView({ relPath, value, onChange }: { relPath: string; value: string; onChange: (next: string) => void }) {
  const codeRef = useRef<HTMLElement | null>(null);
  const [importFailed, setImportFailed] = useState(false);
  const ext = (relPath.split('.').pop() || '').toLowerCase();
  useEffect(() => {
    let cancelled = false;
    const el = codeRef.current;
    if (!el) return;
    el.textContent = value; // escaped default before/if highlight resolves
    (async () => {
      try {
        const hljs = (await import('highlight.js/lib/common')).default;
        if (cancelled || codeRef.current !== el) return;
        const lang = hljs.getLanguage(ext) ? ext : undefined;
        el.innerHTML = lang
          ? hljs.highlight(value, { language: lang }).value
          : hljs.highlightAuto(value).value;
      } catch { if (!cancelled) setImportFailed(true); }
    })();
    return () => { cancelled = true; };
  }, [value, ext]);
  // A render-time throw is what DegradeBoundary catches — flip after the failed import.
  if (importFailed) throw new Error('highlight.js failed to load');
  return (
    <div className="vault-code-wrap" data-testid="vault-code-view">
      <pre className="vault-code-mirror" aria-hidden="true"><code ref={codeRef} className="hljs" /></pre>
      <textarea data-testid="vault-code" className="vault-code-textarea" spellCheck={false}
        value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

// --- csv/tsv: lazy papaparse table -------------------------------------------
function CsvTable({ relPath }: { relPath: string }) {
  const [rows, setRows] = useState<string[][] | null>(null);
  const [importFailed, setImportFailed] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setRows(null); setParseError(null);
    (async () => {
      try {
        const text = await getText(relPath);
        const Papa = (await import('papaparse')).default;
        if (cancelled) return;
        const delimiter = relPath.toLowerCase().endsWith('.tsv') ? '\t' : '';
        const out = Papa.parse<string[]>(text, { delimiter, skipEmptyLines: true });
        if (cancelled) return;
        if (out.errors && out.errors.length) setParseError(out.errors[0].message);
        setRows(out.data as string[][]);
      } catch { if (!cancelled) setImportFailed(true); }
    })();
    return () => { cancelled = true; };
  }, [relPath]);
  if (importFailed) throw new Error('papaparse failed to load');
  if (rows == null) return <Loading />;
  const [head, ...body] = rows;
  return (
    <div className="h-full overflow-auto p-2" data-testid="vault-csv">
      {parseError && <div className="font-mono text-[10px] text-warn mb-1">parse note: {parseError}</div>}
      <table className="vault-csv-table">
        {head && (
          <thead><tr>{head.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
        )}
        <tbody>
          {body.map((r, ri) => (
            <tr key={ri}>{r.map((c, ci) => <td key={ci}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
