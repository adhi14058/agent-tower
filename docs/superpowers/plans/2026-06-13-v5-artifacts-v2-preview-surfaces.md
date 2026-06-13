# Artifacts v2 — Preview Surfaces Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the one shared `<ArtifactViewer>` four "homes" (inline · expanded panel · open-in-main · fullscreen) via a small toolbar, and replace the hand-rolled markdown with one sanitized renderer (markdown-it + DOMPurify) used everywhere md is shown — including the Vault preview (fixing #5/#15's quality side and #6/#14a).

**Architecture:** Today `ArtifactViewer` renders inline-only with a deliberately tiny hand-rolled `Markdown`. This plan (a) adds `markdown-it` + `dompurify` and a single `renderMarkdown(src) → sanitized HTML` used by the viewer and the Vault preview; (b) adds a viewer toolbar (`⤢` expand panel · `⧉` open-in-main · `⛶` fullscreen) wired through two tiny pub/sub buses, mirroring the existing `artifactDrawer` bus; (c) renders the "open-in-main" home as an **overlay over the live `Terminals`** (terminal hidden-not-disposed, preserving the attach-once replay invariant), exactly like the existing `FeatureBoard` overlay. Depends on the identity plan (id-keyed `Artifact`).

**Tech Stack:** React+TS+Vite (`web/**`), Playwright e2e. New deps: `markdown-it`, `dompurify` (+ `@types/markdown-it`, `@types/dompurify`).

**Green gate:** `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`

---

## File Structure

**Create:**
- `web/src/lib/markdown.ts` — `renderMarkdown(src): string` (markdown-it → DOMPurify). One responsibility: safe md→html.
- `web/src/lib/previewHome.ts` — pub/sub for "open in main" + "expand panel" (mirrors `artifactDrawer.ts`).
- `web/src/components/MainArtifactOverlay.tsx` — the open-in-main overlay (viewer over the live terminals).

**Modify:**
- `web/package.json` — add the deps.
- `web/src/components/ArtifactViewer.tsx` — drop the hand-rolled `Markdown`; use `renderMarkdown`; add the toolbar (`controls` prop).
- `web/src/pages/VaultPage.tsx` — `renderPreview` uses `renderMarkdown` (wikilinks preserved).
- `web/src/App.tsx` — subscribe to `previewHome`; render `MainArtifactOverlay`; widen panel on "expand".
- `web/src/components/ArtifactDrawer.tsx` — add a `fullscreen` width state for `⛶`.
- `web/src/components/tabs/ArtifactsTab.tsx` — pass inline `controls` to the viewer.
- Tests: `test/e2e/artifacts-ui.spec.js`, `test/e2e/gallery.spec.js`, `test/e2e/vault.spec.js` (preview).

---

## Task 1: One sanitized markdown renderer

**Files:**
- Modify: `web/package.json`
- Create: `web/src/lib/markdown.ts`
- Modify: `web/src/components/ArtifactViewer.tsx:69-96` (replace `inlineMd` + `Markdown`)
- Test: `test/e2e/artifacts-ui.spec.js`

- [ ] **Step 1: Add deps**

Run: `cd web && npm install markdown-it dompurify && npm install -D @types/markdown-it @types/dompurify`
Expected: `web/package.json` gains `markdown-it`, `dompurify` under deps and the `@types/*` under devDeps.

