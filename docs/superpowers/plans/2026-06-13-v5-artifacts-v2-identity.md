# Artifacts v2 — Identity Refactor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make artifacts first-class, id-keyed entities living at `vault/artifacts/<id>/` (with their own `meta.json` carrying `createdBy` + `refs[]`), so the resume-orphaning bug is structurally impossible and sharing becomes a list-append.

**Architecture:** Today an artifact is owned by its on-disk path `sessions/<id>/artifacts/<slug>/` and keyed `<session>/<slug>` in `web.json`. This refactor keeps that location as a **transient staging dir** (still `FLEET_ARTIFACTS_DIR`, written by the agent + the PostToolUse hook), but on registration it **promotes** the bundle into `vault/artifacts/<artifactId>/` and writes a `meta.json`. The artifact id is **deterministic** — `sha1(createdBy + ':' + slug).slice(0,12)` — so re-registration and the dual registration paths converge on one entry. `web.json.artifacts{}` re-keys by `<artifactId>`; the file/thumb routes go flat-by-id; `resume` rehydrates the dormant session row (same id) instead of minting a new UUID. This is the first of four Theme-1 plans (identity → preview surfaces → live-server → sharing).

**Tech Stack:** Node + CommonJS (`lib/**`), TypeScript via `tsx` (`server/**`), React+TS+Vite (`web/**`), Playwright e2e (`test/e2e/*.spec.js`) booting the real server with `CMD=cat` + a hermetic temp vault. **No unit tests — end-to-end only.**

**Green gate (must pass before each commit's task is "done"):**
`npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`

**Fresh-start invariant:** existing `sessions/*/artifacts/` are NOT migrated. The new index scans only `vault/artifacts/`, so legacy bundles are simply ignored.

---

## File Structure

**Create:**
- `lib/artifacts/id.js` — `artifactId(createdBy, slug)`: the deterministic id (one responsibility: id derivation).
- `lib/artifacts/meta.js` — read/write `vault/artifacts/<id>/meta.json` + promote a staged bundle.
- `test/e2e/artifacts-v2.spec.js` — the new identity behaviors (promotion, id-keying, resume-survival, fresh-start).

**Modify:**
- `lib/vault/layout.js` — add id-keyed store resolvers (`artifactStoreRoot`, `artifactStoreDir`, `artifactMetaPath`).
- `lib/artifacts/index.js` — `registerArtifact` promotes to the store + stamps meta + returns the id.
- `lib/artifacts/serve.js` — file/thumb/list/gallery routes go id-keyed; records carry `id/createdBy/refs/features`.
- `lib/artifacts/thumbnail.js` — render from the id-keyed store dir.
- `lib/vault/webindex.js` — scan `vault/artifacts/*/meta.json`, key by id; drop the session-nested artifact scan.
- `server/routes/sessions.ts` — `resume` reuses the dormant `id`.
- `server/routes/artifacts.ts` — broadcast envelope + response carry `id`.
- `web/src/types.ts` — `Artifact` gains `id/createdBy/refs/features`; `ArtifactMessage` gains `id`.
- `web/src/components/ArtifactViewer.tsx` — `artifactFileSrc`/`artifactThumbSrc` build id-keyed URLs.
- `web/src/components/tabs/ArtifactsTab.tsx` — select/auto-open by id.
- `web/src/components/ArtifactDrawer.tsx` — uses id (no behavior change beyond URL via the viewer).
- `web/src/pages/GalleryPage.tsx` — the `session` facet filters on `createdBy`.
- `test/e2e/artifacts.spec.js`, `test/e2e/artifacts-ui.spec.js`, `test/e2e/gallery.spec.js` — update `fileUrl`/expectations to id-keyed.

---

## Task 1: Deterministic id + meta module + store resolvers

**Files:**
- Create: `lib/artifacts/id.js`, `lib/artifacts/meta.js`
- Modify: `lib/vault/layout.js:18-23`
- Test: `test/e2e/artifacts-v2.spec.js`

- [ ] **Step 1: Write the failing test** (new file `test/e2e/artifacts-v2.spec.js`)

```javascript
// Artifacts v2 — identity refactor. Artifacts are first-class id-keyed entities at
// vault/artifacts/<id>/{meta.json,<entry>,thumb.png}; the session dir is transient staging.
// Fixture-based (no live html-over-md); thumbnails disabled by harness default.
const { test, expect } = require('@playwright/test');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server');

const CWD = process.cwd();

async function post(baseURL, p, body) {
  const res = await fetch(`${baseURL}${p}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function get(baseURL, p) {
  const res = await fetch(`${baseURL}${p}`);
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function newSession(baseURL, extra) {
  const r = await post(baseURL, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) });
  expect(r.status).toBe(201);
  return r.json;
}
// Mirror the server's deterministic id so tests can resolve store paths.
const aidFor = (createdBy, slug) =>
  crypto.createHash('sha1').update(`${createdBy}:${slug}`).digest('hex').slice(0, 12);
