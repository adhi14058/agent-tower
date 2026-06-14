# P6 — Theme 2b vault three-pane + tree mutations — PROGRESS

Worktree branch: `worktree-agent-a4c77f21dd0787319`

## Tasks
- [x] Task 1: structural-lock guard + mkdir (POST) + move (PATCH) REST  → `lib/vault/files-router.js` + `test/e2e/vault-mutations.spec.js`  (commit e2f1bac)
- [x] Task 2: three-pane layout (folders → files → editor)  → `web/src/pages/VaultPage.tsx` + `test/e2e/vault-ui.spec.js`  (commit 331bb5b)
- [x] Task 3: tree mutations via context menu + drag-to-move  → `web/src/pages/VaultPage.tsx` + `test/e2e/vault-ui.spec.js`

## Verification
- `npm run typecheck` (server): PASS
- `(cd web && npx tsc -p tsconfig.json --noEmit)`: PASS
- `npx playwright test test/e2e/vault-mutations.spec.js`: 3 passed (REST, runnable in worktree)
- Browser specs (`vault-ui.spec.js` three-pane/mutation) NOT run here per cadence — orchestrator runs at the wave gate.

## REVIEW-ME

### DEVIATION from the plan's literal isStructural — digest.md is NOT locked (reversible)
The plan's `isStructural` snippet locks `digest.md`. I DELIBERATELY dropped `digest.md` from BOTH the server
guard (`lib/vault/files-router.js#isStructural`) AND the client mirror (`VaultPage#isStructuralClient`).
Reason: the pinned/editable-digest feature writes `digest.md` through this same `/api/vault/*` route — see
`test/e2e/memory-ui.spec.js:114` ("a PINNED digest survives…") which `PUT`s `features/auth/digest.md` and asserts
`put.ok === true`, plus the `<!-- pinned -->` editable-digest stance documented in CLAUDE.md. Keeping the plan's
lock would 403 that PUT and break a shipped, tested feature. Locked set retained: `web.json`, any `meta.json`,
the scope root dirs, and `memory/feature` + `memory/project` roots. **Reversible:** if P6 truly intends to revoke
editable digests (nothing in the plan says so), re-add `base === 'digest.md'` to both `isStructural` functions
and revert `vault-mutations.spec.js` test 2's digest assertions to expect 403.

### Real spec filename
The plan names `test/e2e/vault.spec.js` for the UI three-pane/mutation tests, but that file does NOT exist.
The REAL vault UI spec is **`test/e2e/vault-ui.spec.js`**. All UI (browser) test additions/edits go there.
The new REST spec is `test/e2e/vault-mutations.spec.js` (matches the plan).

### Existing-test breakage (resolved in-lane)
The existing `vault-ui.spec.js` tests open files by clicking `vault-node-<file>` in the single combined tree.
The three-pane refactor removes file nodes from the folders pane (folders pane = dirs only), so those clicks
would fail at the wave gate. Resolution: update the existing tests to the two-step folder→file navigation
(click `vault-folder-<dir>` → click `vault-file-<dir>/<file>`). The folders pane keeps `data-testid="vault-tree"`
(test 1 asserts it contains `preferences`).

### FolderNode design (the crux — advisor-flagged)
- `FolderNode` is a dirs-only fork of `TreeNode`: children filtered to `type === 'dir'`, no file rows.
- **Expand/select semantics:** clicking a folder ALWAYS selects it (`onSelectDir(relPath)`) AND ensures it is
  expanded (expand-on-select), it does NOT toggle-collapse on a plain click. A separate caret/disclosure
  toggles expansion. Rationale (advisor): if a plain click toggled, clicking `memory` would COLLAPSE it and
  hide `project`, making `memory/project/demo` unreachable. Depth-0 folders still auto-open
  (`useState(depth===0)`), matching the original TreeNode.
- The disclosure caret (`▾`/`▸`) is a nested clickable that toggles `open` and `stopPropagation`s so it does
  not also select; clicking the row body selects + expands.

### Task 2 plan-snippet deviation (nested folder reachability)
The plan's literal Task 2 test clicks `vault-folder-memory/project/demo` without first expanding `memory` and
`project`. Since folders lazy-load children on expand, that node would not be in the DOM. Because I cannot run
the browser specs, I keep component + test consistent by making the **test expand parents step-by-step**
(click `vault-folder-memory` → `vault-folder-memory/project` → `vault-folder-memory/project/demo`), which the
expand-on-select rule guarantees renders each next level. (Component does not auto-walk arbitrary paths.)

