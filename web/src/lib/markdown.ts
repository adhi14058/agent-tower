import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';

// One markdown renderer for the whole app (artifact viewer, vault preview, main pane).
// html:false drops raw inline HTML; DOMPurify sanitizes the rendered output. The result
// is safe for dangerouslySetInnerHTML. linkify + GFM-ish tables/breaks are on.
const md = new MarkdownIt({ html: false, linkify: true, breaks: true, typographer: false });

export function renderMarkdown(src: string): string {
  return DOMPurify.sanitize(md.render(src || ''));
}