// Staging slug dir (what FLEET_ARTIFACTS_DIR + the hook write to).
function seedStaging(vaultDir, id, slug, name, content = '<h1>fixture</h1>') {
  const dir = path.join(vaultDir, 'sessions', id, 'artifacts', slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), content);
  return dir;
}
const storeDir = (vaultDir, aid) => path.join(vaultDir, 'artifacts', aid);

test('register promotes a staged bundle to vault/artifacts/<id>/ with meta + is idempotent', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedStaging(srv.vaultDir, s.id, 'brief', 'index.html', '<h1>brief</h1>');

    const r = await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'brief' });
    expect(r.status).toBe(200);
    const aid = aidFor(s.id, 'brief');
    expect(r.json.id).toBe(aid);

    // Promoted into the id-keyed store, with meta; staging slug dir is gone.
    expect(fs.existsSync(path.join(storeDir(srv.vaultDir, aid), 'index.html'))).toBe(true);
    const meta = JSON.parse(fs.readFileSync(path.join(storeDir(srv.vaultDir, aid), 'meta.json'), 'utf8'));
    expect(meta).toMatchObject({ id: aid, slug: 'brief', type: 'html', entry: 'index.html', createdBy: s.id });
    expect(meta.refs).toEqual([s.id]);
    expect(meta.features).toEqual([s.feature]);
    expect(fs.existsSync(path.join(srv.vaultDir, 'sessions', s.id, 'artifacts', 'brief'))).toBe(false);

    // Idempotent: re-seed + re-register the same (session, slug) → same id, ONE store entry.
    seedStaging(srv.vaultDir, s.id, 'brief', 'index.html', '<h1>brief v2</h1>');
    const r2 = await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'brief' });
    expect(r2.json.id).toBe(aid);
    const list = await get(srv.baseURL, '/api/artifacts');
    expect(list.json.artifacts.filter((a) => a.id === aid)).toHaveLength(1);
    expect(fs.readFileSync(path.join(storeDir(srv.vaultDir, aid), 'index.html'), 'utf8')).toContain('brief v2');
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/artifacts-v2.spec.js -g "promotes a staged bundle"`
Expected: FAIL — `r.json.id` is `undefined` (current `registerArtifact` returns `{ ok, slug, scope }`, no id; nothing is promoted).

- [ ] **Step 3: Create `lib/artifacts/id.js`**

```javascript
// Deterministic artifact id: stable across re-registration and the dual registration
// paths (explicit POST + the *.html PostToolUse hook), so they converge on one entry.
const crypto = require('crypto');

function artifactId(createdBy, slug) {
  if (!createdBy || !slug) throw new Error('artifactId requires createdBy + slug');
  return crypto.createHash('sha1').update(`${createdBy}:${slug}`).digest('hex').slice(0, 12);
}

module.exports = { artifactId };
```

- [ ] **Step 4: Add id-keyed store resolvers to `lib/vault/layout.js`** (after line 23, alongside the existing session/staging resolvers — keep those: they are the staging dir behind `FLEET_ARTIFACTS_DIR`)

```javascript
// Artifacts v2 store (first-class, id-keyed). `artifactsDir(id)`/`artifactDir(id,slug)`
// above remain the per-session STAGING dir (FLEET_ARTIFACTS_DIR); these are the promoted home.
function artifactStoreRoot() { return j('artifacts'); }                       // vault/artifacts
function artifactStoreDir(aid) { return path.join(artifactStoreRoot(), sanitizeSeg(aid)); }
function artifactMetaPath(aid) { return path.join(artifactStoreDir(aid), 'meta.json'); }
```

Add `artifactStoreRoot, artifactStoreDir, artifactMetaPath` to this module's `module.exports`.

- [ ] **Step 5: Create `lib/artifacts/meta.js`** (read/write meta + promote a staged bundle)

```javascript
const fs = require('fs');
const path = require('path');
const { artifactStoreDir, artifactMetaPath } = require('../vault/layout');
const { atomicWrite } = require('../vault/atomic');

function readArtifactMeta(aid) {
  try { return JSON.parse(fs.readFileSync(artifactMetaPath(aid), 'utf8')); } catch { return null; }
}

function writeArtifactMeta(aid, meta) {
  atomicWrite(artifactMetaPath(aid), JSON.stringify(meta, null, 2));
}

