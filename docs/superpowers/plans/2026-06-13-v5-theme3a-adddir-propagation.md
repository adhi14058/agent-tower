# Theme 3a — Add-Dir Propagation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A feature's repos become `--add-dir` on every session inside it (#9/#10) — and fix the underlying bug that `--add-dir` never reaches the PTY at all today.

**Architecture:** `spawnSession` gains `--add-dir <dir>` for each of a session's effective added dirs (`meta.added_dirs`, minus cwd), gated on `claude`. Adding a repo to a feature (`POST /api/features/:fid/repos`) pins it (`meta.pinnedProjects` → `rebuildWebIndex` derives `projects`) **and** appends its path to every member session's `meta.added_dirs` (so dormant/new pick it up at spawn) **and** injects `/add-dir <path>\r` into running idle PTYs. Removal un-pins only (next-spawn effect; no live un-add-dir — accepted asymmetry).

**Tech Stack:** TS (`server/**`), CJS (`lib/vault/**`), Playwright e2e (fake-`claude` shim for the argv assertion; `cat` echo for the live-inject assertion).

**Green gate:** `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`

---

## File Structure

**Modify:**
- `server/registry.ts` — `spawnSession` appends `--add-dir` for `meta.added_dirs`.
- `server/routes/features.ts` — `POST /api/features/:fid/repos`, `DELETE /api/features/:fid/repos/:pseg`, **`POST /api/features/:fid/rename`** (Task 4, #8).
- `server/routes/sessions.ts:196-206` — the existing add-dir route also injects `/add-dir` into a running PTY.
- `web/src/components/Rail.tsx` — feature-avatar context menu (Add repo… / Rename feature) via the Theme-2a `useContextMenu` primitive (Task 4). *(Theme 2 is built before Theme 3, so `useContextMenu`/`useDialog` exist.)*
- Test: `test/e2e/add-dir.spec.js` (new) + `test/e2e/feature-menu.spec.js` (new, Task 4).

> **Why Task 4 exists (sync-check addition):** the v5 spec §2.2 lists a feature context menu and obs #8 (rename feature) / #9 (add repos to a feature) are headline Theme-3 items, but Theme 2a deferred the feature-avatar menu "to Theme 3" and no Theme-3 plan picked it up. Verified against the tree: **no UI calls `/api/features/` mutations**, and **no feature-rename route exists** (features.ts has only GET + POST-create). Without Task 4, the repos REST this plan builds (#9) has zero callers and #8 has no path at all. Task 4 closes both end-to-end.

---

## Task 1: `spawnSession` passes `--add-dir`

**Files:**
- Modify: `server/registry.ts:82-130`
- Test: `test/e2e/add-dir.spec.js`

- [ ] **Step 1: Write the failing test** (new `test/e2e/add-dir.spec.js`, fake-`claude` shim echoes argv)

```javascript
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('../helpers/server');
const { connect, sleep } = require('../helpers/ws');
const CWD = process.cwd();
async function post(b, p, body) { const r = await fetch(`${b}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, json: await r.json().catch(() => null) }; }
async function newSession(b, extra) { const r = await post(b, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) }); expect(r.status).toBe(201); return r.json; }
function fakeClaudeBin() { const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fakebin-')); fs.writeFileSync(path.join(bin, 'claude'), '#!/usr/bin/env bash\necho "ARGV:$@"\ncat\n'); fs.chmodSync(path.join(bin, 'claude'), 0o755); return bin; }
async function argvOf(srv, sessionId) { const ws = await connect(srv.wsURL); ws.send(JSON.stringify({ type: 'attach', sessionId })); let buf = ''; ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'output') buf += m.data; }); await sleep(600); ws.close(); return buf; }

