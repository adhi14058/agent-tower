# Artifacts v2 — Sharing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let one artifact be referenced from many sessions/features (#18) — human-curated, `createdBy` kept forever, "sharing" = appending to `refs[]`/`features[]` — surfaced as the gallery/drawer "＋ Use in", a borrowed `↗ from <creator>` pill in a session's Artifacts tab, and a ⌘K "link artifact" action.

**Architecture:** A new `POST /api/artifacts/:id/ref` appends a session (and its feature) to the artifact's `meta.json` (atomic) and reindexes. The per-session list endpoint switches from `a.session === id` to `a.refs.includes(id)`, tagging each item `borrowed` (`createdBy !== id`) + `createdByName`. The drawer gains "＋ Use in ▾" (pick a session/feature → ref); the Artifacts tab dashes borrowed pills; ⌘K gains a "link artifact" action. The terminal `/artifact` command is **Theme 2** (command system); this plan ships the API + the ⌘K/drawer surfaces it will call. Depends on the identity plan (id-keyed `meta.json` with `refs[]`/`features[]`).

**Tech Stack:** CJS (`lib/artifacts/**`), TS (`server/**`), React+TS (`web/**`), Playwright e2e.

**Green gate:** `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`

---

## File Structure

**Modify:**
- `lib/artifacts/meta.js` — add `addRef(id, { session, feature })`.
- `server/routes/artifacts.ts` — add `POST /api/artifacts/:id/ref`.
- `lib/artifacts/serve.js:72-90` — per-session list filters on `refs.includes(session)`; tag `borrowed` + `createdByName`.
- `web/src/types.ts` — `Artifact` gains `borrowed?: boolean; createdByName?: string;`.
- `web/src/components/ArtifactDrawer.tsx` — "＋ Use in ▾" button + `onUseIn` prop.
- `web/src/App.tsx` — provide `onUseIn` (dialog.pick → POST ref).
- `web/src/components/tabs/ArtifactsTab.tsx` — dashed `↗ from <creator>` for borrowed pills.
- `web/src/components/CommandPalette.tsx` — a `link-artifact` action item.
- Tests: `test/e2e/artifacts-v2.spec.js`, `test/e2e/gallery.spec.js`, `test/e2e/artifacts-ui.spec.js`.

---

## Task 1: `POST /api/artifacts/:id/ref` appends to meta

**Files:**
- Modify: `lib/artifacts/meta.js`, `server/routes/artifacts.ts`
- Test: `test/e2e/artifacts-v2.spec.js`

- [ ] **Step 1: Write the failing test** (append to `test/e2e/artifacts-v2.spec.js`)

```javascript
test('sharing: POST /api/artifacts/:id/ref appends a session + its feature (idempotent)', async () => {
  const srv = await startServer();
  try {
    const a = await newSession(srv.baseURL, { feature: 'Auth' });
    const b = await newSession(srv.baseURL, { feature: 'Billing' });
    seedStaging(srv.vaultDir, a.id, 'chart', 'index.html', '<h1>chart</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: a.id, slug: 'chart' });
    const aid = aidFor(a.id, 'chart');

    const r = await post(srv.baseURL, `/api/artifacts/${aid}/ref`, { session: b.id });
    expect(r.status).toBe(200);
    const meta = JSON.parse(fs.readFileSync(path.join(srv.vaultDir, 'artifacts', aid, 'meta.json'), 'utf8'));
    expect(meta.refs).toEqual([a.id, b.id]);
    expect(meta.features).toEqual(expect.arrayContaining([a.feature, b.feature]));

    // Idempotent: same ref again → no duplicate.
    await post(srv.baseURL, `/api/artifacts/${aid}/ref`, { session: b.id });
    const meta2 = JSON.parse(fs.readFileSync(path.join(srv.vaultDir, 'artifacts', aid, 'meta.json'), 'utf8'));
    expect(meta2.refs).toEqual([a.id, b.id]);
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/artifacts-v2.spec.js -g "appends a session"`
Expected: FAIL — route is 404.

- [ ] **Step 3: Add `addRef` to `lib/artifacts/meta.js`**