// Move a staged slug dir (sessions/<sid>/artifacts/<slug>/) into vault/artifacts/<aid>/,
// replacing any prior bundle (idempotent re-register). Same filesystem → rename is atomic.
function promoteBundle(stagingDir, aid) {
  const dest = artifactStoreDir(aid);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(stagingDir, dest);
  return dest;
}

module.exports = { readArtifactMeta, writeArtifactMeta, promoteBundle };
```

- [ ] **Step 6: Run the test — still fails at registration** (registerArtifact not yet rewritten). That's expected; Task 1 ships the primitives. Verify they load:

Run: `node -e "require('./lib/artifacts/id').artifactId('s','x'); require('./lib/artifacts/meta'); require('./lib/vault/layout').artifactStoreDir('abc'); console.log('ok')"`
Expected: prints `ok` (modules load, resolvers return paths).

- [ ] **Step 7: Commit**

```bash
git add lib/artifacts/id.js lib/artifacts/meta.js lib/vault/layout.js test/e2e/artifacts-v2.spec.js
git commit -m "feat(artifacts): deterministic id + store resolvers + meta module (v2 primitives)"
```

---

## Task 2: `registerArtifact` promotes to the store + stamps meta

**Files:**
- Modify: `lib/artifacts/index.js:75-128` (the `registerArtifact` body)
- Test: `test/e2e/artifacts-v2.spec.js` (the Task-1 test now drives this)

- [ ] **Step 1: Rewrite `registerArtifact`** — replace the body from `const artifactsRoot = artifactsDir(session);` through the `return { ok: true, record, scope }` with:

```javascript
  // Staging bundle the agent (or the PostToolUse hook) wrote under FLEET_ARTIFACTS_DIR.
  const stagingDir = artifactDir(session, slug);            // sessions/<id>/artifacts/<slug>
  const stagingRoot = artifactsDir(session);
  const entryAbs = path.join(stagingDir, entry);

  // Path-traversal guard (resolve-based) on the STAGING dir.
  const resolvedDir = path.resolve(stagingDir);
  const resolvedRoot = path.resolve(stagingRoot);
  if (resolvedDir !== resolvedRoot && !resolvedDir.startsWith(resolvedRoot + path.sep)) {
    return { ok: false, code: 400, error: 'slug escapes the artifacts dir' };
  }
  let st;
  try { st = fs.statSync(entryAbs); } catch { st = null; }
  if (!st || !st.isFile()) {
    return { ok: false, code: 404, error: `artifact entry not found: ${slug}/${entry}` };
  }
  try {
    const realEntry = fs.realpathSync(entryAbs);
    const realRoot = fs.realpathSync(stagingRoot);
    if (!realEntry.startsWith(realRoot + path.sep)) {
      return { ok: false, code: 400, error: 'artifact escapes the artifacts dir' };
    }
  } catch { /* parent vanished mid-check */ }

  // Promote: deterministic id from (createdBy, slug); move the bundle into vault/artifacts/<id>/.
  const id = artifactId(session, slug);
  const prior = readArtifactMeta(id);
  promoteBundle(stagingDir, id);
  const meta = {
    id, slug, type, entry, title,
    createdBy: session,
    refs: prior && Array.isArray(prior.refs) && prior.refs.includes(session) ? prior.refs : [session],
    features: prior && Array.isArray(prior.features) && feature && prior.features.includes(feature)
      ? prior.features : (feature ? [feature] : []),
    created: (prior && prior.created) || Date.now(),
  };
  writeArtifactMeta(id, meta);

  // Re-derive this artifact's web.json slice from disk + persist; regenerate roll-ups.
  reindexArtifact(id);
  regenerateRollups({ project, feature, session }, titleFor);
  titleFor[id] = { title, entry };

  return { ok: true, id, record: { ...meta, project, feature, session }, scope: { project, feature, session } };
