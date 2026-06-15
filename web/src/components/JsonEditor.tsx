// §8b — a light JSON-aware editor for the vault viewer. Controlled: the parent
// (VaultFileViewer) owns the text + dirty/saving state and the Save button; this
// component renders the editable raw view (with lazy highlight.js syntax highlighting),
// a `format` action, a `tree ⇄ raw` toggle, and live `validate-on-save` errors. The
// viewer calls `validateJson(text)` before it PUTs, so a corrupt write is BLOCKED.
//
// "Light per spec — no CodeMirror." highlight.js is lazy-loaded (await import inside an
// effect) so it never weighs down the base bundle; if it fails to load the raw <textarea>
// still works (highlight is decorative, the textarea is the source of truth).
import { useEffect, useRef, useState } from 'react';
// validateJson/formatJson live in the non-lazy markdown util so the viewer can validate
// on save without a static import edge to THIS lazy module (which would un-split it).
import { validateJson, formatJson, type JsonValidation } from '../lib/markdown';

type View = 'raw' | 'tree';

// A collapsible object/array tree row. Primitive leaves render escaped (React text
// node — no XSS even though vault JSON may be LLM/skill-authored).
function TreeNode({ k, v, depth }: { k: string | null; v: unknown; depth: number }) {
  const [open, setOpen] = useState(depth < 2);
  const isObj = v !== null && typeof v === 'object';
  const pad = { paddingLeft: `${depth * 12}px` };
  if (!isObj) {
    return (
      <div className="json-tree-row" style={pad} data-testid="json-tree-leaf">
        {k !== null && <span className="json-tree-key">{k}: </span>}
        <span className={'json-tree-val json-tree-' + (v === null ? 'null' : typeof v)}>
          {v === null ? 'null' : typeof v === 'string' ? `"${v}"` : String(v)}
        </span>
      </div>
    );
  }
  const entries: [string, unknown][] = Array.isArray(v)
    ? v.map((item, i) => [String(i), item])
    : Object.entries(v as Record<string, unknown>);
  const brace = Array.isArray(v) ? ['[', ']'] : ['{', '}'];
  return (
    <div className="json-tree-branch">
      <div className="json-tree-row json-tree-toggle" style={pad} onClick={() => setOpen((o) => !o)} data-testid="json-tree-node">
        <span className="json-tree-caret">{open ? '▾' : '▸'}</span>
        {k !== null && <span className="json-tree-key">{k}: </span>}
        <span className="json-tree-brace">{brace[0]}{open ? '' : `…${brace[1]}`}</span>
        {!open && <span className="json-tree-count"> {entries.length}</span>}
      </div>
      {open && (
        <>
          {entries.map(([ck, cv]) => <TreeNode key={ck} k={ck} v={cv} depth={depth + 1} />)}
          <div className="json-tree-row" style={pad}><span className="json-tree-brace">{brace[1]}</span></div>
        </>
      )}
    </div>
  );
}

export default function JsonEditor({
  value, onChange, validation,
}: {
  value: string;
  onChange: (next: string) => void;
  validation: JsonValidation | null;  // surfaced by the parent after a blocked save
}) {
  const [view, setView] = useState<View>('raw');
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const highlightRef = useRef<HTMLElement | null>(null);

  // Lazy highlight.js over a <code> mirror behind the textarea (a transparent textarea
  // on top keeps editing native). Degrades silently: if the import fails the raw text
  // still shows in the mirror (escaped) and the textarea is fully usable.
  useEffect(() => {
    if (view !== 'raw') return;
    let cancelled = false;
    const el = highlightRef.current;
    if (!el) return;
    el.textContent = value; // safe default (escaped) before/if highlight fails
    (async () => {
      try {
        const hljs = (await import('highlight.js/lib/core')).default;
        const json = (await import('highlight.js/lib/languages/json')).default;
        hljs.registerLanguage('json', json);
        if (cancelled || highlightRef.current !== el) return;
        el.innerHTML = hljs.highlight(value, { language: 'json' }).value;
      } catch { /* degrade: plain escaped text already set */ }
    })();
    return () => { cancelled = true; };
  }, [value, view]);

  // Parse for the tree view on demand; invalid JSON shows the raw error in-place.
  const treeParse = view === 'tree' ? validateJson(value) : null;

  return (
    <div className="json-editor" data-testid="json-editor">
      <div className="json-editor-bar">
        <span className="inline-flex rounded-sm overflow-hidden border border-border-2" role="group" aria-label="Raw/Tree">
          <button
            type="button" data-testid="json-view-raw" aria-pressed={view === 'raw'}
            className={'json-editor-tab ' + (view === 'raw' ? 'json-editor-tab-on' : '')}
            onClick={() => setView('raw')}
          >{'{ } raw'}</button>
          <button
            type="button" data-testid="json-view-tree" aria-pressed={view === 'tree'}
            className={'json-editor-tab json-editor-tab-l ' + (view === 'tree' ? 'json-editor-tab-on' : '')}
            onClick={() => setView('tree')}
          >⊞ tree</button>
        </span>
        <button
          type="button" data-testid="json-format" className="json-editor-action"
          onClick={() => { const f = formatJson(value); if (f !== value) onChange(f); taRef.current?.focus(); }}
          title="Pretty-print (2-space)"
        >⤸ format</button>
        {validation && !validation.ok && (
          <span className="json-editor-error" data-testid="json-error">
            invalid JSON{validation.line ? ` (line ${validation.line})` : ''}: {validation.message}
          </span>
        )}
      </div>

      {view === 'raw' && (
        <div className="json-editor-raw">
          <pre className="json-editor-mirror" aria-hidden="true"><code ref={highlightRef} className="hljs language-json" /></pre>
          <textarea
            ref={taRef}
            data-testid="vault-code"
            className="json-editor-textarea"
            spellCheck={false}
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
        </div>
      )}

      {view === 'tree' && (
        <div className="json-editor-tree" data-testid="json-tree">
          {treeParse && treeParse.ok
            ? <TreeNode k={null} v={treeParse.parsed} depth={0} />
            : <div className="json-editor-error" data-testid="json-tree-invalid">invalid JSON — switch to raw to fix: {treeParse?.message}</div>}
        </div>
      )}
    </div>
  );
}
