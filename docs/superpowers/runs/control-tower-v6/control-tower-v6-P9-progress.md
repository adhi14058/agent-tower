# P9 — §8d/§8b Vault universal viewer + JSON editor + §3a wikilink fix — Progress

Status: **DONE_WITH_CONCERNS** (one forced cross-plan divergence; see REVIEW-ME). Not committed.

## Work log

- **Oriented** against the frozen `VaultFileViewerProps` (`web/src/types.ts:430-436`:
  `relPath: string|null; onLink?: (target)=>void; onSaved?: (relPath)=>void`), the vault file API
  (`lib/vault/files-router.js`: `GET /api/vault/<rel>` → `{content}` or `?raw=1` raw bytes;
  `PUT` body `{content}`), and the §3a bug site (`VaultPage.tsx` ~772 — captured the loop variable).
- **Discovered a cross-plan landmine** (grep `vault-editor-css|toastui|__vaultEditor`): three e2e specs
  that are **unowned by any plan** depend on the **Toast-UI markdown editor** + `window.__vaultEditor`
  seam (`vault-editor-css.spec.js`, `vault-ui.spec.js`) and on the viewer save/preview test-ids
  (`vault-formats.spec.js`). P8 Task 5.1/5.4 **removes the old md/editor render from `VaultPage`** and
  routes the right pane through `<VaultFileViewer>`. Confirmed (grep of all plans/run docs) that
  **nothing retires Toast and nothing else owns `vault-editor-css.spec.js`** → Toast md editing must
  survive in the merged tree, and the only place it can live is **this viewer**. So the md branch hosts
  Toast (not the read-only render the literal plan described). Documented as the concern below.
