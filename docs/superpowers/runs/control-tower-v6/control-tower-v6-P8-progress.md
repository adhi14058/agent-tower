# P8 — §8 Vault page shell (scope rail + adaptive tree + plumbing/icons/UUID/folder bugs)

## Work log

### Implement (Tasks 1–6)
- **Task 1 — scope-aware files-router (`lib/vault/files-router.js`)**
  - Added `GET /api/vault/scope/:scope` returning `{ scope, path, entries }` for the scope's
    on-disk root. An absent root (e.g. `archived` on a vault that never merged a feature)
    returns an **empty listing (200)**, not 404; an unknown scope id → 404.
  - Added the §8a **plumbing filter** (`isPlumbing` = `pending.md` || `*.tmp`), applied to the
    scope listing AND the drill-down `GET /api/vault/<dir>` listing. `?system=1` reveals them.
  - Exported `SCOPE_ROOT_MAP` + `isPlumbing`.
- **Task 2 — `FileIcon.tsx` (new)** — VS Code-style per-type icons, inline SVG, **no new dep**.
  Per-extension color + a tiny SVG type token (TS/JS/`{ }`/`<>`/…), an image picture-mark for
  image types, a generic two-line document fallback; open/closed folder glyphs with special
  dir hints for `artifacts/` `◫`, `memory/` `◔`, `_archive/` `⌗`. Colors via theme tokens.
- **Task 3 — `VaultScopeRail.tsx` + `VaultTree.tsx` (new)**
  - `VaultScopeRail`: far-left rail of the six scopes; `{ scope, onScope }`; active scope =
    accent border + tinted fill (`bg-accent-bg`); `aria-current` on the active row.
  - `VaultTree`: adaptive tree for the selected scope — flat at the root, expandable per dir
    (recursive `TreeNode`, lazy child fetch via `GET /api/vault/<dir>`). `⌕` filter, system
    toggle (drives `?system=1`), per-row `<FileIcon>`, context menu (New file/folder/Rename/
    Delete) for non-structural rows. File click → `onSelectFile`; folder click → `onSelectDir`.
- **Task 4 — UUID→name (§3c)** — `VaultTree` fetches `/api/sessions` (live ∪ dormant) into a
  `Map<id,name>`; for a top-level `sessions/<uuid>` dir it shows the friendly **name** as the
  label and keeps the raw UUID as the row `title=` tooltip. Falls back to the raw name gracefully.