test('spawn: a session with added_dirs spawns claude with --add-dir for each (minus cwd)', async () => {
  const bin = fakeClaudeBin();
  const srv = await startServer({ env: { PATH: `${bin}:${process.env.PATH}` } });
  try {
    const s = await newSession(srv.baseURL, { cmd: 'claude', feature: 'Auth' });
    await post(srv.baseURL, `/api/sessions/${s.id}/add-dir`, { dir: '/tmp/repoX' });
    // restart so the new spawn reads the updated meta.added_dirs
    await post(srv.baseURL, `/api/sessions/${s.id}/restart`, {});
    const argv = await argvOf(srv, s.id);
    expect(argv).toContain('--add-dir');
    expect(argv).toContain('/tmp/repoX');
    expect(argv).not.toContain(`--add-dir ${CWD}`); // cwd excluded
  } finally { await srv.stop(); fs.rmSync(bin, { recursive: true, force: true }); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/add-dir.spec.js -g "spawns claude with --add-dir"`
Expected: FAIL — `--add-dir` is never in argv (the bug).

- [ ] **Step 3: Append `--add-dir` in `spawnSession`** — in `server/registry.ts`, after `const args = withFleetConfig(file, rawArgs);` and after `meta` is resolved, add:

```typescript
  // Feature repos + per-session added dirs reach Claude as --add-dir (gated on claude).
  if (path.basename(file) === 'claude' && Array.isArray(meta.added_dirs)) {
    for (const d of [...new Set(meta.added_dirs)]) {
      if (d && d !== project.path) args.push('--add-dir', d as string);
    }
  }
```
(`meta` is resolved before `pty.spawn`; this runs before the spawn. Ensure `path` is imported in `registry.ts` — it already is.)

- [ ] **Step 4: Run the test — passes**

Run: `npx playwright test test/e2e/add-dir.spec.js -g "spawns claude with --add-dir" && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/registry.ts test/e2e/add-dir.spec.js
git commit -m "fix(sessions): spawnSession passes --add-dir for meta.added_dirs (the flag never reached the PTY)"
```

---

## Task 2: Feature-repo endpoints + propagation

**Files:**
- Modify: `server/routes/features.ts`
- Test: `test/e2e/add-dir.spec.js`

- [ ] **Step 1: Write the failing test** (append) — add a repo to a feature → member sessions get it (dormant via meta, running via live `/add-dir`)

```javascript
test('feature repos: adding a repo propagates to member sessions (meta + live /add-dir)', async () => {
  const srv = await startServer();   // cat: echoes injected /add-dir back to its output
  try {
    const s = await newSession(srv.baseURL, { feature: 'Billing' });        // running (cat), idle
    const fid = s.feature;
    const ws = await connect(srv.wsURL); ws.send(JSON.stringify({ type: 'attach', sessionId: s.id }));
    let buf = ''; ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'output') buf += m.data; });

    const r = await post(srv.baseURL, `/api/features/${fid}/repos`, { path: '/tmp/billing-shared' });
    expect(r.status).toBe(200);
    await sleep(400);

    // meta.added_dirs updated (dormant/new pickup)
    const meta = JSON.parse(fs.readFileSync(path.join(srv.vaultDir, 'sessions', s.id, 'meta.json'), 'utf8'));
    expect(meta.added_dirs).toContain('/tmp/billing-shared');
    // live PTY received the /add-dir (cat echoed it)
    expect(buf).toContain('/add-dir /tmp/billing-shared');
    // feature now pins the repo
    const fmeta = JSON.parse(fs.readFileSync(path.join(srv.vaultDir, 'features', fid, 'meta.json'), 'utf8'));
    expect(fmeta.pinnedProjects).toEqual(expect.arrayContaining([expect.any(String)]));
    ws.close();
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/add-dir.spec.js -g "propagates to member sessions"`
Expected: FAIL — `POST /api/features/:fid/repos` is 404.

- [ ] **Step 3: Add the endpoints** in `server/routes/features.ts`

```typescript
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { readFeatureMeta, writeFeatureMeta } = require('../../lib/vault/meta');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { readSessionMeta, writeSessionMeta } = require('../../lib/vault/meta');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { rebuildWebIndex, getWebIndex } = require('../../lib/vault/webindex');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { psegForPath } = require('../../lib/vault/paths');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { trackProject } = require('../../lib/projects');

  r.post('/api/features/:fid/repos', (req, res) => {
    const { fid } = req.params;
    const { path: repoPath, pseg: psegIn } = req.body || {};
    const fmeta = readFeatureMeta(fid);
    if (!fmeta) return res.status(404).json({ error: 'no such feature' });
    // Resolve an absolute repo path + its pseg.
    let abs = repoPath || null;
    if (!abs && psegIn) { const p = getWebIndex().projects[psegIn]; abs = p && p.path; }
    if (!abs) return res.status(400).json({ error: 'path or a known pseg is required' });
    const pseg = psegForPath(abs);
    fmeta.pinnedProjects = Array.isArray(fmeta.pinnedProjects) ? fmeta.pinnedProjects : [];
    if (!fmeta.pinnedProjects.includes(pseg)) fmeta.pinnedProjects.push(pseg);
    writeFeatureMeta(fid, fmeta);
    trackProject(abs);
    rebuildWebIndex();
    // Propagate to member sessions: meta.added_dirs (+ live /add-dir for running idle PTYs).
    for (const sess of Object.values(getWebIndex().sessions) as any[]) {
      if (sess.feature !== fid) continue;
      const sm = readSessionMeta(sess.id) || {};
      sm.added_dirs = Array.isArray(sm.added_dirs) ? sm.added_dirs : [];
      if (!sm.added_dirs.includes(abs)) { sm.added_dirs.push(abs); writeSessionMeta(sess.id, sm); }
      const live = deps.sessions.get(sess.id);
      if (live && live.status !== 'working') { try { live.pty.write(`/add-dir ${abs}\r`); } catch { /* ignore */ } }
    }
    deps.broadcastAll({ type: 'tree', sessionId: fid } as any);
    res.json({ ok: true, pseg });
  });

  r.delete('/api/features/:fid/repos/:pseg', (req, res) => {
    const { fid, pseg } = req.params;
    const fmeta = readFeatureMeta(fid);
    if (!fmeta) return res.status(404).json({ error: 'no such feature' });
    fmeta.pinnedProjects = (fmeta.pinnedProjects || []).filter((p: string) => p !== pseg);
    writeFeatureMeta(fid, fmeta);
    rebuildWebIndex();   // running sessions keep the dir until their next spawn (no live un-add-dir)
    res.json({ ok: true });
  });
```
(Confirm `readSessionMeta`/`writeSessionMeta` live in `lib/vault/meta.js` during execution — the extraction shows feature meta there; session meta may be the same module or `notes.js`. `deps` already provides `sessions`/`broadcastAll`.)

- [ ] **Step 4: Run the test + typecheck — pass**

Run: `npx playwright test test/e2e/add-dir.spec.js -g "propagates to member sessions" && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/routes/features.ts test/e2e/add-dir.spec.js
git commit -m "feat(features): add/remove repos → pin + propagate --add-dir (meta + live /add-dir) (#9/#10)"
```

---

## Task 3: Live `/add-dir` from the per-session endpoint

**Files:**
- Modify: `server/routes/sessions.ts:196-206`
- Test: `test/e2e/add-dir.spec.js`

- [ ] **Step 1: Write the failing test** (append) — per-session add-dir injects into a running idle PTY

```javascript
test('add-dir: the per-session endpoint injects /add-dir into a running idle PTY', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const ws = await connect(srv.wsURL); ws.send(JSON.stringify({ type: 'attach', sessionId: s.id }));
    let buf = ''; ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'output') buf += m.data; });
    await post(srv.baseURL, `/api/sessions/${s.id}/add-dir`, { dir: '/tmp/repoY' });
    await sleep(300);
    expect(buf).toContain('/add-dir /tmp/repoY');
    ws.close();
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/add-dir.spec.js -g "injects /add-dir into a running idle PTY"`
Expected: FAIL — the route updates meta but never writes to the PTY.

- [ ] **Step 3: Inject in the add-dir route** — in `server/routes/sessions.ts`, after the route appends `dir` to `meta.added_dirs` and calls `trackProject(dir)`, add:

```typescript
    if (session && session.status !== 'working') { try { session.pty.write(`/add-dir ${dir}\r`); } catch { /* ignore */ } }
```
(`session` is the live registry entry the route already has; guard on not-working so we never inject mid-turn.)

- [ ] **Step 4: Run the full gate + commit**

Run: `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`
Expected: PASS.

```bash
git add server/routes/sessions.ts test/e2e/add-dir.spec.js
git commit -m "feat(sessions): per-session add-dir injects /add-dir into a running idle PTY"
```

---

## Task 4: Feature context menu — Add repo… + Rename feature (#8/#9 UI path)

**Files:**
- Modify: `server/routes/features.ts` (add `POST /api/features/:fid/rename`)
- Modify: `web/src/components/Rail.tsx` (feature-avatar context menu)
- Test: `test/e2e/feature-menu.spec.js` (new)

> Depends on Theme 2a (`useContextMenu`) + an existing `useDialog`. Reuses this plan's `POST /api/features/:fid/repos` (Task 2) for "Add repo…".

- [ ] **Step 1: Write the failing test** (new `test/e2e/feature-menu.spec.js`) — right-click a feature avatar → menu; Rename updates the feature; Add repo… pins + propagates

```javascript
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server');
const CWD = process.cwd();
async function post(b, p, body) { const r = await fetch(`${b}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, json: await r.json().catch(() => null) }; }
async function newSession(b, extra) { const r = await post(b, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) }); expect(r.status).toBe(201); return r.json; }

test('feature menu: rename route renames the feature (#8)', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const fid = s.feature;
    const r = await post(srv.baseURL, `/api/features/${fid}/rename`, { name: 'Authentication' });
    expect(r.status).toBe(200);
    const fmeta = JSON.parse(fs.readFileSync(path.join(srv.vaultDir, 'features', fid, 'meta.json'), 'utf8'));
    expect(fmeta.name).toBe('Authentication');           // slug unchanged (links survive)
  } finally { await srv.stop(); }
});

test('feature menu: right-click a feature avatar offers Add repo… + Rename feature (#9/#8)', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    await page.goto(`${srv.baseURL}/?session=${s.id}`);
    await page.getByTestId(`rail-feature-${s.feature}`).click({ button: 'right' });
    await expect(page.getByTestId('context-menu')).toBeVisible();
    await expect(page.getByTestId('ctx-item-Add repo…')).toBeVisible();
    await expect(page.getByTestId('ctx-item-Rename feature')).toBeVisible();
    await page.keyboard.press('Escape');
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/feature-menu.spec.js`
Expected: FAIL — `POST /api/features/:fid/rename` is 404; right-click on a feature avatar does nothing.

- [ ] **Step 3: Add the rename route** in `server/routes/features.ts` (reuses the `readFeatureMeta`/`writeFeatureMeta`/`rebuildWebIndex` requires Task 2 added)

```typescript
  r.post('/api/features/:fid/rename', (req, res) => {
    const { fid } = req.params;
    const name = String((req.body || {}).name || '').trim();
    if (!name) return res.status(400).json({ error: 'name is required' });
    const fmeta = readFeatureMeta(fid);
    if (!fmeta) return res.status(404).json({ error: 'no such feature' });
    fmeta.name = name;                        // slug is left untouched so existing links survive
    writeFeatureMeta(fid, fmeta);
    rebuildWebIndex();
    deps.broadcastAll({ type: 'tree', sessionId: fid } as any);
    res.json({ ok: true, name });
  });
```
(If the Task-2 requires for `readFeatureMeta`/`writeFeatureMeta`/`rebuildWebIndex` are scoped inside the repos handler, hoist them to the router factory body so this route can reuse them.)

- [ ] **Step 4: Wire the feature-avatar context menu** in `web/src/components/Rail.tsx` — import `useContextMenu` (Theme 2a) + `useDialog`, then attach `onContextMenu` to the existing `rail-feature-${f.id}` button:

```typescript
import { useContextMenu } from './ContextMenu';
import { useDialog } from './DialogProvider';
// inside the component:
const openMenu = useContextMenu();
const dialog = useDialog();
const featureMenu = (f: Feature) => [
  { label: 'Rename feature', onClick: async () => {
      const name = await dialog.prompt('New feature name:', { title: 'Rename feature', default: f.name });
      if (name) await fetch(`/api/features/${f.id}/rename`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
    } },
  { label: 'Add repo…', onClick: async () => {
      const repo = await dialog.prompt('Repo path to add to this feature:', { title: `Add repo to ${f.name}` });
      if (repo) await fetch(`/api/features/${f.id}/repos`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: repo }) });
    } },
];
```
On the `rail-feature-${f.id}` `<button>` add `onContextMenu={(e) => openMenu(e, featureMenu(f))}`. (Confirm `Feature`'s field names — `id`/`name` — against `web/src/types.ts` during execution; `features` is already a `Rail` prop.) **Additive note:** Theme 5 (rail-hover) later adds a hover overlay to this same file — keep both; the `onContextMenu` lives on the collapsed avatar button and does not conflict with the overlay.

- [ ] **Step 5: Run the test + full gate**

Run: `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add server/routes/features.ts web/src/components/Rail.tsx test/e2e/feature-menu.spec.js
git commit -m "feat(features): feature-avatar context menu (Add repo… + Rename feature) + rename route (#8/#9)"
```

---

## Self-Review

**Spec coverage (§3.1):**
- `--add-dir` reaches the PTY (the bug) → Task 1. ✓
- effective dirs = feature repos ∪ session added_dirs − cwd → Task 1 (cwd excluded) + Task 2 (feature repos appended to `added_dirs`). ✓
- propagation: dormant/new at spawn, running idle via live `/add-dir`, queued semantics (guarded on `status !== 'working'`) → Tasks 2, 3. ✓
- removal = next-spawn only (no live un-add-dir) → Task 2 `DELETE` (un-pin + rebuild, no injection). ✓
- **feature UI path (§2.2 feature menu, obs #8/#9):** Task 4 wires the feature-avatar context menu ("Add repo…" → Task 2's `POST …/repos`; "Rename feature" → the new `POST …/rename`), so #9's repos REST has a real caller and #8 gains a backend + UI. ✓ *(Merge into… / Avatar-color / Archive remain deferred — see the progress file's deferral list.)*

**Placeholder scan:** none. Execution-time confirmations: the exact module for `readSessionMeta`/`writeSessionMeta` (meta.js vs notes.js), and that `psegForPath`/`trackProject` signatures match.

**Type consistency:** `--add-dir` flag built from `meta.added_dirs` in `spawnSession` and fed by both the feature-repos and per-session endpoints; the live-inject guard (`status !== 'working'`) is identical in both injection sites; `pinnedProjects` is the authoritative field (`projects` stays derived by `rebuildWebIndex`).
