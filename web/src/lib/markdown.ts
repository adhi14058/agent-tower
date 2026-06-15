import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';

// One markdown renderer for the whole app (artifact viewer, vault preview, main pane).
// html:false drops raw inline HTML; DOMPurify sanitizes the rendered output. The result
// is safe for dangerouslySetInnerHTML. linkify + GFM-ish tables/breaks are on.
const md = new MarkdownIt({ html: false, linkify: true, breaks: true, typographer: false });

// CONTRACT: returns a sanitized HTML *string* (ArtifactViewer depends on this exact
// signature — do NOT change it). Heavy renderers live in VaultFileViewer; this stays lean.
export function renderMarkdown(src: string): string {
  return DOMPurify.sanitize(md.render(src || ''));
}

// Split a markdown document into display-only frontmatter + body. Self-contained here
// (no import from VaultPage) so the vault viewer doesn't depend on P8's shell.
export function parseFrontmatter(src: string): { fm: Record<string, string>; body: string } {
  const m = (src || '').match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { fm: {}, body: src || '' };
  const fm: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) fm[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim();
  }
  return { fm, body: m[2] };
}

// Reassemble a markdown document from its frontmatter map + edited body (inverse of
// parseFrontmatter); used when saving the WYSIWYG body back through the file API.
export function reassemble(fm: Record<string, string>, body: string): string {
  if (!fm || Object.keys(fm).length === 0) return body;
  const lines = Object.entries(fm).map(([k, v]) => `${k}: ${/[:#]/.test(v) ? JSON.stringify(v) : v}`);
  return `---\n${lines.join('\n')}\n---\n${body}`;
}

// --- §8b JSON validate/format (pure helpers) ---------------------------------
// Live HERE (a non-lazy util module), not in JsonEditor.tsx, so VaultFileViewer can
// validate-on-save WITHOUT a static import edge to ./JsonEditor — that edge would pull
// the lazy JsonEditor chunk back into the base bundle and defeat its React.lazy split.
export interface JsonValidation {
  ok: boolean;
  message?: string;     // human-readable parse error
  line?: number | null;
  parsed?: unknown;
}

// Validate-on-save: parse JSON and, on failure, derive a 1-based line number from the
// error's character position so the viewer can surface "line N: <message>".
export function validateJson(text: string): JsonValidation {
  try {
    return { ok: true, parsed: JSON.parse(text) };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    let line: number | null = null;
    const pos = /position (\d+)/.exec(message);
    if (pos) line = text.slice(0, Number(pos[1])).split('\n').length;
    const ln = /line (\d+)/.exec(message); // some V8 builds report "line N column M"
    if (ln) line = Number(ln[1]);
    return { ok: false, message, line };
  }
}

// Pretty-print, preserving the text verbatim when it is not valid JSON (so format
// never destroys an in-progress edit).
export function formatJson(text: string): string {
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}

// Render markdown into `host` as sanitized HTML, then re-tokenise every `[[wikilink]]`
// in the rendered text nodes into a clickable button that calls onLink(target).
//
// §3a FIX (v6): the old code did `a.onclick = () => onLink(m![1].trim())`, capturing the
// LOOP VARIABLE `m`, which is `null` once `while ((m = re.exec(text)) !== null)` exits —
// every click then threw "Cannot read properties of null (reading '1')". The fix binds
// the matched group to a BLOCK-SCOPED const inside the loop so each closure keeps its
// own target. frontmatter is stripped from the rendered view (chips show it instead).
export function renderMarkdownWithLinks(
  host: HTMLElement,
  src: string,
  onLink: (target: string) => void,
): void {
  const { body } = parseFrontmatter(src);
  host.innerHTML = renderMarkdown(body); // sanitized — safe for innerHTML
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (/\[\[[^\]]+\]\]/.test(n.nodeValue || '')) targets.push(n as Text);
  }
  for (const node of targets) {
    const text = node.nodeValue || '';
    const frag = document.createDocumentFragment();
    const re = /\[\[([^\]]+)\]\]/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const target = m[1]; // block-scoped — NOT the loop variable `m`
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = `[[${target}]]`;
      btn.className = 'vault-preview-link';
      btn.setAttribute('data-testid', 'vault-preview-link');
      btn.onclick = () => onLink(target.trim());
      frag.appendChild(btn);
      last = m.index + m[0].length;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    node.parentNode?.replaceChild(frag, node);
  }
}