- **Task 5 — `VaultPage.tsx` (rewritten)** — three-pane container:
  `<VaultScopeRail>` | `<VaultTree>` | `<VaultFileViewer relPath onLink onSaved>`. Lifts
  `scope` / `selected` (file) / `selectedDir` (folder) / `reloadKey`. Removed the old inline
  md/html/text/image render + Toast editor (those moved to P9's `<VaultFileViewer>`).
- **Task 6 — specs** — see Acceptance below.

## Scope → on-disk mapping (the judgment call recorded per the plan)
| Scope         | On-disk root (vault-rel) | Notes |
|---------------|--------------------------|-------|
| `sessions`    | `sessions/`              | session dirs, UUID→name resolved client-side (§3c) |
| `features`    | `features/`              | feature dirs + `digest.md` |
| `memory`      | `memory/`                | **all three layers** (drill into `memory/feature`, `memory/project`) |
| `projects`    | `memory/project/`        | project-scoped memory + digests |
| `preferences` | `preferences/`           | preference notes + `proposed/` + `digest.md` |
| `archived`    | `features/_archive/`     | merge-op archived features; absent on most vaults → **empty-state** |

**Deliberate v1 decisions (so the spec-reviewer doesn't flag them):**
- `memory` ⟂ `projects` **overlap is intentional** — scopes are VIEWS, not a disk partition.
- `archived` maps ONLY to `features/_archive/` (the merge-op archive). The vault has **no
  top-level `archived/` dir**; archived content otherwise lives in scattered `_archive/` subdirs
  (reachable by drilling each scope) and archived features are a *flag* in meta.json. Aggregating
  every `*/_archive/` is deferred; an empty-state is shown when `features/_archive/` is absent.
- `features` does **not** merge feature-memory (`memory/feature/<fid>`) under the feature node —
  feature-memory is reachable via the `memory` scope. A cross-root merge is a deferred refinement.
- **Drag-to-move was dropped** from the new tree (the old VaultPage had it). The plan asked only
  for the context menu; drag semantics across a scope-rooted tree are ambiguous. Move still works
  via the context-menu **Rename** (PATCH). Recorded as a deliberate omission, not a regression.

## CONTRACT for P9 (`<VaultFileViewer>`) — match these exactly
- **Props (frozen, `web/src/types.ts#VaultFileViewerProps`):** `relPath: string | null`,
  `onLink?: (target: string) => void`, `onSaved?: (relPath: string) => void`.
- **`onLink(target)`** — the **shell** owns wikilink resolution. The viewer ONLY calls
  `onLink(target)` with the bare `[[target]]` text. The shell resolves it (same-dir-first using
  the currently-selected file's dir, else a basename `<target>.md`), infers the owning scope, and
  selects the file. Do not resolve paths in the viewer.
- **`onSaved(relPath)`** — call after a successful save/create so the shell bumps `reloadKey` and
  the tree re-lists (a new/renamed file appears). The arg is the saved vault-rel path.
- **`relPath == null` empty state** — the shell sets `relPath = null` when a folder is selected
  (§3b) or on scope switch. P9 should render its empty state here. **Suggested shared testid:**
  `data-testid="vault-viewer-empty"` on that empty state (P8's §3b e2e asserts §3b via the *tree
  row* losing `aria-selected`, so it does not depend on this testid — but pinning it lets a future
  viewer-side assertion be faithful).

### Tree navigation testids P9's `vault-formats.spec.js` MUST use
The tree is now **scope-rooted** — it shows ONLY files under the six scope roots above. A
root-level fixture dir (e.g. the old `vault-formats` `data/config.json`, `pages/p.html`) is
**unreachable**. P9 must **reseed fixtures under a scope** (e.g. `preferences/config.json`,
`preferences/page.html`) and navigate:
- scope: `[data-testid="vault-scope-<scope>"]` (sessions·features·memory·projects·preferences·archived)
- folder: `[data-testid="vault-folder-<relpath>"]` (e.g. `vault-folder-preferences/sub`)
- file:   `[data-testid="vault-file-<relpath>"]`   (e.g. `vault-file-preferences/config.json`)
- a folder/file row sets `aria-selected`; folders expand via `vault-folder-toggle-<relpath>`.
- system toggle: `[data-testid="vault-system-toggle"]`; filter: `[data-testid="vault-tree-filter"]`.

### Spec-review fix (attempt 1)
- **§8a tooltip on the revealed `pending.md` row** — the spec requires "a tooltip explaining
  `pending.md` when shown." Originally only the system-toggle button carried the explanation;
  added a `pending.md`-special case in `labelFor` so the revealed row itself has an explanatory
  `title=`. Asserted in `vault-ui.spec.js` (`title` ~= /delta inbox/).

### Code-review fix (BLOCKING — caught + fixed)
- **Scope-root prefix dropped at the tree root** (`VaultTree.tsx`). The scope endpoint returns
  **bare** entry names; the root `TreeNode`s were seeded with `parentRel=""`, so a root row's
  `rel` was a bare name (`<uuid>`) instead of the real vault-rel path (`sessions/<uuid>`). Every
  drill-down `GET /api/vault/<uuid>` 404'd → children never loaded; file selection + mutations
  hit the wrong path. **Fix:** seed root nodes `parentRel={SCOPE_ROOT[scope]}`; thread `parentRel`
  into `labelFor` so §3c root-detection is `parentRel === 'sessions'` (was the now-wrong
  `rel === name`); scope-qualify the root `key` (`${scope}/${name}`) so a same-named root entry in
  two scopes doesn't reconcile to one stale TreeNode. Updated `vault-ui.spec.js` testids to the
  scope-rooted paths (`vault-folder-sessions/<uuid>`, `vault-file-preferences/rotate.md`, …).
  **Confirmed:** `vault-ui.spec.js` 4/4 green after the fix (was 2/4 timing out before).

## Acceptance specs
- **`test/e2e/vault-files.spec.js`** (REST-only, runs in isolation, **7 passed**): added 3 tests —
  scope listing maps to roots (+ archived empty-state + unknown→404); plumbing hidden unless
  `?system=1` (scope + drill-down); §3c data source (pre-seeded session → `/api/sessions` dormant
  row carries the friendly name).
- **`test/e2e/vault-ui.spec.js`** (rewritten for the new shell — builds in `beforeAll`, so it runs
  at the **wave gate** with P9's `VaultFileViewer` present, NOT in P8's isolated tree): asserts the
  three panes; scope-rail switches the tree; `sessions/<uuid>` shows the friendly name (raw UUID in
  `title`); plumbing hidden + system-toggle reveals `pending.md`; §3b folder-select clears the file
  selection (file row → `aria-selected="false"`); empty vault → empty state.

## Verification
- Server: `node -e "require('./lib/vault/files-router.js')"` → ok.
- `npx playwright test test/e2e/vault-files.spec.js` → **7 passed** (REST, no build).
- `vault-ui.spec.js` NOT run in P8's tree (its `beforeAll` build needs P9's `VaultFileViewer`,
  absent until the wave merges) — runs at the boundary gate, by design.
- Web tsc NOT run (P9's file missing + siblings mid-edit) — P8 components are type-correct by
  inspection against the frozen `VaultFileViewerProps`.

## REVIEW-ME
- **Cross-plan risk (no plan owns it):** `test/e2e/vault-editor-css.spec.js` guards the **Toast UI
  editor toolbar CSS**. That editor moved into P9's `<VaultFileViewer>`. P9's plan names
  `vault-formats` + `vault-ui` but **not** `vault-editor-css` — it will break at the gate and
  neither plan claims the fix. The Toast editor is P9's surface, so the fix belongs there. Flagged
  for the orchestrator to route to P9 (or drop if P9's JSON/code editor is not Toast-based).
- **Unrun-in-lane (sound by inspection, verified at the gate):** the client half of §3c
  (`/api/sessions` fetch → name Map → `labelFor`), the §3b `aria-selected="false"` rendering, and
  the system-toggle auto-reload (open `TreeNode`s re-fetch children when `ctx.system` flips because
  `loadChildren` re-derives). The §3c **data source** is independently proven by the REST test above.
- **Out of lane (untouched, by design):** `vault-formats.spec.js` (P9 extends it),
  `vault-editor-css.spec.js` (P9 surface), `App.tsx` (constructs `<VaultPage openPath>` — the
  `openPath` prop + its deep-link/`openInVault` behavior are **preserved**: a file path opens in
  the viewer, a folder path like `sessions/<id>` selects the folder in its scope).
