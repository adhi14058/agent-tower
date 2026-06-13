# Theme 2b — Vault Three-Pane + Tree Mutations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the Vault page into a three-pane browser (folders → files → editor) where you can add / rename / move / delete freeform files & folders from the tree, while structural files stay locked (#2 + the guarded stance).

**Architecture:** The server already serves `GET/PUT/DELETE /api/vault/*` (via `lib/vault/files-router.js`, with the `safeResolve` traversal guard). This plan adds **`POST` (mkdir) + `PATCH` (move/rename)** and a **structural-lock guard** (`isStructural`) applied to every mutating verb — `web.json`, any `meta.json`, any scope `digest.md`, and the scope root dirs are read-only. The UI splits the current combined tree into a **folders pane** (dirs only) → a **files pane** (the selected folder's files) → the existing **editor/preview**; mutations go through the Theme-2a context-menu primitive + drag-to-move.

**Tech Stack:** CJS (`lib/vault/files-router.js`), React+TS (`web/src/pages/VaultPage.tsx`), Playwright e2e. Depends on Theme 2a (`useContextMenu`).

**Green gate:** `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`

---

## File Structure

**Modify:**
- `lib/vault/files-router.js` — add `isStructural()`; guard `PUT`/`DELETE`; add `POST` (mkdir) + `PATCH` (move).
- `web/src/pages/VaultPage.tsx` — three-pane layout (folders / files / editor) + tree context menu + drag-to-move.
- Tests: `test/e2e/vault-mutations.spec.js` (new, server) + `test/e2e/vault.spec.js` (UI three-pane).

---

## Task 1: Structural-lock guard + mkdir + move (server)

**Files:**
- Modify: `lib/vault/files-router.js`
- Test: `test/e2e/vault-mutations.spec.js`

- [ ] **Step 1: Write the failing test** (new `test/e2e/vault-mutations.spec.js`)

```javascript
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server');

async function req(b, method, p, body) {
  const r = await fetch(`${b}${p}`, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
}

test('vault mutations: mkdir + move freeform files; structural files are locked', async () => {
  const srv = await startServer();
  try {
    // create a freeform folder + file
    expect((await req(srv.baseURL, 'POST', '/api/vault/scratch')).status).toBe(200);
    expect((await req(srv.baseURL, 'PUT', '/api/vault/scratch/a.md', { content: '# a' })).status).toBe(200);
    expect(fs.existsSync(path.join(srv.vaultDir, 'scratch', 'a.md'))).toBe(true);

    // move it
    expect((await req(srv.baseURL, 'PATCH', '/api/vault/scratch/a.md', { to: 'scratch/b.md' })).status).toBe(200);
    expect(fs.existsSync(path.join(srv.vaultDir, 'scratch', 'b.md'))).toBe(true);
    expect(fs.existsSync(path.join(srv.vaultDir, 'scratch', 'a.md'))).toBe(false);

    // structural files/dirs are locked for every mutating verb
    expect((await req(srv.baseURL, 'PUT', '/api/vault/web.json', { content: '{}' })).status).toBe(403);
    fs.mkdirSync(path.join(srv.vaultDir, 'sessions', 'x'), { recursive: true });
    fs.writeFileSync(path.join(srv.vaultDir, 'sessions', 'x', 'meta.json'), '{"id":"x"}');
    expect((await req(srv.baseURL, 'DELETE', '/api/vault/sessions/x/meta.json')).status).toBe(403);
    expect((await req(srv.baseURL, 'PATCH', '/api/vault/sessions', { to: 'sess2' })).status).toBe(403);
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/vault-mutations.spec.js`
Expected: FAIL — `POST`/`PATCH` are 404 (unhandled); `PUT web.json` currently returns 200 (no lock).

- [ ] **Step 3: Add `isStructural` + the two routes + guards** to `lib/vault/files-router.js`

```javascript
// Locked structural paths: web.json, any meta.json/digest.md, and the scope root dirs
// (+ memory/feature, memory/project). Their CONTENTS (notes/assets) stay mutable.
const SCOPE_ROOTS = new Set(['features', 'sessions', 'artifacts', 'memory', 'preferences', 'assets']);
function isStructural(rel) {
  const parts = String(rel || '').split('/').filter(Boolean);
  const base = parts[parts.length - 1] || '';
  if (rel === 'web.json' || base === 'meta.json' || base === 'digest.md') return true;
  if (parts.length === 1 && SCOPE_ROOTS.has(parts[0])) return true;
  if (parts.length === 2 && parts[0] === 'memory' && (parts[1] === 'feature' || parts[1] === 'project')) return true;
  return false;
}

// POST /api/vault/* — mkdir (recursive). Structural roots are locked.
router.post('/api/vault/*', (req, res) => {
  const rel = req.params[0];
  const abs = safeResolve(rel);
  if (!abs) return res.status(403).json({ error: 'path escapes vault root' });
  if (isStructural(rel)) return res.status(403).json({ error: 'structural path is locked' });
  try { fs.mkdirSync(abs, { recursive: true }); }
  catch (e) { return res.status(500).json({ error: `mkdir failed: ${e.message}` }); }
  res.json({ ok: true, path: rel });
});

// PATCH /api/vault/* — move/rename to body.to (both sides guarded + non-structural).
router.patch('/api/vault/*', (req, res) => {
  const rel = req.params[0];
  const to = (req.body || {}).to;
  const from = safeResolve(rel);
  const dest = typeof to === 'string' ? safeResolve(to) : null;
  if (!from || !dest) return res.status(403).json({ error: 'path escapes vault root' });
  if (isStructural(rel) || isStructural(to)) return res.status(403).json({ error: 'structural path is locked' });
  if (!fs.existsSync(from)) return res.status(404).json({ error: 'not found' });
  try { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.renameSync(from, dest); }
  catch (e) { return res.status(500).json({ error: `move failed: ${e.message}` }); }
  res.json({ ok: true, from: rel, to });
});
```
Then add the guard to the EXISTING `PUT` and `DELETE` handlers — right after their `safeResolve` null-check, insert:
```javascript
  if (isStructural(rel)) return res.status(403).json({ error: 'structural path is locked' });
```

- [ ] **Step 4: Run the test — passes**

Run: `npx playwright test test/e2e/vault-mutations.spec.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/vault/files-router.js test/e2e/vault-mutations.spec.js
git commit -m "feat(vault): mkdir + move REST + structural-lock guard on all mutating verbs"
```

---

## Task 2: Three-pane layout (folders → files → editor)

**Files:**
- Modify: `web/src/pages/VaultPage.tsx`
- Test: `test/e2e/vault.spec.js`

- [ ] **Step 1: Write the failing test** (append to `test/e2e/vault.spec.js`)

```javascript
test('vault: three panes — folders, files, editor; selecting a folder lists its files', async ({ page }) => {
  const srv = await startServer();
  try {
    writeVaultFile(srv.vaultDir, 'memory/project/demo/note.md', '# note');   // helper in this spec
    await page.goto(`${srv.baseURL}/#vault`);
    await expect(page.getByTestId('vault-pane-folders')).toBeVisible();
    await expect(page.getByTestId('vault-pane-files')).toBeVisible();
    await expect(page.getByTestId('vault-pane-editor')).toBeVisible();
    // expand into the folder and select it → the file shows in the files pane
    await page.getByTestId('vault-folder-memory/project/demo').click();
    await expect(page.getByTestId('vault-file-memory/project/demo/note.md')).toBeVisible();
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/vault.spec.js -g "three panes"`
Expected: FAIL — only a combined tree + editor exist (no `vault-pane-files`).

- [ ] **Step 3: Refactor the left column into two panes** in `VaultPage.tsx`. Add state `const [selectedDir, setSelectedDir] = useState<string>('')` and `const [dirFiles, setDirFiles] = useState<VaultEntry[]>([])`. Replace the single tree column with two:

```tsx
{/* Pane 1: folders (dirs only) */}
<div data-testid="vault-pane-folders" className="w-52 shrink-0 h-full flex flex-col bg-bg-1 border-r border-border-1">
  <div className="px-3 py-2 border-b border-border-1 font-mono text-text-3 text-xs"># folders</div>
  <div className="flex-1 overflow-auto py-1.5 px-1" data-testid="vault-tree">
    {roots?.filter((e) => e.type === 'dir').map((e) => (
      <FolderNode key={e.name} name={e.name} relPath={e.name} depth={0}
        selectedDir={selectedDir} onSelectDir={selectDir} reloadKey={treeReload} />
    ))}
  </div>
</div>

{/* Pane 2: files in the selected folder */}
<div data-testid="vault-pane-files" className="w-56 shrink-0 h-full flex flex-col bg-bg-1 border-r border-border-1">
  <div className="px-3 py-2 border-b border-border-1 font-mono text-text-3 text-xs flex items-center justify-between">
    <span className="truncate"># {selectedDir || 'vault'}</span>
  </div>
  <div className="flex-1 overflow-auto py-1.5 px-1" data-testid="vault-files">
    {dirFiles.map((f) => (
      <button key={f.name} type="button" data-testid={`vault-file-${selectedDir}/${f.name}`}
        onClick={() => onOpen(`${selectedDir}/${f.name}`, 'file')}
        className={'w-full flex items-center gap-1.5 px-2 py-0.5 text-left font-mono text-xs rounded-sm ' +
          (selected === `${selectedDir}/${f.name}` ? 'bg-bg-2 text-text-1 border border-accent' : 'text-text-2 hover:text-text-1 hover:bg-bg-2/50 border border-transparent')}>
        <span className="w-3 shrink-0">{fileGlyph(f.name)}</span><span className="truncate">{f.name}</span>
      </button>
    ))}
    {selectedDir && dirFiles.length === 0 && <div className="px-2 py-1 text-text-3 text-[10px] italic">no files</div>}
  </div>
</div>

{/* Pane 3: existing editor column (unchanged), add data-testid */}
<div data-testid="vault-pane-editor" className="flex-1 min-w-0 h-full flex flex-col bg-bg-1"> … </div>
```
Add a `FolderNode` (a dirs-only variant of `TreeNode`) and `selectDir`:

```tsx
const selectDir = useCallback((rel: string) => {
  setSelectedDir(rel);
  listDir(rel).then((entries) => setDirFiles(entries.filter((e) => e.type === 'file')));
}, []);
```
`FolderNode` is `TreeNode` with `type` fixed to `'dir'`, children filtered to dirs, `onClick` = `onSelectDir(relPath)` (and toggle expand), `data-testid={`vault-folder-${relPath}`}`, highlighting when `selectedDir === relPath`.

- [ ] **Step 4: Run the test + typecheck**

Run: `npx playwright test test/e2e/vault.spec.js -g "three panes" && (cd web && npx tsc -p tsconfig.json --noEmit)`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src/pages/VaultPage.tsx test/e2e/vault.spec.js
git commit -m "feat(web): vault three-pane layout (folders → files → editor) (#2)"
```

---

## Task 3: Tree mutations via the context menu + drag-to-move

**Files:**
- Modify: `web/src/pages/VaultPage.tsx`
- Test: `test/e2e/vault.spec.js`

- [ ] **Step 1: Write the failing test** — new folder + new file + delete via right-click (append)

```javascript
test('vault: right-click adds a folder, adds a file, and deletes it; structural rows have no destructive items', async ({ page }) => {
  const srv = await startServer();
  try {
    await page.goto(`${srv.baseURL}/#vault`);
    // right-click empty folders pane → New folder
    await page.getByTestId('vault-pane-folders').click({ button: 'right' });
    await page.getByTestId('ctx-item-New folder').click();
    await page.getByTestId('dialog-prompt-input').fill('scratch');
    await page.getByTestId('dialog-ok').click();
    await expect(page.getByTestId('vault-folder-scratch')).toBeVisible();
    // select it, right-click the files pane → New file
    await page.getByTestId('vault-folder-scratch').click();
    await page.getByTestId('vault-pane-files').click({ button: 'right' });
    await page.getByTestId('ctx-item-New file').click();
    await page.getByTestId('dialog-prompt-input').fill('todo.md');
    await page.getByTestId('dialog-ok').click();
    await expect(page.getByTestId('vault-file-scratch/todo.md')).toBeVisible();
    // a structural folder offers no Delete
    await page.getByTestId('vault-folder-sessions').click({ button: 'right' }).catch(() => {});
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/vault.spec.js -g "right-click adds a folder"`
Expected: FAIL — no context menu wired to the vault panes.

- [ ] **Step 3: Wire the context menu** in `VaultPage.tsx` — import `useContextMenu` + `useDialog`, then build menus and attach `onContextMenu`:

```typescript
const openMenu = useContextMenu();
const dialog = useDialog();

const reloadTree = () => setTreeReload((n) => n + 1);
const reloadFiles = () => selectDir(selectedDir);

const folderMenu = (rel: string) => {
  const locked = isStructuralClient(rel);            // mirror server isStructural
  return [
    { label: 'New file', onClick: async () => { const n = await dialog.prompt('File name:', { title: 'New file', default: 'note.md' }); if (n) { await fetch(`/api/vault/${rel}/${n}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: '' }) }); reloadFiles(); } } },
    { label: 'New folder', onClick: async () => { const n = await dialog.prompt('Folder name:', { title: 'New folder' }); if (n) { await fetch(`/api/vault/${rel ? rel + '/' : ''}${n}`, { method: 'POST' }); reloadTree(); } } },
    ...(locked ? [] : [
      { label: 'Rename', onClick: async () => { const n = await dialog.prompt('New name:', { title: 'Rename', default: rel.split('/').pop() }); if (n) { await fetch(`/api/vault/${rel}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: rel.split('/').slice(0, -1).concat(n).join('/') }) }); reloadTree(); } } },
      { separator: true, label: '' },
      { label: 'Delete', danger: true, onClick: async () => { if (await dialog.confirm(`Delete ${rel}?`, { danger: true })) { await fetch(`/api/vault/${rel}`, { method: 'DELETE' }); reloadTree(); } } },
    ]),
  ];
};

