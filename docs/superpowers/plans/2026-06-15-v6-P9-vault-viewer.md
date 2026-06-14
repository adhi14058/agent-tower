# P9 — §8d/§8b Vault universal viewer + JSON editor + wikilink fix — Implementation Plan

> **For the plan-lead (wave-execution):** **NO TDD — implement → verify.** **Parallel Wave 4** — verify
> your own files only, do NOT run whole-project typecheck/full suite, do NOT commit. You **implement**
> `<VaultFileViewer>` to the **frozen `VaultFileViewerProps`** in `web/src/types.ts`. The packages
> `highlight.js` + `papaparse` are **already installed by the orchestrator** — import them lazily; do
> **NOT** modify `package.json` or run `npm install`. P8 builds the shell that renders your component.

**Goal:** Build the §8d type-aware renderer registry (every file viewable by extension, lazy-loaded,
degrade-to-download), the §8b JSON editor (highlight · validate-on-save · format · tree⇄raw), and fix
the §3a wikilink null-deref while reimplementing markdown rendering in the viewer.

**Architecture:** `VaultFileViewer` selects a renderer by extension; each heavy renderer is
`React.lazy`-loaded so the base bundle stays lean and a missing renderer degrades to a download link.
The markdown path renders sanitized HTML + clickable `[[wikilinks]]` (calling `props.onLink(target)`),
fixing the loop-variable capture bug by binding the target in a block scope.

**Tech Stack:** React/TS, `highlight.js` (lazy), `papaparse` (lazy), native `<embed>` for PDF, DOMPurify.

## Files
- Create: `web/src/components/VaultFileViewer.tsx`, `web/src/components/JsonEditor.tsx`
- Modify: `web/src/lib/markdown.ts`, `web/src/styles/vault-editor.css`

---

### Task 1: `VaultFileViewer` — the renderer registry (§8d)
**Files:** Create `web/src/components/VaultFileViewer.tsx`.

- [ ] **Step 1:** Implement `VaultFileViewer(props: VaultFileViewerProps)`. When `relPath == null` →
  empty state. Else classify by extension and render via a registry:
  - **md** → rendered markdown (Task 3) + `[[wikilinks]]`
  - **json** → `<JsonEditor>` (Task 2)
  - **image** (png/jpg/jpeg/gif/webp/avif) → `<img>`; **svg** → sanitized inline render + a "source" toggle
  - **html** → sandboxed `<iframe>` preview (served via the vault raw endpoint) + a "source" toggle
  - **pdf** → `<embed type="application/pdf" src=…>` (native; no package)
  - **csv/tsv** → table view (lazy `papaparse`)
  - **code** (ts/js/tsx/py/sh/css/yaml/yml/toml/xml/log/txt) → syntax-highlighted view (lazy
    `highlight.js`) + inline edit (textarea) + save
  - **binary/unknown** → metadata (size/type) + a **download** link (`/api/vault/<rel>?raw=1`)
- [ ] **Step 2: Lazy-load** the heavy renderers (`highlight.js`, `papaparse`, the JSON editor) with
  `React.lazy` + `Suspense`, so the base bundle stays lean; if a dynamic import fails, degrade to the
  download view. Fetch file bytes/text from the existing vault file endpoint.
- [ ] **Step 3: Save path** — for editable text/json/code, on save PUT/POST to the existing vault write
  endpoint, then call `props.onSaved?.(relPath)` so the shell refreshes. Surface write errors inline.
- [ ] **Step 4: Verify** typecheck at the wave boundary.

### Task 2: `JsonEditor` (§8b)
**Files:** Create `web/src/components/JsonEditor.tsx`; Modify `web/src/styles/vault-editor.css`.

- [ ] **Step 1:** Build a light JSON editor: syntax highlight (lazy `highlight.js` json mode over a
  `<pre>` mirror, or a highlighted read view + editable textarea), **validate-on-save** (`JSON.parse`;
  on error show the message + line and **block** the write), a **format / pretty-print** action
  (`JSON.stringify(parsed, null, 2)`), and a **tree ⇄ raw** toggle (a collapsible object/array tree
  view vs the raw text). Keep it light per spec — no CodeMirror.
- [ ] **Step 2:** Add the editor's CSS to `vault-editor.css` (token-driven colors so P15 restyles).
- [ ] **Step 3: Verify** typecheck (wave boundary); manual: invalid JSON blocks save with a clear error;
  format pretty-prints; tree⇄raw toggles.

### Task 3: Markdown rendering + §3a wikilink fix
**Files:** `web/src/lib/markdown.ts` (and the md branch of `VaultFileViewer`).

- [ ] **Step 1:** Render md to sanitized HTML via the existing `renderMarkdown` (DOMPurify). Then
  post-process `[[wikilink]]` text into clickable buttons that call `props.onLink(target)`. **Fix §3a**
  by binding the captured group in a block-scoped const inside the loop (the old bug captured the loop
  variable `m`, which is `null` after the `while ((m = re.exec(text)) !== null)` loop exits):
```ts
let m: RegExpExecArray | null;
while ((m = re.exec(text)) !== null) {
  const target = m[1];                 // block-scoped — NOT the loop variable
  const btn = document.createElement('button');
  btn.textContent = `[[${target}]]`;
  btn.onclick = () => onLink?.(target.trim());
  // …insert btn in place of the matched text…
}
```
- [ ] **Step 2:** If `renderMarkdown` already lives in `markdown.ts`, keep its signature stable
  (ArtifactViewer also uses it — do NOT break that consumer). Put the wikilink post-process in the
  viewer or a small exported helper.
- [ ] **Step 3: Verify** clicking a `[[wikilink]]` in a rendered note calls `onLink` with the correct
  target and does NOT throw "Cannot read properties of null (reading '1')".

### Task 4: Acceptance
- [ ] **Step 1:** Extend `vault-formats.spec.js` / `vault-ui.spec.js`: each file type renders (md/json/
  image/svg/html/csv/code/pdf-or-binary-download); invalid JSON blocks save; a wikilink click navigates
  without the null-deref crash. (Run only if the spec boots cleanly in isolation; else wave boundary.)

## REVIEW-ME guidance
- Lazy-loading + degrade-to-download choices and the "code" extension set are judgment calls — record
  them. If a renderer package is unexpectedly heavy, prefer native browser capability (PDF `<embed>`).
- Keep `renderMarkdown`'s existing contract intact (ArtifactViewer depends on it).

## Self-review
- Every file type is viewable (nothing a dead end); JSON editor validates/formats/toggles; §3a fixed;
  heavy renderers lazy-loaded; implements the frozen `VaultFileViewerProps`; no `package.json` edits.