- **markdown.ts** — kept `renderMarkdown(src): string` byte-identical (ArtifactViewer depends on it).
  Added `renderMarkdownWithLinks(host, src, onLink)` (the old `renderPreview` shape) with the **§3a fix**:
  `const target = m[1]` block-scoped inside `while ((m = re.exec(text)) !== null)` so each click closure
  binds its own target (the old `onLink(m![1])` deref'd the null loop var after the loop). Also added
  self-contained `parseFrontmatter` / `reassemble` and the pure `validateJson` / `formatJson` JSON
  helpers (here, not in the lazy JsonEditor — see lazy-split note).
- **JsonEditor.tsx** (new, lazy) — raw view = a transparent `<textarea data-testid="vault-code">` over a
  lazy `highlight.js` json-highlighted `<code>` mirror; **format** action (`json-format`); **tree⇄raw**
  toggle (`json-view-raw`/`json-view-tree`, a collapsible object/array tree of escaped React leaves);
  surfaces a located parse error after a blocked save (`json-error`). Controlled by the viewer (viewer
  owns the Save button + validate-on-save).
- **VaultFileViewer.tsx** (new) — the §8d renderer registry keyed by extension. Owns the save bar
  (`vault-save`/`vault-save-state`), the md/html source⇄preview toggle (`vault-mode-edit`/
  `vault-mode-preview`), the Toast host (`vault-editor`) + `window.__vaultEditor` seam, frontmatter chips,
  and the empty/loading/error states.
- **vault-editor.css** — **appended** JSON-editor / code-view / CSV-table rules (token-driven), left the
  existing Toast + `.vault-preview` rules untouched.
- **vault-formats.spec.js** — extended to cover every type + the JSON editor + the §3a no-crash check.
- **Reviews:** spec-review (fresh agent) → one `MISMATCH` (JsonEditor lazy-split defeated by a static
  `import { validateJson } from './JsonEditor'`); fixed by moving `validateJson`/`formatJson` into
  `markdown.ts`. code-review (fresh agent) → one `BUG` (loading an md file tripped Toast's `change`
  event → pristine file showed "unsaved") + two `QUALITY`; all fixed (programmatic-set guard ref;
  `DegradeBoundary key={relPath}`; block saving a never-loaded body).
- **Verify (narrow):** my lane files typecheck clean (`tsc -p web/tsconfig.json` → only P8's mid-edit
  `VaultPage.tsx` unused-var noise, outside my lane); `npm run build` green and emits the expected
  **separate lazy chunks** — `JsonEditor-*.js` (3.8 kB), `common-*.js` (highlight.js, 141 kB),
  `papaparse.min-*.js` (19.8 kB), `core-*`/`json-*` (highlight.js core + json) — none in the base chunk.
  Did NOT run the whole-project typecheck or the full e2e suite (P8 is mid-edit); did NOT commit.

## REVIEW-ME

### CONCERN (forced cross-plan divergence) — md keeps the Toast editor in the viewer
P9's literal plan described the md branch as **read-only** "rendered markdown." It is instead the
**Toast-UI WYSIWYG editor** + the `window.__vaultEditor` test seam, ported from the old VaultPage right
pane. **Why:** `vault-editor-css.spec.js` and `vault-ui.spec.js` are **unowned** (in no plan's lane) and
require `.toastui-editor-*` + `__vaultEditor` on an md file; P8 removes that machinery from VaultPage, so
the viewer is the only home left for it. Without this the full suite goes red at the wave gate with no
owner to fix it. This adds **no props** beyond the frozen three; preview mode still uses
`renderMarkdownWithLinks` (sanitized + wikilinks). **Action for the orchestrator/P8:** P8 must NOT also
mount Toast or expose `__vaultEditor` in VaultPage — a duplicate `vault-editor`/`__vaultEditor` would be a
strict-mode collision at the gate. The viewer owns it.

### Viewer ↔ shell test-id contract (so P8 matches)
- **The viewer owns:** `vault-viewer` / `vault-viewer-empty` / `vault-viewer-title`, `vault-save`,
  `vault-save-state`, `vault-mode-edit`, `vault-mode-preview`, `vault-body`, `vault-editor` (+ the
  `window.__vaultEditor` seam), `vault-preview`, `vault-frontmatter`, `vault-code` (json/html/code raw
  textarea), `vault-html-iframe`, `vault-html-preview-stale`, `vault-image`, `vault-svg`(+source toggle),
  `vault-pdf`, `vault-csv`, `vault-download`, `vault-error`, `vault-loading`, and the JSON editor ids
  (`json-editor`, `json-view-raw`/`tree`, `json-format`, `json-error`, `json-tree`).
- **P8's shell owns:** the scope rail, the three-pane tree (`vault-tree`, `vault-folder-<rel>`,
  `vault-file-<rel>`), `vault-file-title` (file header), `vault-delete`, and the `onLink`/`onSaved`
  resolvers it passes down.

### `onLink` / `onSaved` usage (must match P8)
- `onLink(target)` — the viewer ONLY **calls** it (from a clicked `[[wikilink]]` button in the md
  preview, trimmed target). The **shell (P8) resolves** the target → a vault-rel path and re-selects it
  (per P8 Task 3, the old `resolvePreviewLink` same-dir-first / basename-fallback logic). The viewer
  passes the **raw target string**.
- `onSaved(relPath)` — the viewer calls it **after a successful PUT** of an editable file
  (md/json/code/html), so the shell can refresh listings. Never called on a blocked/failed save.

### Lazy-load + degrade-to-download choices
- **JSON editor** is `React.lazy(() => import('./JsonEditor'))`; **CSV table** + **code view** are inline
  components that `await import('papaparse')` / `await import('highlight.js/lib/common')` *inside an
  effect*. All three are wrapped in a `DegradeBoundary` **error boundary** (not try/catch — a render-time
  chunk-load throw can't be caught by try/catch): CsvTable/CodeView flip an `importFailed` state and then
  `throw` on the next render, which the boundary catches and replaces with the `DownloadView`. The
  boundary is `key={relPath}` so a transient failure on one file doesn't latch the fallback for later
  files. Build output confirms the splits (chunks listed in the Work log).
- **highlight.js scope:** the **code** view loads `highlight.js/lib/common` (~35 common grammars, 141 kB
  chunk) — leaner than the full bundle and enough for vault code; the **json** editor loads only
  `highlight.js/lib/core` + the json language (tiny). If a language isn't in `common`, CodeView falls back
  to `highlightAuto`.
- **PDF** uses the native `<embed type="application/pdf">` (no package) + an always-visible "download it"
  link beneath, so it degrades even where inline PDF isn't supported. *(Note: `lib/vault/files-router.js`'s
  raw MIME map has no `.pdf` entry → PDFs are served `application/octet-stream`; some browsers won't
  inline-render that. Fixing the MIME map is a one-line change in a **non-P9 file** — flagged for whoever
  owns the files-router; the download fallback keeps P9 §8d-compliant regardless.)*

### The "code" extension set (judgment call, recorded)
`ts tsx js jsx mjs cjs py sh bash css scss yaml yml toml xml log txt ini env sql rb go rs java c cpp h
hpp` → syntax-highlighted + inline-editable. `md`→Toast, `json`→JsonEditor, `svg`/images→inline,
`html`→iframe, `pdf`→embed, `csv`/`tsv`→table; everything else → binary/download. Every file is viewable
or downloadable — nothing is a dead end.

### e2e
`vault-formats.spec.js` extended (json round-trip + validate-blocks-corrupt-save + format + tree⇄raw;
html preview/stale; csv table; svg + source toggle; code edit/save; image inline; binary/pdf download;
§3a wikilink no-crash). It drives **P8's three-pane shell** (`vault-tree`/`vault-folder-<rel>`/
`vault-file-<rel>`), so it is expected to RUN at the **wave boundary** (after P8 merges), not in
isolation. Syntax-checked (`node --check`) locally.