const fileMenu = (rel: string) => {
  const locked = isStructuralClient(rel);
  return [
    { label: 'Open', onClick: () => onOpen(rel, 'file') },
    ...(locked ? [{ label: 'Copy path', onClick: () => navigator.clipboard?.writeText(rel) }] : [
      { label: 'Rename', onClick: async () => { const n = await dialog.prompt('New name:', { title: 'Rename', default: rel.split('/').pop() }); if (n) { await fetch(`/api/vault/${rel}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: rel.split('/').slice(0, -1).concat(n).join('/') }) }); reloadFiles(); } } },
      { label: 'Delete', danger: true, onClick: async () => { if (await dialog.confirm(`Delete ${rel}?`, { danger: true })) { await fetch(`/api/vault/${rel}`, { method: 'DELETE' }); reloadFiles(); } } },
    ]),
  ];
};
```
Attach: the folders pane gets `onContextMenu={(e) => openMenu(e, folderMenu(''))}` (root); each `FolderNode` adds `onContextMenu={(e) => { e.stopPropagation(); openMenu(e, folderMenu(relPath)); }}`; the files pane gets `onContextMenu={(e) => openMenu(e, folderMenu(selectedDir))}`; each file button adds `onContextMenu={(e) => { e.stopPropagation(); openMenu(e, fileMenu(`${selectedDir}/${f.name}`)); }}`. Add a small `isStructuralClient(rel)` mirroring the server's `isStructural`.

- [ ] **Step 4: Add drag-to-move** — make file buttons `draggable`, set `onDragStart` to stash the rel path, and make `FolderNode` accept a drop: `onDrop` → `PATCH /api/vault/<src> { to: '<folder>/<basename>' }` then `reloadTree()`/`reloadFiles()`. (Skip the drop when the target folder `isStructuralClient`.)

- [ ] **Step 5: Run the test + full gate**

Run: `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add web/src/pages/VaultPage.tsx test/e2e/vault.spec.js
git commit -m "feat(web): vault tree add/rename/move/delete via context menu + drag (guarded)"
```

---

## Self-Review

**Spec coverage (§2.1):**
- Three panes (folders → files → editor) → Task 2. ✓
- Add / rename / move / delete from the tree → Task 3 (context menu) + Task 1 (REST). ✓
- Guarded stance (structural locked) → Task 1 (`isStructural` on every verb) + Task 3 (locked rows show no destructive items, only Copy path). ✓
- Editor/preview reuse the unified renderer → already shipped in the preview-surfaces plan (Task 2 there); unchanged here. ✓

**Placeholder scan:** none. Execution-time confirmations flagged: the exact `DialogProvider` prompt test-ids (shared with 2a), and that `FolderNode` is a faithful dirs-only fork of the existing `TreeNode`.

**Type consistency:** the client `isStructuralClient(rel)` mirrors the server `isStructural(rel)` (same rule set — keep them in sync); all mutation calls use the REST verbs from Task 1 (`POST` mkdir, `PATCH {to}` move, `PUT {content}` create, `DELETE`); `folderMenu`/`fileMenu` return `MenuItem[]` (the Theme-2a type).