```

- [ ] **Step 2: Update the imports at the top of `lib/artifacts/index.js`**

Add to the existing requires:
```javascript
const { artifactId } = require('./id');
const { readArtifactMeta, writeArtifactMeta, promoteBundle } = require('./meta');
const { reindexArtifact } = require('../vault/webindex'); // added in Task 3
```
Keep `artifactsDir`/`artifactDir` (staging) imported from `../vault/layout`. (`reindexSession` is no longer called here — remove that import if unused after Task 3.)

- [ ] **Step 3: Run the test — expect it to fail only on the index lookup**

Run: `npx playwright test test/e2e/artifacts-v2.spec.js -g "promotes a staged bundle"`
Expected: FAIL on `reindexArtifact is not a function` (Task 3 adds it). The promotion + meta assertions should otherwise be reachable. This proves the promote/meta path; Task 3 completes the green.

- [ ] **Step 4: Commit (WIP — green arrives after Task 3)**

```bash
git add lib/artifacts/index.js
git commit -m "feat(artifacts): registerArtifact promotes staged bundle to id-keyed store + stamps meta"
```

---

## Task 3: `web.json` keyed by artifact id (store scan + fresh-start)

**Files:**
- Modify: `lib/vault/webindex.js:87-106` (replace `indexSessionArtifacts`), `:263-308` (drop the artifact scan from `reindexSession`), and add `indexArtifactStore` + `reindexArtifact`
- Test: `test/e2e/artifacts-v2.spec.js`

- [ ] **Step 1: Add the fresh-start + cold-rebuild test** (append to `test/e2e/artifacts-v2.spec.js`)

```javascript
test('cold rebuild keys artifacts by id from the store; legacy session bundles are NOT migrated', async () => {
  const os = require('os');
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-v2-'));
  let srv = await startServer({ vaultDir });
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedStaging(srv.vaultDir, s.id, 'brief', 'index.html', '<h1>brief</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'brief' });
    const aid = aidFor(s.id, 'brief');

    // A LEGACY pre-v2 bundle left under the session dir must be ignored (fresh-start).
    const legacy = path.join(vaultDir, 'sessions', s.id, 'artifacts', 'legacy');
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, 'index.html'), '<h1>legacy</h1>');

    await srv.stop();                 // restart → cold rebuildWebIndex()
    srv = await startServer({ vaultDir });

    const list = await get(srv.baseURL, '/api/artifacts');
    const ids = list.json.artifacts.map((a) => a.id);
    expect(ids).toContain(aid);
    expect(list.json.artifacts.find((a) => a.id === aid)).toMatchObject({ createdBy: s.id, refs: [s.id] });
    expect(list.json.artifacts.some((a) => a.slug === 'legacy')).toBe(false); // not migrated
  } finally { await srv.stop(); fs.rmSync(vaultDir, { recursive: true, force: true }); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/artifacts-v2.spec.js -g "cold rebuild keys artifacts by id"`
Expected: FAIL — the index still scans `sessions/*/artifacts/` and keys by `<session>/<slug>`; `a.id`/`a.createdBy` are undefined and the legacy bundle would appear.

- [ ] **Step 3: Replace `indexSessionArtifacts` with `indexArtifactStore`** in `lib/vault/webindex.js`

```javascript
// Scan the FIRST-CLASS artifact store: vault/artifacts/<id>/meta.json. Disk is truth.
function indexArtifactStore(idx) {
  const root = path.join(VAULT_ROOT, 'artifacts');
  idx.artifacts = {};
  for (const aid of listDirs(root)) {
    let meta;
    try { meta = JSON.parse(fs.readFileSync(path.join(root, aid, 'meta.json'), 'utf8')); } catch { meta = null; }
    if (!meta || !meta.id || !meta.entry) continue;             // skip half-written / stray dirs
    const hasThumb = fs.existsSync(path.join(root, aid, 'thumb.png'));
    idx.artifacts[meta.id] = {
      id: meta.id, key: meta.id, slug: meta.slug, entry: meta.entry,
      type: meta.type || typeOf(meta.entry),
      title: meta.title || meta.slug,
      createdBy: meta.createdBy, session: meta.createdBy,        // `session` kept = createdBy (back-compat)
      refs: Array.isArray(meta.refs) ? meta.refs : [meta.createdBy],
      features: Array.isArray(meta.features) ? meta.features : [],
      path: `artifacts/${aid}/${meta.entry}`,
      thumb: hasThumb ? 'thumb.png' : null,
      created: meta.created || 0,
    };
  }
}
```

- [ ] **Step 4: Add `reindexArtifact` and call `indexArtifactStore` from the full rebuild** in `lib/vault/webindex.js`

In `rebuildWebIndex()` (the cold scan), replace the per-session `indexSessionArtifacts(...)` call with a single `indexArtifactStore(idx)` after the sessions loop. Then add:

```javascript
// Refresh ONE artifact's web.json slice from its meta.json (incremental, post-register).
function reindexArtifact(aid) {
  const idx = getWebIndex();
  let meta;
  try { meta = JSON.parse(fs.readFileSync(path.join(VAULT_ROOT, 'artifacts', aid, 'meta.json'), 'utf8')); }
  catch { meta = null; }
  if (!meta || !meta.id) { delete idx.artifacts[aid]; writeWebIndex(idx); return idx; }
  const hasThumb = fs.existsSync(path.join(VAULT_ROOT, 'artifacts', aid, 'thumb.png'));
  idx.artifacts[meta.id] = {
    id: meta.id, key: meta.id, slug: meta.slug, entry: meta.entry,
    type: meta.type || typeOf(meta.entry), title: meta.title || meta.slug,
    createdBy: meta.createdBy, session: meta.createdBy,
    refs: Array.isArray(meta.refs) ? meta.refs : [meta.createdBy],
    features: Array.isArray(meta.features) ? meta.features : [],
    path: `artifacts/${meta.id}/${meta.entry}`,
    thumb: hasThumb ? 'thumb.png' : null, created: meta.created || 0,
  };
  writeWebIndex(idx);
  return idx;
}
```

In `reindexSession` (`:296-303`), **delete** the `priorArts`/`indexSessionArtifacts(idx, id, priorArts, hint)` block — sessions no longer own artifacts. Export `reindexArtifact` (and `indexArtifactStore` if needed) from `module.exports`.

- [ ] **Step 5: Run the new test + the Task-1 idempotency test — both pass**

Run: `npx playwright test test/e2e/artifacts-v2.spec.js`
Expected: PASS (promotion, idempotency, cold-rebuild-by-id, fresh-start).

- [ ] **Step 6: Commit**

```bash
git add lib/vault/webindex.js lib/artifacts/index.js test/e2e/artifacts-v2.spec.js
git commit -m "feat(artifacts): web.json keyed by artifact id via store scan; fresh-start ignores legacy bundles"
```

---

## Task 4: id-keyed file/thumb/list/gallery routes

**Files:**
- Modify: `lib/artifacts/serve.js:66-179`, `lib/artifacts/thumbnail.js:57-99`
- Test: `test/e2e/artifacts-v2.spec.js`

- [ ] **Step 1: Add the serving test** (append to `test/e2e/artifacts-v2.spec.js`)

```javascript
test('file + thumb routes are id-keyed; the old session/slug file route is 404', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedStaging(srv.vaultDir, s.id, 'brief', 'index.html', '<h1>flat-by-id</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'brief' });
    const aid = aidFor(s.id, 'brief');

    const ok = await fetch(`${srv.baseURL}/api/artifacts/file/${aid}/index.html`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toMatch(/text\/html/);
    expect(await ok.text()).toContain('flat-by-id');

    // Old session/slug 3-segment route no longer resolves.
    const old = await fetch(`${srv.baseURL}/api/artifacts/file/${s.id}/brief/index.html`);
    expect(old.status).toBe(404);

    // Seed a thumb in the store + assert the id-keyed thumb route serves it.
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    fs.writeFileSync(path.join(storeDir(srv.vaultDir, aid), 'thumb.png'), PNG);
    const thumb = await fetch(`${srv.baseURL}/api/artifacts/thumb/${aid}`);
    expect(thumb.status).toBe(200);
    expect(thumb.headers.get('content-type')).toMatch(/image\/png/);
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/artifacts-v2.spec.js -g "file \+ thumb routes are id-keyed"`
Expected: FAIL — current routes are `/file/:session/:slug/*` and `/thumb/:session/:slug`, so `/file/<aid>/index.html` 404s on the wrong arity.

- [ ] **Step 3: Replace the file route** in `lib/artifacts/serve.js` — swap the `'/api/artifacts/file/:session/:slug/*'` handler for:

```javascript
  // GET /api/artifacts/file/<id>/<entry...> — raw bytes from the id-keyed store (flat 2-seg + entry)
  router.get('/api/artifacts/file/:id/*', (req, res) => {
    const { id } = req.params;
    let entry = req.params[0] || 'index.html';
    if (badSegment(id)) return res.status(400).json({ error: 'invalid or missing "id"' });
    if (typeof entry !== 'string' || path.isAbsolute(entry) || entry.split(/[\/\\]/).includes('..')) {
      return res.status(400).json({ error: 'invalid "entry"' });
    }
    const root = artifactStoreDir(id);
    const abs = path.join(root, entry);
    const resolved = path.resolve(abs);
    const resolvedRoot = path.resolve(root);
    if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
      return res.status(403).json({ error: 'path escapes artifacts dir' });
    }
    let st;
    try { st = fs.statSync(abs); } catch { return res.status(404).json({ error: 'not found' }); }
    if (!st.isFile()) return res.status(404).json({ error: 'not a file' });
    try {
      const real = fs.realpathSync(abs);
      const realRoot = fs.realpathSync(root);
      if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
        return res.status(403).json({ error: 'symlink escapes artifacts dir' });
      }
    } catch { return res.status(404).json({ error: 'not found' }); }
    res.type(TYPES[path.extname(abs).toLowerCase()] || 'application/octet-stream');
    fs.createReadStream(abs).pipe(res);
  });
```

- [ ] **Step 4: Replace the thumb route** in `lib/artifacts/serve.js`:

```javascript
  // GET /api/artifacts/thumb/<id> — cached thumb.png from the store (404 if none)
  router.get('/api/artifacts/thumb/:id', (req, res) => {
    const { id } = req.params;
    if (badSegment(id)) return res.status(400).json({ error: 'invalid or missing "id"' });
    const root = artifactStoreDir(id);
    const abs = path.join(root, 'thumb.png');
    if (!path.resolve(abs).startsWith(path.resolve(root) + path.sep)) {
      return res.status(403).json({ error: 'path escapes artifacts dir' });
    }
    let st;
    try { st = fs.statSync(abs); } catch { return res.status(404).json({ error: 'no thumbnail' }); }
    if (!st.isFile()) return res.status(404).json({ error: 'no thumbnail' });
    res.type('image/png');
    fs.createReadStream(abs).pipe(res);
  });
```

Update `serve.js` imports: replace `artifactDir, artifactsDir` from `../vault/layout` with `artifactStoreDir`. In the two `GET /api/artifacts` list handlers, the records now come straight from `m.artifacts` (already id-keyed with `id/createdBy/refs/features` from Task 3) — keep `decorate(a)` but ensure it passes through `id/createdBy/refs/features` (add them to the decorated shape if `decorate` whitelists fields).

- [ ] **Step 5: Point the thumbnail renderer at the store** in `lib/artifacts/thumbnail.js` — change the signature to `renderThumbnail(aid)` and replace `artifactDir(session, slug)` lookups:

```javascript
async function renderThumbnail(aid) {
  if (process.env.FLEET_DISABLE_THUMBNAILS === '1') return { ok: false, reason: 'disabled' };
  const idx = getWebIndex();
  const rec = idx.artifacts[aid];
  if (!rec) return { ok: false, reason: 'not-indexed' };
  const dir = artifactStoreDir(aid);
  const entryAbs = path.join(dir, rec.entry);
  // ...unchanged from here: playwright gate, html via file://entryAbs else setContent,
  //    screenshot → atomicWrite(path.join(dir,'thumb.png'), png), then patch live index:
  //    const live = getWebIndex(); if (live.artifacts[aid]) { live.artifacts[aid].thumb='thumb.png'; writeWebIndex(live); }
}
```

Update its import to `artifactStoreDir` and its caller in `server/routes/artifacts.ts` (Task 5) to `renderThumbnail(result.id)`.

- [ ] **Step 6: Run the serving test + full artifacts-v2 spec**

Run: `npx playwright test test/e2e/artifacts-v2.spec.js`
Expected: PASS (file/thumb id-keyed; old route 404).

- [ ] **Step 7: Commit**

```bash
git add lib/artifacts/serve.js lib/artifacts/thumbnail.js
git commit -m "feat(artifacts): id-keyed file/thumb routes + store-based thumbnails; old route retired"
```

---

## Task 5: Broadcast + POST response carry the id

**Files:**
- Modify: `server/routes/artifacts.ts:11-40`
- Test: covered by Task 6's UI specs (the WS frame needs `id` for auto-open)

- [ ] **Step 1: Carry `id` in the POST response + broadcast envelope** — update the handler:

```typescript
    const { id } = result;
    const { project, feature, session, slug, title, entry, type } = result.record;
    const msg = { type: 'artifact', sessionId: session, id, project, feature, slug, title, entry, artifactType: type };
    const live = deps.sessions.get(session);
    if (live) deps.broadcast(live, msg as any);
    else deps.broadcastAll(msg as any);

    renderThumbnail(id).catch(() => { /* degrade — never throw */ });
    res.json({ ok: true, id, slug, scope: result.scope });