- [ ] **Step 2: Write the failing test** — a markdown artifact with a GFM table renders a real `<table>` (the hand-rolled renderer can't). Append to `test/e2e/artifacts-ui.spec.js`:

```javascript
test('artifacts tab: md renders via markdown-it (a GFM table becomes a <table>)', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    // seed + register an md artifact containing a pipe table
    seedStaging(srv.vaultDir, s.id, 'tbl', 'note.md', '| a | b |\n|---|---|\n| 1 | 2 |\n');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'tbl', entry: 'note.md' });
    await page.goto(`${srv.baseURL}/?session=${s.id}`);
    await openArtifactsTab(page, s.id);              // existing helper in this spec
    await page.getByTestId('artifact-md').waitFor();
    await expect(page.locator('[data-testid="artifact-md"] table')).toBeVisible();
    await expect(page.locator('[data-testid="artifact-md"] td')).toContainText(['1', '2']);
  } finally { await srv.stop(); }
});
```
(Reuse the spec's existing `startServer`/`newSession`/`seedStaging`/`openArtifactsTab` helpers; add `seedStaging` if this spec doesn't already have it — same body as in `artifacts-v2.spec.js`.)

- [ ] **Step 3: Run it to confirm it fails**

Run: `npx playwright test test/e2e/artifacts-ui.spec.js -g "md renders via markdown-it"`
Expected: FAIL — the hand-rolled `Markdown` emits `<p>` only; no `<table>`.

- [ ] **Step 4: Create `web/src/lib/markdown.ts`**

```typescript
import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';

// One markdown renderer for the whole app (artifact viewer, vault preview, main pane).
// html:false drops raw inline HTML; DOMPurify sanitizes the rendered output. The result
// is safe for dangerouslySetInnerHTML. linkify + GFM-ish tables/breaks are on.
const md = new MarkdownIt({ html: false, linkify: true, breaks: true, typographer: false });

export function renderMarkdown(src: string): string {
  return DOMPurify.sanitize(md.render(src || ''));
}
```

- [ ] **Step 5: Replace the hand-rolled renderer in `ArtifactViewer.tsx`** — delete `inlineMd` (lines ~52-66) and the `Markdown` component (lines ~69-96), and add:

```typescript
import { renderMarkdown } from '../lib/markdown';

function Markdown({ text }: { text: string }) {
  return (
    <div
      data-testid="artifact-md"
      className="markdown text-text-1 text-xs p-3 font-ui"
      dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }}
    />
  );
}
```
(The existing `{text.kind === 'ready' && mode === 'md' && <Markdown text={text.value} />}` call site is unchanged. `dangerouslySetInnerHTML` is safe here because the HTML is DOMPurify-sanitized.)

- [ ] **Step 6: Run the test — passes**

Run: `npx playwright test test/e2e/artifacts-ui.spec.js -g "md renders via markdown-it" && (cd web && npx tsc -p tsconfig.json --noEmit)`
Expected: PASS + clean typecheck.

- [ ] **Step 7: Commit**

```bash
git add web/package.json web/package-lock.json web/src/lib/markdown.ts web/src/components/ArtifactViewer.tsx test/e2e/artifacts-ui.spec.js
git commit -m "feat(web): one sanitized markdown renderer (markdown-it + DOMPurify) in the artifact viewer"
```

---

## Task 2: Vault preview uses the shared renderer (#5/#15 quality)

**Files:**
- Modify: `web/src/pages/VaultPage.tsx:568-595` (`renderPreview`)
- Test: `test/e2e/vault.spec.js`

- [ ] **Step 1: Write the failing test** — vault md preview renders a table + keeps `[[links]]` clickable. Append to `test/e2e/vault.spec.js`:

```javascript
test('vault preview: md renders via the shared renderer (table) and [[links]] stay clickable', async ({ page }) => {
  const srv = await startServer();
  try {
    // seed a note in the vault and open it in the Vault page
    const rel = 'memory/project/demo/note.md';
    writeVaultFile(srv.vaultDir, rel, '| a | b |\n|---|---|\n| 1 | 2 |\n\nSee [[webhooks]].\n'); // helper in this spec
    await page.goto(`${srv.baseURL}/`);
    await openVaultFile(page, rel);                  // existing helper
    await page.getByTestId('vault-mode-preview').click();
    await expect(page.locator('[data-testid="vault-preview"] table')).toBeVisible();
    await expect(page.getByTestId('vault-preview-link')).toContainText('[[webhooks]]');
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/vault.spec.js -g "md renders via the shared renderer"`
Expected: FAIL — `renderPreview` splits on blank lines into `<p>`/`<h3>` only; no `<table>`.

- [ ] **Step 3: Rewrite `renderPreview` in `VaultPage.tsx`** to use the shared renderer, then re-attach wikilink click handling over the rendered HTML:

```typescript
import { renderMarkdown } from '../lib/markdown';

function renderPreview(host: HTMLElement, md: string, onLink: (target: string) => void): void {
  const { body } = parseFrontmatter(md);
  host.innerHTML = renderMarkdown(body);          // sanitized
  // Re-tokenise [[links]] in the rendered text nodes into clickable buttons.
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (/\[\[[^\]]+\]\]/.test(n.nodeValue || '')) targets.push(n as Text);
  }
  for (const node of targets) {
    const text = node.nodeValue || '';
    const frag = document.createDocumentFragment();
    const re = /\[\[([^\]]+)\]\]/g; let last = 0; let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const a = document.createElement('button');
      a.textContent = `[[${m[1]}]]`;
      a.className = 'vault-preview-link';
      a.setAttribute('data-testid', 'vault-preview-link');
      a.onclick = () => onLink(m![1].trim());
      frag.appendChild(a);
      last = m.index + m[0].length;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    node.parentNode?.replaceChild(frag, node);
  }
}
```
(`parseFrontmatter`/`unescapeMd` imports that become unused can be cleaned up; keep `parseFrontmatter`.)

- [ ] **Step 4: Run the test + typecheck**

Run: `npx playwright test test/e2e/vault.spec.js -g "md renders via the shared renderer" && (cd web && npx tsc -p tsconfig.json --noEmit)`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src/pages/VaultPage.tsx test/e2e/vault.spec.js
git commit -m "feat(web): vault markdown preview uses the shared sanitized renderer (#5/#15)"
```

---

## Task 3: "Open in main" — viewer over the live terminals (#6)

**Files:**
- Create: `web/src/lib/previewHome.ts`, `web/src/components/MainArtifactOverlay.tsx`
- Modify: `web/src/components/ArtifactViewer.tsx` (toolbar), `web/src/components/tabs/ArtifactsTab.tsx` (controls), `web/src/App.tsx` (overlay + subscribe)
- Test: `test/e2e/artifacts-ui.spec.js`

- [ ] **Step 1: Create the bus `web/src/lib/previewHome.ts`**

```typescript
import type { Artifact } from '../types';

type MainListener = (a: Artifact | null) => void;
type ExpandListener = () => void;
const mainL = new Set<MainListener>();
const expandL = new Set<ExpandListener>();

export function openInMain(a: Artifact): void { for (const fn of [...mainL]) fn(a); }
export function closeMain(): void { for (const fn of [...mainL]) fn(null); }
export function onMainArtifact(fn: MainListener): () => void { mainL.add(fn); return () => mainL.delete(fn); }

export function requestExpandPanel(): void { for (const fn of [...expandL]) fn(); }
export function onExpandPanel(fn: ExpandListener): () => void { expandL.add(fn); return () => expandL.delete(fn); }
```

- [ ] **Step 2: Add a `controls` toolbar to `ArtifactViewer.tsx`** — extend the props and the viewer bar:

```typescript
import { openInMain, requestExpandPanel } from '../lib/previewHome';
import { openArtifactDrawer } from '../lib/artifactDrawer';

export default function ArtifactViewer({ artifact, controls }: { artifact: Artifact; controls?: ('expand' | 'main' | 'fullscreen')[] }) {
  // ...existing mode/src/text logic unchanged...
  // In the viewer bar (the filename row), before the mode badge, add:
  //   {controls?.includes('expand') && <button data-testid="viewer-expand" title="Expand panel" onClick={requestExpandPanel}>⤢</button>}
  //   {controls?.includes('main') && <button data-testid="viewer-main" title="Open in main" onClick={() => openInMain(artifact)}>⧉</button>}
  //   {controls?.includes('fullscreen') && <button data-testid="viewer-fullscreen" title="Fullscreen" onClick={() => openArtifactDrawer(artifact)}>⛶</button>}
}
```
Render the buttons with the same classes as the drawer header buttons (`font-mono text-[11px] text-text-2 border border-border-2 rounded-sm px-2 py-0.5 hover:border-accent`).

- [ ] **Step 3: Pass inline controls from `ArtifactsTab.tsx`** — where it renders `<ArtifactViewer artifact={sel} />`, change to:

```typescript
<ArtifactViewer artifact={sel} controls={['expand', 'main', 'fullscreen']} />
```

- [ ] **Step 4: Create `MainArtifactOverlay.tsx`**

```typescript
import type { Artifact } from '../types';
import ArtifactViewer from './ArtifactViewer';
import { closeMain } from '../lib/previewHome';
import { openArtifactDrawer } from '../lib/artifactDrawer';

export default function MainArtifactOverlay({ artifact }: { artifact: Artifact }) {
  return (
    <div className="absolute inset-0 z-10 flex flex-col bg-bg-0" data-testid="main-artifact-overlay">
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-border-1 shrink-0">
        <span className="font-mono text-text-2 text-xs truncate">{artifact.title || artifact.slug}</span>
        <div className="ml-auto flex items-center gap-1.5">
          <button data-testid="main-fullscreen" title="Fullscreen" onClick={() => openArtifactDrawer(artifact)}
            className="font-mono text-[11px] text-text-2 border border-border-2 rounded-sm px-2 py-0.5 hover:border-accent">⛶</button>
          <button data-testid="main-close" title="Back to terminal" onClick={closeMain}
            className="font-mono text-[11px] text-text-2 border border-border-2 rounded-sm px-2 py-0.5 hover:border-accent">✕</button>
        </div>
      </div>
      <div className="flex-1 min-h-0"><ArtifactViewer artifact={artifact} /></div>
    </div>
  );
}
```

- [ ] **Step 5: Wire it into `App.tsx`** — add state + subscription near the other drawer state, and render the overlay inside the terminals column (the `relative` div that already hosts `Terminals` + `FeatureBoard`):

```typescript
const [mainArtifact, setMainArtifact] = useState<Artifact | null>(null);
useEffect(() => onMainArtifact(setMainArtifact), []);
useEffect(() => onExpandPanel(() => { setPanelCollapsed(false); setPanelW((w) => Math.max(w, 560)); persist(PANEL_KEY, 560); }), []);
```
And in the render, right after `<Terminals .../>` (siblings under the same `relative` div, before/after the FeatureBoard overlay):

```tsx
{mainArtifact && <MainArtifactOverlay artifact={mainArtifact} />}
```
(`Terminals` stays mounted underneath — hidden, alive — so the attach-once replay is preserved.) Import `MainArtifactOverlay`, `onMainArtifact`, `onExpandPanel`.

- [ ] **Step 6: Write the e2e test** — append to `test/e2e/artifacts-ui.spec.js`:

```javascript
test('artifacts tab: ⧉ opens the artifact in the main pane over the (still-mounted) terminal', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedStaging(srv.vaultDir, s.id, 'rep', 'index.html', '<h1>main-pane</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'rep' });
    await page.goto(`${srv.baseURL}/?session=${s.id}`);
    await openArtifactsTab(page, s.id);
    await page.getByTestId('viewer-main').click();
    await expect(page.getByTestId('main-artifact-overlay')).toBeVisible();
    // the terminal node is still in the DOM (hidden, not disposed)
    await expect(page.locator(`[data-testid="terminal-${s.id}"]`)).toHaveCount(1);
    await page.getByTestId('main-close').click();
    await expect(page.getByTestId('main-artifact-overlay')).toHaveCount(0);
  } finally { await srv.stop(); }
});
```
(Adjust the terminal selector to the real `data-testid` used by `Terminals`/`Terminal` — confirm during execution; `terminal-<id>` is the expected convention.)

- [ ] **Step 7: Run + commit**

Run: `npx playwright test test/e2e/artifacts-ui.spec.js -g "opens the artifact in the main pane" && (cd web && npx tsc -p tsconfig.json --noEmit)`
Expected: PASS.

```bash
git add web/src/lib/previewHome.ts web/src/components/MainArtifactOverlay.tsx web/src/components/ArtifactViewer.tsx web/src/components/tabs/ArtifactsTab.tsx web/src/App.tsx test/e2e/artifacts-ui.spec.js
git commit -m "feat(web): open-in-main artifact home (viewer over live terminals) + viewer toolbar (#6)"
```

---

## Task 4: Fullscreen + expand-panel homes (#14a)

**Files:**
- Modify: `web/src/components/ArtifactDrawer.tsx:11-90` (fullscreen width)
- Test: `test/e2e/gallery.spec.js`

- [ ] **Step 1: Add a fullscreen width to the drawer** — the `⛶` path reuses the drawer but at full width. Change the panel width classes to support a `fullscreen` flag driven by the expand toggle reaching 100vw. Simplest: when `expanded`, use `w-screen` instead of `w-[92vw]`:

```typescript
className={`relative h-full bg-bg-1 border-l border-border-1 shadow-2xl flex flex-col min-w-0 transition-[width] duration-150 ${expanded ? 'w-screen' : 'w-[640px] max-w-[92vw]'}`}
```
The existing `⤢` button toggles `expanded`; `data-testid="artifact-drawer-panel"` already exposes `data-expanded`. (Open-in-main's `⛶` calls `openArtifactDrawer(artifact)`; the user expands to fullscreen with `⤢`.)

- [ ] **Step 2: Write the failing test** — append to `test/e2e/gallery.spec.js`:

```javascript
test('gallery: drawer ⤢ expands to full-window (w-screen)', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedStaging(srv.vaultDir, s.id, 'g', 'index.html', '<h1>g</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'g' });
    await page.goto(`${srv.baseURL}/#gallery`);
    await openGalleryDrawer(page);                   // existing helper: clicks first card
    const panel = page.getByTestId('artifact-drawer-panel');
    await expect(panel).toHaveAttribute('data-expanded', 'false');
    await page.getByTestId('artifact-drawer-expand').click();
    await expect(panel).toHaveAttribute('data-expanded', 'true');
    const box = await panel.boundingBox();
    expect(box.width).toBeGreaterThan(page.viewportSize().width * 0.98); // ~full window
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2b: Run it to confirm it fails**

Run: `npx playwright test test/e2e/gallery.spec.js -g "expands to full-window"`
Expected: FAIL — old expanded width was `92vw` (≤0.93 of viewport), not ≥0.98.

- [ ] **Step 3: (implementation done in Step 1) Run the test — passes**

Run: `npx playwright test test/e2e/gallery.spec.js -g "expands to full-window"`
Expected: PASS.

- [ ] **Step 4: Run the full green gate**

Run: `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src/components/ArtifactDrawer.tsx test/e2e/gallery.spec.js
git commit -m "feat(web): fullscreen artifact home (drawer ⤢ → full window) (#14a)"
```

---

## Self-Review

**Spec coverage (§1.5):**
- One sanitized md renderer everywhere → Tasks 1 (viewer) + 2 (vault). ✓
- Four homes — inline (existing), open-in-main (#6) Task 3, fullscreen (#14a) Task 4, expanded-panel via `⤢`/`requestExpandPanel` Tasks 3–4. ✓
- Auto-open inline default → already shipped (the `{type:'artifact'}` WS frame drives `ArtifactsTab`; unchanged). No task needed; covered by the existing `artifacts-ui` auto-open test.
- "open-in-main keeps the terminal alive" (attach-once invariant) → Task 3 renders the overlay as a sibling over the still-mounted `Terminals`, asserted by the terminal-count check. ✓

**Placeholder scan:** none — every step has code or an exact command + expected result. Two selectors (`terminal-<id>`, `openGalleryDrawer`/`openVaultFile`/`openArtifactsTab` helpers) are flagged to confirm against the real testids/helpers during execution.

**Type consistency:** `renderMarkdown(src: string): string` used identically in `ArtifactViewer` and `VaultPage`; `Artifact` is the id-keyed type from the identity plan; `openInMain`/`onMainArtifact`/`requestExpandPanel`/`onExpandPanel` names match across `previewHome.ts`, `ArtifactViewer`, `MainArtifactOverlay`, and `App.tsx`.

**Dependency note:** `web/package.json` had no markdown/sanitizer lib; Task 1 adds `markdown-it` + `dompurify` (+ types). `dangerouslySetInnerHTML` is used only on DOMPurify-sanitized output (security note honored).