```javascript
const { readSessionMeta } = require('../vault/meta');     // same source registerArtifact uses (verified: lib/vault/meta.js)
const { reindexArtifact } = require('../vault/webindex');

// Append a session (+ its feature) or a bare feature to an artifact's refs/features.
function addRef(aid, { session, feature } = {}) {
  const meta = readArtifactMeta(aid);
  if (!meta) return { ok: false, code: 404, error: 'no such artifact' };
  meta.refs = Array.isArray(meta.refs) ? meta.refs : [meta.createdBy];
  meta.features = Array.isArray(meta.features) ? meta.features : [];
  let fid = feature || null;
  if (session) {
    if (!meta.refs.includes(session)) meta.refs.push(session);
    const sm = readSessionMeta(session) || {};
    if (sm.feature) fid = sm.feature;
  }
  if (fid && !meta.features.includes(fid)) meta.features.push(fid);
  writeArtifactMeta(aid, meta);
  reindexArtifact(aid);
  return { ok: true, meta };
}

module.exports = { readArtifactMeta, writeArtifactMeta, promoteBundle, addRef };
```
(Extend the existing `module.exports` — keep `readArtifactMeta/writeArtifactMeta/promoteBundle` from the identity plan.)

- [ ] **Step 4: Add the route** in `server/routes/artifacts.ts` (above `r.use(artifactsRouter())`)

```typescript
  r.post('/api/artifacts/:id/ref', (req, res) => {
    const { addRef } = require('../../lib/artifacts/meta');
    const out = addRef(req.params.id, req.body || {});
    if (!out.ok) return res.status(out.code || 400).json({ error: out.error });
    deps.broadcastAll({ type: 'artifact', sessionId: out.meta.createdBy, id: out.meta.id, slug: out.meta.slug, title: out.meta.title, entry: out.meta.entry, artifactType: out.meta.type } as any);
    res.json({ ok: true, id: out.meta.id, refs: out.meta.refs });
  });
```

- [ ] **Step 5: Run the test — passes**