```

- [ ] **Step 2: Run server typecheck**

Run: `npm run typecheck`
Expected: PASS (no type errors; `result.id` exists from Task 2).

- [ ] **Step 3: Commit**

```bash
git add server/routes/artifacts.ts
git commit -m "feat(artifacts): POST response + artifact broadcast carry the artifact id"
```

---

## Task 6: Resume rehydrates the dormant session id (#1)

**Files:**
- Modify: `server/routes/sessions.ts:228-253`
- Test: `test/e2e/artifacts-v2.spec.js`

- [ ] **Step 1: Add the resume-identity test** (append to `test/e2e/artifacts-v2.spec.js`)

```javascript
test('resume reuses the dormant session id; its artifact survives', async () => {
  const os = require('os');
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-resume-'));
  let srv = await startServer({ vaultDir });
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedStaging(srv.vaultDir, s.id, 'brief', 'index.html', '<h1>survive</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'brief' });
    const aid = aidFor(s.id, 'brief');

    await srv.stop();                  // PTYs die → session dormant, rehydrated from web.json
    srv = await startServer({ vaultDir });

    const r = await post(srv.baseURL, `/api/sessions/${s.id}/resume`, {});
    expect(r.status).toBe(201);
    expect(r.json.id).toBe(s.id);      // SAME id — no fresh UUID (bug #1)

    // Exactly one session row; the artifact (id from the original session) still serves.
    const sessions = await get(srv.baseURL, '/api/sessions');
    expect(sessions.json.filter((x) => x.id === s.id)).toHaveLength(1);
    const file = await fetch(`${srv.baseURL}/api/artifacts/file/${aid}/index.html`);
    expect(file.status).toBe(200);
    expect(await file.text()).toContain('survive');
  } finally { await srv.stop(); fs.rmSync(vaultDir, { recursive: true, force: true }); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/artifacts-v2.spec.js -g "resume reuses the dormant session id"`
Expected: FAIL — `r.json.id` is a NEW uuid (resume mints one; the old row is archived).

- [ ] **Step 3: Make `resume` reuse the dormant id** — in the resume handler, set the id and drop the archive:

```typescript
  const spawnInput: any = { ...scope };
  if (resumeArg) spawnInput.cmd = `${RESUME_BASE} ${resumeArg}`;
  if (persistedMeta) { spawnInput.meta = { ...persistedMeta }; spawnInput.id = req.params.id; }
  try {
    const fresh = deps.spawnSession(spawnInput);
    // No archivePersisted — we reused the SAME id, so there is no orphaned row.
    deps.broadcastAll({ type: 'tree', sessionId: fresh.id });
    res.status(201).json({ ...deps.summarize(fresh), resumed: 'spawn' });
  } catch (e: any) { res.status(500).json({ error: `resume failed: ${e.message}` }); }
```

(The `if (!base) archivePersisted(...)` line is removed. `spawnSession`'s `reusing` path already binds `meta.id = id` from `project.id`.)

- [ ] **Step 4: Run the test + typecheck**

Run: `npx playwright test test/e2e/artifacts-v2.spec.js -g "resume reuses" && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/routes/sessions.ts
git commit -m "fix(sessions): resume rehydrates the dormant session id instead of minting a new UUID (#1)"
```

---

## Task 7: Frontend — id-keyed URLs + type + gallery facet

**Files:**
- Modify: `web/src/types.ts:144-202`, `web/src/components/ArtifactViewer.tsx:33-43`, `web/src/components/tabs/ArtifactsTab.tsx:19-80`, `web/src/pages/GalleryPage.tsx:24-102`
- Test: `test/e2e/artifacts-ui.spec.js`, `test/e2e/gallery.spec.js`

- [ ] **Step 1: Extend the `Artifact` + `ArtifactMessage` types** in `web/src/types.ts`

**This is the canonical, COMPLETE v5 `Artifact` shape** — it already includes the optional fields the later Theme-1 plans use (`url/port/live` from live-server, `borrowed/createdByName` from sharing) so those plans only *read* them and never re-declare the interface (avoids a later subagent pasting a partial literal and clobbering fields):

```typescript
export type ArtifactType = 'html' | 'md' | 'json' | 'svg' | 'image' | 'url';
export interface Artifact {
  id: string;                 // first-class artifact id (v2)
  slug: string;
  title: string;
  entry: string | null;       // null for type:'url' (meta-only)
  createdBy: string;          // session that produced it
  refs?: string[];            // sessions referencing it (incl. createdBy)
  features?: string[];
  project: string | null;
  feature: string | null;
  session: string;            // == createdBy (back-compat alias; prefer createdBy)
  key?: string;
  type?: ArtifactType;
  thumb?: string | null;
  created?: number;
  tags?: string[];
  // live-server (Theme-1 live-server plan):
  url?: string;
  port?: number;
  live?: boolean;
  // sharing (Theme-1 sharing plan) — present only on the per-session list response:
  borrowed?: boolean;
  createdByName?: string;
}
```
And add `id: string;` to `ArtifactMessage`. (Later plans that say "ensure/add `url?`…/`borrowed?`…" become no-op confirmations against this shape — do **not** re-paste the whole interface.)

- [ ] **Step 2: id-keyed URL builders** in `web/src/components/ArtifactViewer.tsx`

```typescript
export function artifactFileSrc(a: Artifact): string {
  const seg = (s: string) => encodeURIComponent(s);
  const entry = (a.entry || 'index.html').split('/').map(seg).join('/');
  return `/api/artifacts/file/${seg(a.id)}/${entry}`;
}
export function artifactThumbSrc(a: Artifact): string {
  return `/api/artifacts/thumb/${encodeURIComponent(a.id)}`;
}
```

- [ ] **Step 3: ArtifactsTab selects/auto-opens by id** in `web/src/components/tabs/ArtifactsTab.tsx`

Change the selection state from slug to id: `setSelected((cur) => cur ?? (artifacts[0]?.id ?? null))`, and in the `onMessage('artifact', …)` handler use `setSelected(msg.id)` / `setAutoOpened(msg.id)`. Where a pill renders, key + match on `a.id`. (The viewer is unchanged; it just receives the selected `Artifact`.)

- [ ] **Step 4: Gallery `session` facet → `createdBy`** in `web/src/pages/GalleryPage.tsx`

```typescript
      session: mk((a) => [a.createdBy]),
```
and the corresponding filter line: `if (filters.session && a.createdBy !== filters.session) return false;`. The card may now show `★ created in` using `a.feature`/`a.createdBy` and `🔗 ${(a.refs?.length ?? 1)}` (display only).

- [ ] **Step 5: Update the UI e2e helpers to id-keyed** in `test/e2e/artifacts-ui.spec.js` and `test/e2e/gallery.spec.js`

Change their local `fileUrl(...)` (and any file-route assertions) to `/api/artifacts/file/<id>/<entry>`, resolving `<id>` via the same `aidFor(createdBy, slug)` helper (copy it in), or by reading `id` from the `GET /api/artifacts` response. Update any assertion that expects the old `/file/<session>/<slug>/...` shape. The auto-open test must assert selection by the broadcast `id`.

- [ ] **Step 6: Update the server-pipeline spec** `test/e2e/artifacts.spec.js`

Replace its module-level `fileUrl(baseURL, id, slug, entry)` with an id-keyed `fileUrl(baseURL, aid, entry)` and resolve `aid` via a copied `aidFor`. Update the "flat serving … old 5-segment route is 404" test: the *new* old route is `/file/<session>/<slug>/<entry>` → 404, and the id route serves. Update gallery-feed/entry-pick assertions to read `a.id`/`a.createdBy` where they previously assumed `<session>/<slug>`.

- [ ] **Step 7: Run the full green gate**

Run: `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`
Expected: PASS (all artifact specs green on the id-keyed model).

- [ ] **Step 8: Commit**

```bash
git add web/src/types.ts web/src/components/ArtifactViewer.tsx web/src/components/tabs/ArtifactsTab.tsx web/src/pages/GalleryPage.tsx test/e2e/artifacts.spec.js test/e2e/artifacts-ui.spec.js test/e2e/gallery.spec.js
git commit -m "feat(web): artifacts are id-keyed end-to-end (URLs, type, gallery createdBy facet)"
```

---

## Self-Review

**Spec coverage (§1.2/1.3/1.4/1.8):**
- §1.2 data model + vault layout → Task 1 (resolvers/meta) + Task 3 (web.json re-key). ✓
- §1.3 create→register (deterministic id, promote, file route) → Tasks 2, 4, 5. ✓
- §1.4 resume identity fix → Task 6. ✓
- §1.8 gallery re-key + `createdBy` facet → Tasks 3, 7. ✓
- Idempotency, fresh-start, decoupling/dangling-creator → Tasks 1, 3, 6 tests. ✓
- **Deferred to later Theme-1 plans (not this plan):** §1.5 preview surfaces (4 homes + unified md renderer), §1.6 live-server `url` type + proxy, §1.7 sharing UI + `POST /api/artifacts/:id/ref`. The `url` member is already added to `ArtifactType` here so the type doesn't churn later.

**Placeholder scan:** none — every step has real code or an exact command + expected result.

**Type consistency:** `artifactId(createdBy, slug)` used identically in server (`lib/artifacts/id.js`) and tests (`aidFor`); web.json artifact record shape (`id/key/slug/entry/type/title/createdBy/session/refs/features/path/thumb/created`) is identical in `indexArtifactStore` and `reindexArtifact`; `renderThumbnail(aid)` single-arg signature matches its caller in Task 5; `Artifact.id` (frontend) matches the server record's `id`.

**Known follow-ups for the next plan:** the `decorate()` helper in `serve.js` must pass through `id/createdBy/refs/features` (flagged in Task 4 Step 4) — verify during execution that no field is dropped from the gallery feed.
