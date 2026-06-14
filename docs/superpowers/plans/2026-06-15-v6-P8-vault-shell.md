# P8 — §8 Vault page shell (scope rail + adaptive tree + plumbing/icons + UUID/folder bugs) — Implementation Plan

> **For the plan-lead (wave-execution):** **NO TDD — implement → verify.** **Parallel Wave 4** — verify
> your own files only, do NOT run whole-project typecheck/full suite, do NOT commit. You **render**
> `<VaultFileViewer>` (built in parallel by P9) against the **frozen `VaultFileViewerProps`** in
> `web/src/types.ts` — import it; the file won't exist until the wave merges, and that's fine (the
> orchestrator typechecks the merged tree). Post-P1: vault root is `~/.agent-tower/vault`.

**Goal:** Replace the vault page's tree+content two-pane with the §8e three-pane scope browser
(scope rail → adaptive tree → universal viewer), hide plumbing files (§8a), add VS Code-style file/folder
icons (§8f), resolve session UUIDs to friendly names (§3c), and clear the viewer when a folder is
selected (§3b).

**Architecture:** A left **scope rail** (`Sessions · Features · Memory · Projects · Preferences ·
Archived`) picks what the middle **adaptive tree** shows; the tree is flat when shallow and expandable
when nested, with readable names + per-type icons + plumbing hidden; the right pane renders the §8d
`<VaultFileViewer>` (P9). The server `files-router` gains scope-aware listing.

**Tech Stack:** React/TS, Express files router, inline SVG icons (no new dep).

## Files
- Modify: `web/src/pages/VaultPage.tsx` (becomes the three-pane container)
- Create: `web/src/components/VaultScopeRail.tsx`, `web/src/components/VaultTree.tsx`,
  `web/src/components/FileIcon.tsx`
- Modify: `lib/vault/files-router.js` (scope-aware listing)

---

### Task 1: Scope-aware listing in the files router (§8e)
**Files:** `lib/vault/files-router.js`.

- [ ] **Step 1:** Read the current router to learn its listing/serve endpoints. Add a scope mapping so a
  scope id resolves to its on-disk root(s): `sessions→sessions/`, `features→features/`,
  `memory→memory/`, `projects→memory/project/` (+ project digests), `preferences→preferences/`,
  `archived→archived/`. Expose a `GET /api/vault/scope/:scope` (or extend the existing list endpoint
  with a `scope` query) returning the entries for that scope. Keep path resolution going through
  `lib/vault/paths.js`/`layout.js` (no manual joins) and keep the path-traversal guards.
- [ ] **Step 2:** Add a **filter for plumbing** (§8a): by default omit `pending.md` and stray `*.tmp`;
  accept a `?system=1` to include them. (UUID→name resolution is client-side, Task 4.)
- [ ] **Step 3: Verify** `node -e "require('./lib/vault/files-router.js'); console.log('ok')"` → `ok`.

### Task 2: `FileIcon.tsx` — VS Code-style per-type icons (§8f, inline SVG)
**Files:** Create `web/src/components/FileIcon.tsx`.

- [ ] **Step 1:** Build a small component mapping by extension (`ts js json md html css png svg pdf csv
  yml toml sh py …`) to an inline SVG glyph (a tiny curated set; a generic file glyph fallback), and
  folders to open/closed folder glyphs with optional special icons for `artifacts/`, `memory/`,
  `_archive/`. Color via theme tokens (`var(--text-2)` etc.) so P15 can restyle. Props:
  `{ name: string; isDir: boolean; open?: boolean }`.
- [ ] **Step 2: Verify** typecheck (run at wave boundary).

### Task 3: `VaultScopeRail.tsx` + `VaultTree.tsx` (§8e)
**Files:** Create both.

- [ ] **Step 1: `VaultScopeRail`** — a far-left rail of the six scopes; props
  `{ scope, onScope }`; active scope highlighted (theme tokens). It abstracts the flat on-disk vault
  into meaning.
- [ ] **Step 2: `VaultTree`** — the middle adaptive tree for the selected scope: fetches the scope's
  entries, renders rows with `<FileIcon>` + a **readable name** (Task 4) + a `⌕` filter within the
  scope. Flat when entries are shallow; expandable when they nest (a session's `artifacts/<slug>/…`, a
  feature's `memory/` + `_archive/`). Row click selects a file (→ viewer); folder click selects a folder
  (→ clears viewer, §3b). Carry the existing context menu (New file/folder/Rename/Delete) where it
  applied before.
- [ ] **Step 3: Verify** typecheck (wave boundary).

### Task 4: UUID→name resolution (§3c)
**Files:** `web/src/components/VaultTree.tsx` (and/or `VaultPage.tsx`).

- [ ] **Step 1:** For `sessions/<uuid>/` entries, resolve the UUID to the session's friendly name via
  `web.json` (the same pattern `SessionTree.tsx:114` uses for project psegs — pass in the sessions map
  / fetch `/api/sessions` + dormant rows). Show the friendly **name** as the row label and keep the raw
  UUID as a subtitle/`title=` tooltip for disambiguation.
- [ ] **Step 2: Verify** a session folder renders its name, not the raw UUID (manual reasoning; covered
  by the e2e in Task 6).

### Task 5: Assemble the three-pane `VaultPage.tsx` (§8e + §3b)
**Files:** `web/src/pages/VaultPage.tsx`.

- [ ] **Step 1:** Replace the two/three-pane body with: `<VaultScopeRail>` | `<VaultTree>` |
  `<VaultFileViewer relPath={selected} onLink={…} onSaved={…} />`. Lift state: `scope`, `selected`
  (file rel path | null), `selectedDir`.
- [ ] **Step 2: §3b — folder select clears the viewer:** when a folder/dir node is selected, set
  `selected = null` so the viewer shows its empty state (don't leave the previously-opened file
  rendered). Remove the old early-return-on-folder behavior (`VaultPage.tsx:299` region).
- [ ] **Step 3: onLink resolution:** implement `onLink(target)` here (the shell knows the tree) —
  resolve a `[[wikilink]]` target to a vault-rel path (same-dir first, then basename fallback, the prior
  `resolvePreviewLink` logic) and set `selected`. P9's viewer only *calls* `onLink(target)`.
- [ ] **Step 4: Remove the old inline md/html/text/image render** from `VaultPage.tsx` (it moves into
  P9's `<VaultFileViewer>`). Keep frontmatter chips only if they belong to the shell; otherwise let the
  viewer own rendering.
- [ ] **Step 5: Verify** the web typecheck at the wave boundary (with P9's file present).

### Task 6: Acceptance specs
- [ ] **Step 1:** Update/extend `vault-ui.spec.js` / `vault-files.spec.js`: selecting a scope changes
  the tree; `pending.md` is hidden by default and revealed by the system toggle; a `sessions/<uuid>`
  row shows the friendly name; selecting a folder clears the right pane (§3b). (Run only if the spec
  boots cleanly in isolation; otherwise the orchestrator runs it at the wave boundary.)

## REVIEW-ME guidance
- The scope→on-disk mapping and which dirs each scope surfaces involves judgment (e.g. does "Memory"
  show all three layers?). Record your mapping. Keep the §8b JSON editor + §8d renderers OUT of scope —
  they're P9; you only render `<VaultFileViewer>`.

## Self-review
- Three-pane scope browser; plumbing hidden w/ toggle; per-type icons; UUID→name; folder-select clears
  the viewer; `<VaultFileViewer>` rendered against the frozen prop contract.