Run: `npx playwright test test/e2e/artifacts-v2.spec.js -g "appends a session"`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add lib/artifacts/meta.js server/routes/artifacts.ts test/e2e/artifacts-v2.spec.js
git commit -m "feat(artifacts): POST /api/artifacts/:id/ref appends refs/features (sharing, #18)"
```

---

## Task 2: Per-session list returns owned + borrowed

**Files:**
- Modify: `lib/artifacts/serve.js:72-90`
- Test: `test/e2e/artifacts-v2.spec.js`

- [ ] **Step 1: Write the failing test** (append)

```javascript
test('sharing: a referenced artifact appears in the borrower\'s list tagged borrowed + creator', async () => {
  const srv = await startServer();
  try {
    const a = await newSession(srv.baseURL, { feature: 'Auth' });
    const b = await newSession(srv.baseURL, { feature: 'Billing' });
    seedStaging(srv.vaultDir, a.id, 'chart', 'index.html', '<h1>chart</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: a.id, slug: 'chart' });
    const aid = aidFor(a.id, 'chart');
    await post(srv.baseURL, `/api/artifacts/${aid}/ref`, { session: b.id });

    const ownList = await get(srv.baseURL, '/api/artifacts?session=' + a.id);
    expect(ownList.json.artifacts.find((x) => x.id === aid)).toMatchObject({ borrowed: false });

    const borrowList = await get(srv.baseURL, '/api/artifacts?session=' + b.id);
    const borrowed = borrowList.json.artifacts.find((x) => x.id === aid);
    expect(borrowed).toMatchObject({ borrowed: true, createdBy: a.id });
    expect(typeof borrowed.createdByName).toBe('string');
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/artifacts-v2.spec.js -g "appears in the borrower"`
Expected: FAIL — the list filters `a.session !== session`, so the borrowed artifact is absent from B's list and has no `borrowed` flag.

- [ ] **Step 3: Rewrite the `?session=` branch** in `lib/artifacts/serve.js`

```javascript
    const sMeta = readSessionMeta(session) || {};
    const project = sMeta.project || null;
    const feature = sMeta.feature || null;
    const m2 = getWebIndex();
    const nameOf = (sid) => (m2.sessions[sid] && (m2.sessions[sid].name || m2.sessions[sid].slug)) || sid;
    const items = [];
    for (const a of Object.values(m.artifacts || {})) {
      const refs = Array.isArray(a.refs) ? a.refs : [a.createdBy || a.session];
      if (!refs.includes(session)) continue;
      const createdBy = a.createdBy || a.session;
      items.push({ ...decorate(a), project, feature, borrowed: createdBy !== session, createdByName: nameOf(createdBy) });
    }
    items.sort((a, b) => a.slug.localeCompare(b.slug));
    return res.json({ session, artifacts: items });
```
(Ensure `decorate(a)` passes through `id/createdBy/refs/features` — from the identity plan.)

- [ ] **Step 4: Run the test + typecheck — pass**

Run: `npx playwright test test/e2e/artifacts-v2.spec.js -g "appears in the borrower" && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/artifacts/serve.js test/e2e/artifacts-v2.spec.js
git commit -m "feat(artifacts): per-session list returns refs (owned + borrowed) with creator name"
```

---

## Task 3: Drawer "＋ Use in" + borrowed pills in the Artifacts tab

**Files:**
- Modify: `web/src/types.ts`, `web/src/components/ArtifactDrawer.tsx`, `web/src/App.tsx`, `web/src/components/tabs/ArtifactsTab.tsx`
- Test: `test/e2e/gallery.spec.js`, `test/e2e/artifacts-ui.spec.js`

- [ ] **Step 1: Extend the `Artifact` type** in `web/src/types.ts` — add `borrowed?: boolean; createdByName?: string;`.

- [ ] **Step 2: Add "＋ Use in" to `ArtifactDrawer.tsx`** — new prop + button in the header (before the jump button):

```typescript
// prop: onUseIn?: (a: Artifact) => void
{onUseIn && (
  <button type="button" data-testid="artifact-drawer-usein" onClick={() => onUseIn(artifact)}
    title="Use in a session or feature"
    className="font-mono text-[11px] text-text-2 border border-border-2 rounded-sm px-2 py-0.5 hover:border-accent hover:text-text-1 transition-colors">
    ＋ Use in
  </button>
)}
```

- [ ] **Step 3: Provide `onUseIn` in `App.tsx`** — where `<ArtifactDrawer ... />` is rendered, add:

```typescript
onUseIn={async (a) => {
  const target = await dialog.pick({
    title: `Use "${a.title || a.slug}" in…`,
    options: [
      ...sessions.filter((x) => !x.reserved).map((x) => ({ value: `s:${x.id}`, label: `session: ${x.name || x.label}` })),
      ...features.map((f) => ({ value: `f:${f.id}`, label: `feature: ${f.name}` })),
    ],
  });
  if (!target) return;
  const body = target.startsWith('s:') ? { session: target.slice(2) } : { feature: target.slice(2) };
  await fetch(`/api/artifacts/${a.id}/ref`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}}
```

- [ ] **Step 4: Dash borrowed pills in `ArtifactsTab.tsx`** — where a pill renders, add a borrowed style + tag:

```typescript
// className adds: a.borrowed ? 'border-dashed text-accent' : ''
// and after the title, when borrowed:
{a.borrowed && <span className="ml-1 text-[10px] text-text-3" data-testid="pill-borrowed">↗ from {a.createdByName}</span>}
```

- [ ] **Step 5: Write the e2e test** — share then see the dashed pill (append to `test/e2e/artifacts-ui.spec.js`)

```javascript
test('artifacts tab: a borrowed artifact shows a dashed "↗ from <creator>" pill', async ({ page }) => {
  const srv = await startServer();
  try {
    const a = await newSession(srv.baseURL, { feature: 'Auth' });
    const b = await newSession(srv.baseURL, { feature: 'Billing' });
    seedStaging(srv.vaultDir, a.id, 'chart', 'index.html', '<h1>chart</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: a.id, slug: 'chart' });
    const aid = aidFor(a.id, 'chart');
    await post(srv.baseURL, `/api/artifacts/${aid}/ref`, { session: b.id });

    await page.goto(`${srv.baseURL}/?session=${b.id}`);
    await openArtifactsTab(page, b.id);
    await expect(page.getByTestId('pill-borrowed')).toContainText('↗ from');
  } finally { await srv.stop(); }
});
```

- [ ] **Step 6: Run + commit**

Run: `npx playwright test test/e2e/artifacts-ui.spec.js -g "borrowed artifact" && (cd web && npx tsc -p tsconfig.json --noEmit)`
Expected: PASS.

```bash
git add web/src/types.ts web/src/components/ArtifactDrawer.tsx web/src/App.tsx web/src/components/tabs/ArtifactsTab.tsx test/e2e/artifacts-ui.spec.js
git commit -m "feat(web): drawer ＋Use-in + borrowed ↗from pills (artifact sharing, #18)"
```

---

## Task 4: ⌘K "link artifact" action

**Files:**
- Modify: `web/src/components/CommandPalette.tsx`, `web/src/App.tsx`
- Test: `test/e2e/gallery.spec.js` (or a palette spec)

- [ ] **Step 1: Add an `artifact` palette item kind** in `CommandPalette.tsx` — extend the union + props:

```typescript
type PaletteItem =
  | { kind: 'feature'; id: string; title: string; sub: string; payload: Feature }
  | { kind: 'session'; id: string; title: string; sub: string; payload: SessionSummary }
  | { kind: 'project'; id: string; title: string; sub: string; payload: ProjectSummary }
  | { kind: 'artifact'; id: string; title: string; sub: string; payload: Artifact };
```
Add an `artifacts: Artifact[]` prop + `onLinkArtifact: (a: Artifact) => void`. In `items`, append `...artifacts.map(a => ({ kind:'artifact', id:`art:${a.id}`, title:`🔗 ${a.title || a.slug}`, sub:`link into the active session`, payload:a }))`. In `choose`, add `else if (it.kind === 'artifact') onLinkArtifact(it.payload);`.

- [ ] **Step 2: Wire `App.tsx`** — fetch artifacts for the palette (reuse the gallery feed) and pass the props:

```typescript
const [allArtifacts, setAllArtifacts] = useState<Artifact[]>([]);
useEffect(() => { fetch('/api/artifacts').then((r) => r.json()).then((d) => setAllArtifacts(d.artifacts ?? [])).catch(() => {}); }, [insightsRefresh]);
// <CommandPalette ... artifacts={allArtifacts} onLinkArtifact={async (a) => {
//   if (!activeId) return;
//   await fetch(`/api/artifacts/${a.id}/ref`, { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({ session: activeId }) });
//   setPaletteOpen(false);
// }} />
```

- [ ] **Step 3: Write the test** — ⌘K → pick artifact → it becomes borrowed in the active session (append to `test/e2e/gallery.spec.js` or a palette spec)

```javascript
test('palette: "link artifact" references the artifact into the active session', async ({ page }) => {
  const srv = await startServer();
  try {
    const a = await newSession(srv.baseURL, { feature: 'Auth' });
    const b = await newSession(srv.baseURL, { feature: 'Billing' });
    seedStaging(srv.vaultDir, a.id, 'chart', 'index.html', '<h1>chart</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: a.id, slug: 'chart' });
    await page.goto(`${srv.baseURL}/?session=${b.id}`);
    await page.keyboard.press('Meta+k');
    await page.getByPlaceholder(/command|search/i).fill('chart');
    await page.getByText(/🔗 chart/).click();
    // now it's borrowed in B
    const list = await (await fetch(`${srv.baseURL}/api/artifacts?session=${b.id}`)).json();
    expect(list.artifacts.find((x) => x.slug === 'chart')).toMatchObject({ borrowed: true });
  } finally { await srv.stop(); }
});
```
(Adjust the ⌘K selector / placeholder to the real `CommandPalette` input during execution.)

- [ ] **Step 4: Run the full green gate**

Run: `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src/components/CommandPalette.tsx web/src/App.tsx test/e2e/gallery.spec.js
git commit -m "feat(web): ⌘K \"link artifact\" action references an artifact into the active session"
```

---

## Self-Review

**Spec coverage (§1.7):**
- `refs[]`/`features[]` append, `createdBy` immutable → Task 1 (`addRef`). ✓
- Gallery/drawer "＋ Use in" → Task 3. ✓
- Session-tab dashed `↗ from <creator>` → Tasks 2 (data) + 3 (UI). ✓
- Picker via ⌘K → Task 4. (Terminal `/artifact` is **Theme 2's command system** — the API + ⌘K it calls ship here.) ✓
- Human-curated only (no agent reuse tool) → no MCP changes here. ✓

**Placeholder scan:** none. Execution-time confirmations flagged: `readSessionMeta`'s module (shared with the identity plan), the real ⌘K input placeholder/selector, and that `decorate()` passes `id/createdBy/refs`.

**Type consistency:** `addRef(id, { session, feature })` signature matches the route body; the per-session item shape (`...decorate, project, feature, borrowed, createdByName`) matches the `Artifact` additions (`borrowed?`, `createdByName?`); `onUseIn`/`onLinkArtifact` callback names match across `ArtifactDrawer`, `CommandPalette`, and `App.tsx`; the ref endpoint and all callers use `POST /api/artifacts/:id/ref` with `{ session }` / `{ feature }`.

---

## Theme 1 complete

With this plan, **Theme 1 (Artifacts v2) is fully planned** across four green-gate-shippable plans: **identity → preview surfaces → live-server → sharing**. Recommended execution order is that same sequence (identity is the keystone every other plan builds on). Themes 2–5 become their own plans next.