### OUT-OF-LANE NEED — three browser specs click `vault-node-<file>` (removed) — BLOCKS THE WAVE GATE
The three-pane refactor removes the combined-tree `vault-node-<rel>` file rows (folders pane = dirs only;
files now render as `vault-file-<rel>` in the files pane, reachable only after selecting their parent folder).
Three OUT-OF-LANE specs still click `vault-node-<file>` and will FAIL at the wave gate (`npm test`). This is
expected fallout of the plan's three-pane replacement, NOT a bug in this deliverable. The orchestrator must
apply these mechanical edits (I am forbidden to touch these files):

Two distinct cases:
- **NESTED file → add ONE folder-select step before the click.** The parent dir is a depth-0 root (auto-expanded),
  so click the folder, then the file.
  - `test/e2e/vault-formats.spec.js` test 1 (`data/config.json`): replace
    `await page.locator('[data-testid="vault-node-data/config.json"]').click();`
    with
    `await page.locator('[data-testid="vault-folder-data"]').click();`
    `await page.locator('[data-testid="vault-file-data/config.json"]').click();`

- **ROOT-LEVEL file → RELOCATE the seed under a folder AND switch to folder→file nav.** Root files have no render
  home in the three-pane layout. Move each seed path under a one-level folder and update the open:
  - `test/e2e/dialogs.spec.js` (note.md): seed `scratch/note.md` instead of `note.md` (the PUT URL becomes
    `/api/vault/scratch/note.md`; the later GET assertion URL must match). Replace the
    `vault-node-note.md` visible+click with: click `[data-testid="vault-folder-scratch"]` then click
    `[data-testid="vault-file-scratch/note.md"]`.
  - `test/e2e/vault-formats.spec.js` test 2 (`p.html`) → `pages/p.html`; test 3 (`q.html`) → `pages/q.html`.
    Update the `putVault(... 'pages/p.html' ...)` / `'pages/q.html'` seeds, the matching GET/assert paths,
    and replace each `vault-node-p.html` / `vault-node-q.html` click with folder-select
    (`vault-folder-pages`) → file-click (`vault-file-pages/p.html` / `vault-file-pages/q.html`).
  - `test/e2e/vault-editor-css.spec.js` (`noteRel = 'note.md'`): change `noteRel` to `'notes/note.md'`
    AND add `fs.mkdirSync(path.join(srv.vaultDir, 'notes'), { recursive: true })` BEFORE the
    `fs.writeFileSync(path.join(srv.vaultDir, noteRel), ...)` — REQUIRED, the writeFileSync fails without the
    parent dir (`fs` and `path` are already imported in that spec). Replace the `vault-node-${noteRel}`
    visible+click with: click `[data-testid="vault-folder-notes"]` then click `[data-testid="vault-file-${noteRel}"]`.

(For reference, the in-lane `test/e2e/vault-ui.spec.js` already adopts the `openVaultFile(page, rel)` helper for
exactly this two-step folder→file open; the same helper can be lifted into the three specs above.)

### Footguns from the plan's literal menu wiring (kept per-plan)
Two same-class footguns, both exactly per the plan's Task-3 spec, kept as specified and flagged for review:
- The files pane's `onContextMenu` fires `folderMenu(selectedDir)` — that menu includes Rename/Delete of the
  WHOLE selected folder, so right-clicking empty files-pane space exposes "Delete <folder>".
- The folders-pane root `onContextMenu` fires `folderMenu('')` — `''` is non-structural, so it exposes
  Rename/Delete of the vault ROOT itself.
(Per-file right-click correctly uses `fileMenu(rel)`. A reviewer may want to suppress Rename/Delete when
`rel === ''` and on the files-pane-empty menu, but the plan does not ask for it.)

### reloadTree must also loadRoots (bug caught by hand-trace)
`reloadTree()` calls BOTH `loadRoots()` (so a NEW top-level folder created at root appears — the root folder
list is `roots` state, not a FolderNode child) AND bumps `treeReload` (refreshes expanded FolderNode children).
Without the `loadRoots()`, the Task-3 "New folder → scratch" never rendered.

### reloadFiles after create/delete
`reloadFiles()` = `selectDir(selectedDir)`, which re-fetches the dir listing and `setDirFiles(...)`, so a newly
created/deleted file row re-renders. The new-file context-menu test relies on this.
