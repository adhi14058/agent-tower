# P6 — Theme 2b vault three-pane + tree mutations — PROGRESS

Worktree branch: `worktree-agent-a4c77f21dd0787319`

## Tasks
- [ ] Task 1: structural-lock guard + mkdir (POST) + move (PATCH) REST  → `lib/vault/files-router.js` + `test/e2e/vault-mutations.spec.js`
- [ ] Task 2: three-pane layout (folders → files → editor)  → `web/src/pages/VaultPage.tsx` + `test/e2e/vault-ui.spec.js`
- [ ] Task 3: tree mutations via context menu + drag-to-move  → `web/src/pages/VaultPage.tsx` + `test/e2e/vault-ui.spec.js`

## REVIEW-ME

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

### reloadFiles after create/delete
`reloadFiles()` = `selectDir(selectedDir)`, which re-fetches the dir listing and `setDirFiles(...)`, so a newly
created/deleted file row re-renders. The new-file context-menu test relies on this.
