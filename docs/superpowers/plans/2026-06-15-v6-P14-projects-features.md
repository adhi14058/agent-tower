# P14 — §9 Projects & features management + §4d consistent tiles — Implementation Plan

> **For the plan-lead (wave-execution):** **NO TDD — implement → verify.** **Parallel Wave 6** — verify
> your own files only, do NOT run whole-project typecheck/full suite, do NOT commit. You are the **sole
> Wave-6 editor of `ProjectsPage.tsx`, `TopBar.tsx`, `Rail.tsx`, `routes/projects.ts`,
> `routes/features.ts`, `lib/projects.js`, `lib/vault/webindex.js`**. Do NOT edit `App.tsx` (P12 owns it;
> P11 pre-wired the `'archived'` view slot — you only fill `<ArchivedView>`). Builds on P11 (feature
> menu has "Archive feature"; archived view slot) + P5 (`<ArtifactCard>`). Post-P1: vault root
> `~/.agent-tower/vault`; `Feature.archived?`/`archivedAt?` already in `web/src/types.ts` (P2).

**Goal:** Make a repo a first-class, reusable Project via local-path registration (§9a), archive a
feature non-destructively into a flat `archived/<fid>/` area with un-archive (§9b), and use the shared
`<ArtifactCard>` thumbnail tiles consistently on the Projects page (§4d).

**Architecture:** §9a registers a local repo path via `trackProject(path)` (projects.json) — no git
clone/remote. §9b moves everything feature-owned **except artifacts** (`features/<fid>/{meta.json,
digest.md}` + `memory/feature/<fid>/`) into `archived/<fid>/`, sets `web.json.archived:true` +
`archivedAt`, filters it from active views, and lists it on the Archived view; un-archive moves the
bundle back and clears the flag. Sessions keep their `feature` field (NOT reassigned to Unfiled).

**Tech Stack:** Express, React/TS, `lib/vault` (atomic + layout + webindex), `lib/projects`.

## Files
- Modify: `web/src/pages/ProjectsPage.tsx`, `web/src/components/TopBar.tsx`, `web/src/components/Rail.tsx`,
  `server/routes/projects.ts`, `server/routes/features.ts`, `lib/projects.js`, `lib/vault/webindex.js`
- Create: `web/src/components/ArchivedView.tsx`, `lib/vault/archive.js`

---

### Task 1: §9a — register a local repo as a Project
**Files:** `lib/projects.js`, `server/routes/projects.ts`, `web/src/pages/ProjectsPage.tsx`, `web/src/components/TopBar.tsx`.

- [ ] **Step 1:** Add `POST /api/projects` (or extend the existing projects route) taking a local repo
  `path` → validate it exists (a directory; best-effort git check) → `trackProject(path)` (projects.json)
  → return the new `ProjectSummary`. No clone/remote/creds.
- [ ] **Step 2:** Add an **"Add repo"** action on the **Projects page** and the **top bar** (a button →
  a small modal to pick/enter a local path). On success the project appears on the Projects page and is
  attachable to any feature.
- [ ] **Step 3:** Reframe a feature's `pinnedProjects` in the UI copy as **"repos attached to this
  feature."** (Backend field unchanged; this is wording + the attach flow already exists via
  `routes/features.ts`.)
- [ ] **Step 4: Verify** `(cd web && npx tsc … --noEmit)` + adding a path registers a project.

### Task 2: §4d — consistent artifact tiles on the Projects page
**Files:** `web/src/pages/ProjectsPage.tsx`.

- [ ] **Step 1:** Replace the flat pill list (`ProjectsPage.tsx:275` region) with the shared
  `<ArtifactCard>` thumbnail grid (from P5), degrading to a type-badge card when no thumb — consistent
  with the Gallery and the feature board.
- [ ] **Step 2: Verify** typecheck + the projects artifacts tile renders cards.

### Task 3: §9b — archive a feature (flat `archived/<fid>/`)
**Files:** Create `lib/vault/archive.js`; Modify `server/routes/features.ts`, `lib/vault/webindex.js`.

- [ ] **Step 1: `lib/vault/archive.js`** — `archiveFeature(fid)` + `unarchiveFeature(fid)`. Archive
  moves (atomic rename, not copy+delete — inv-9) `features/<fid>/meta.json` + `digest.md` and
  `memory/feature/<fid>/` into `archived/<fid>/{meta.json, digest.md, memory/}`; **does NOT move
  artifacts** (first-class, id-keyed, possibly shared) and **leaves session dirs in `sessions/<id>/`**;
  writes `archived:true` + `archivedAt` into the moved `meta.json`. Unarchive reverses it and clears the
  flags. Resolve all paths via `lib/vault/layout.js` (add an `archivedDir(fid)` resolver there if
  missing — that's still your lane file `layout.js`? NO — `layout.js` is not in your lane; instead build
  the `archived/<fid>/` path inside `archive.js` via `vaultRoot()` + `sanitizeSeg`, mirroring how
  layout.js does it, and note it in REVIEW-ME). Reuse the existing merge-op archive helper if one exists.
- [ ] **Step 2: routes/features.ts** — `POST /api/features/:fid/archive` → `archiveFeature` +
  `rebuildWebIndex()` + `broadcastAll({type:'tree'})`; `POST /api/features/:fid/unarchive` → reverse.
  Sessions' `feature` field is untouched (you can still open the archived feature + its sessions).
- [ ] **Step 3: webindex.js** — derive `archived`/`archivedAt` for a feature from its (possibly archived)
  `meta.json` so `web.json` marks it; ensure `listFeatures`/the feature builder includes archived
  features (flagged) so the Archived view can list them while active views filter them out.
- [ ] **Step 4: Verify** `node -e "require('./lib/vault/archive.js'); require('./lib/vault/webindex.js'); console.log('ok')"`.

### Task 4: Archived view + rail filter
**Files:** Create `web/src/components/ArchivedView.tsx`; Modify `web/src/components/Rail.tsx`.

- [ ] **Step 1:** Build `<ArchivedView>` (the slot P11 pre-wired in App): lists archived features with an
  **un-archive** action (→ `POST /api/features/:fid/unarchive`) and the ability to open the feature + its
  sessions read-only. Empty state when none.
- [ ] **Step 2:** Filter `archived:true` features out of the active **Rail** (avatars). The
  "Archive feature" entry P11 added to the feature-avatar context menu calls
  `POST /api/features/:fid/archive` (behind the existing confirm).
- [ ] **Step 3: Verify** archiving a feature removes it from the rail, lists it under Archived, and
  un-archive restores it. `(cd web && npx tsc … --noEmit)`.

### Task 5: Acceptance
- [ ] **Step 1:** Add/extend e2e (`projects.spec.js`, `feature-menu.spec.js`, new `archive-feature.spec.js`):
  registering a local path adds a project; archiving a feature moves its meta/digest/memory to
  `archived/<fid>/` (artifacts + session dirs stay), flags it archived, hides it from active views, lists
  it under Archived; un-archive restores it; sessions keep their `feature`.

## REVIEW-ME guidance
- Record how `archived/<fid>/` paths are built (you can't edit `layout.js` — note that you mirrored its
  conventions in `archive.js`; flag if a follow-up should move an `archivedDir()` resolver into
  `layout.js`).
- Confirm `pinnedProjects` are local paths (add-repo registers a path). No clone/remote per §9a.

## Self-review
- Local-path project registration (no clone); `<ArtifactCard>` tiles on Projects (§4d); feature archive
  is non-destructive (flat `archived/<fid>/`, artifacts + sessions untouched, sessions keep `feature`),
  with Archived view + un-archive; no `App.tsx` edits.
