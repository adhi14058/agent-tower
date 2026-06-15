# P14 — Projects & features management (§9a add-repo · §9b archive feature · §4d artifact tiles)

Plan-lead progress log. Wave 7, last remaining plan. Builds on P11 (archive menu entry +
pre-wired `archived` view slot) and P5 (`<ArtifactCard>`).

## Lane (sole editor)
- Modify: `web/src/pages/ProjectsPage.tsx`, `web/src/components/TopBar.tsx`,
  `web/src/components/Rail.tsx`, `server/routes/projects.ts`, `server/routes/features.ts`,
  `lib/projects.js`, `lib/vault/webindex.js`
- Create: `web/src/components/ArchivedView.tsx`, `lib/vault/archive.js`

## Work log

### Orientation (read current state)
- Read spec §9a/§9b/§4d, all lane files, plus deps (layout.js, meta.js, atomic.js, paths.js,
  ArtifactCard.tsx, GalleryPage.tsx, App.tsx slot+featureMenu, types.ts, lib/api).
- Key facts learned:
  - App passes its raw `features` state straight to `<Rail>` (no archived filter upstream) →
    **Rail must filter `archived:true`** itself (Task 4 Step 2).
  - `Feature` type already carries `archived?`/`archivedAt?`; `GlobalViewKey` already includes
    `'archived'`; `ArtifactCardProps` already exists. P11 wired the archive-menu entry (graceful
    404 fallback) + the `case 'archived'` placeholder.
  - `ArtifactCard` key/testids are `session/slug` via `cardKeyOf`; takes `scopeLine`; opens via
    `openArtifactDrawer`. Gallery is the reference pattern.
  - `webindex.rebuildWebIndex` scans `features/<fid>/` only. Archiving MOVES the feature dir out to
    `archived/<fid>/`, so the rebuild must ALSO scan `archived/` and include those features flagged
    `archived:true`. `vaultContentTargets()` already lists `archived/` for the danger-zone wipe.
  - `features.ts` already has the repos attach flow (`POST /api/features/:fid/repos` calls
    `trackProject`) — §9a Step 3 is wording, not new backend.

### Implementation
- **Task 3 (§9b archive) — backend**
  - `lib/vault/archive.js` (NEW): `archiveFeature(fid)` / `unarchiveFeature(fid)` + helpers
    (`archivedFeatureDir`, `archivedMetaPath`, `readArchivedMeta`). Archive moves (atomic
    `fs.renameSync`, no copy+delete) `features/<fid>/` (carries meta.json + co-located
    digest.md) → `archived/<fid>/` and `memory/feature/<fid>/` → `archived/<fid>/memory/`,
    then stamps `archived:true`+`archivedAt`. Un-archive reverses + clears flags. Does NOT
    touch artifacts or session dirs (sessions keep their `feature` field). Idempotent on a
    re-call (already-archived / already-live → success).
  - `server/routes/features.ts`: `POST /:fid/archive` + `POST /:fid/unarchive` →
    archive/unarchive + `rebuildWebIndex()` + `broadcastAll({type:'tree'})`. Archive
    pre-checks `readFeatureMeta` (live dir); unarchive does NOT (live dir is gone), letting
    `unarchiveFeature` validate the bundle and 404 on miss.
  - `lib/vault/webindex.js`: added `featureSlice(meta)` (normalizes `archived`/`archivedAt`);
    feature scan now ALSO walks `archived/<fid>/` (forcing `archived:true`, disk-is-truth);
    `reindexSession`'s inline feature build reuses `featureSlice`. Rollup loop (step 5) is
    archive-safe (readFeatureMeta returns null for archived → write-back skipped; flags on
    the slice survive). Preserved P5's `STATUS_RANK`/`worstStatus` untouched.
  - Verified end-to-end with a temp-vault round-trip: dir+digest+memory move on archive,
    meta flagged, web.json reflects it, OTHER feature untouched; full reverse on un-archive.
- **Task 1 (§9a add-repo)**
  - `server/routes/projects.ts`: `POST /api/projects {path}` — resolves abs path, validates
    it's an existing directory (400 otherwise), best-effort `.git` check (informational
    `isGit`, never rejects), `trackProject(path)`, returns `{name, path, isGit}` (201). No
    clone/remote/creds.
  - `web/src/components/TopBar.tsx`: "Add repo" utility button (`topbar-add-repo`) → a
    `useDialog().prompt` modal → POST → on success routes to Projects via `onView('projects')`
    + fires optional `onAddedRepo?()` (default no-op, so App needs no edit). Self-contained.
  - `web/src/pages/ProjectsPage.tsx`: "+ add repo" button in the `# projects` header →
    same prompt→POST flow; on success `onChanged()` (App refresh) + selects the new project.
  - §9a Step 3 (wording): `pinnedProjects` already surfaced via the feature "Add repo…" flow
    (Rail/App, out of lane); no copy lived on my lane's surfaces to reframe. Noted in REVIEW-ME.
- **Task 2 (§4d artifact tiles)**
  - `web/src/pages/ProjectsPage.tsx#ProjectArtifacts`: replaced the flat pill list with the
    shared `<ArtifactCard>` thumbnail grid (deduped by id), `onOpen={openArtifactDrawer}`,
    `scopeLine` = contributing session — same tile/degrade-to-badge as the Gallery.
- **Task 4 (Archived view + rail filter)**
  - `web/src/components/ArchivedView.tsx` (NEW): self-fetches archived features via
    `getFeatures()` (filters `archived`, sorts by `archivedAt` desc), per-row Un-archive
    (confirm → `POST /:fid/unarchive` → reload) + Open (`onOpenFeature?`), empty + error +
    loading states. Sole prop `onOpenFeature?` (default no-op) → one-line App wiring.
  - `web/src/components/Rail.tsx`: filters `archived:true` out of the avatar spine via
    `activeFeatures` memo (used for both the rollup and the render).

### Verify (lane-only, per wave-isolation policy — NO build, NO commit)
- `npm run typecheck` (server .ts) — clean.
- `cd web && npx tsc -p tsconfig.json --noEmit` — clean.
- `node -e "require('./lib/vault/archive.js'); require('./lib/vault/webindex.js'); require('./lib/projects.js')"` — ok.
- Functional archive/unarchive temp-vault round-trip — all assertions pass.
- Hooks-order check (TopBar/ProjectsPage/Rail/ArchivedView): all hooks unconditional at the
  top, no hook after an early return. (Guards #310.)

## REVIEW-ME (judgement calls)
- **`archived/<fid>/` path building (layout.js out of lane).** Built inside `archive.js` via
  `vaultRoot()` + `path.join('archived', sanitizeSeg(fid))`, mirroring layout.js#featureDir
  (`j('features', sanitizeSeg(fid))`). FOLLOW-UP: a single source of truth would lift an
  `archivedDir(fid)` resolver into `layout.js` and have archive.js call it. The danger-zone
  wipe (`vaultContentTargets`) already lists top-level `archived/`, so it's wipe-covered.
- **Atomic move = `fs.renameSync` (not copy+delete).** Single-tree rename, no copy+delete
  window — matches inv-12 spirit and the spec's "atomic rename, not copy+delete." `moveDir`
  refuses to clobber an existing dest (caller state guards it).
- **`pinnedProjects` ARE local paths (psegs of local paths).** `POST /api/projects` registers
  a local path via `trackProject`; the feature attach flow (`/repos`) pins its pseg. No
  clone/remote anywhere (§9a). Step 3 wording: no `pinnedProjects` copy renders on my lane's
  files, so there was nothing to reword here — the attach UI ("Add repo…") lives in Rail/App.
- **Add-repo refresh wiring.** ProjectsPage's add uses its existing `onChanged` (App refresh) —
  fully working. TopBar can't add a REQUIRED prop (App is out of lane), so it takes an
  OPTIONAL `onAddedRepo?` (default no-op) and routes to Projects on success; until App wires
  `onAddedRepo`, the TopBar path relies on App's `tree`-driven refresh for the new repo to
  surface. ProjectsPage is the canonical, immediate surface. POSSIBLE ORCHESTRATOR FOLLOW-UP:
  pass `onAddedRepo={() => refresh()}` to `<TopBar>` in App.tsx (one line, out of my lane).
- **ArchivedView prop contract:** `{ onOpenFeature?: (fid: string) => void }` — default no-op.
  App wires `<ArchivedView onOpenFeature={selectFeature} />` (or bare `<ArchivedView/>`).
- **App.tsx `case 'archived'` slot-swap → `<ArchivedView/>` is the ORCHESTRATOR's wave-boundary
  handshake** (App.tsx is out of my lane; I left the placeholder untouched).
- **Ruled out:** reassigning archived-feature sessions to Unfiled (spec: keep `feature`);
  moving artifacts (spec: NOT moved); a bespoke add-repo modal (reused the standard
  `useDialog().prompt`); a read-only session viewer in ArchivedView (beyond the slot contract —
  "Open" routes to the feature board where its sessions render as usual).

## Reviews
- **Spec-compliance review (fresh agent #1): `SPEC_OK`** — all of §9a/§9b/§4d met, nothing extra,
  interfaces line up, P5 status rollup preserved. One nit (unused `digestPath` import) → fixed.
- **Code-quality review (fresh agent #2): no BLOCKERs.** Hook-order clean (no #310 risk).
  Two SHOULD-FIX (both in archive.js recovery paths) + nits → ALL FIXED:
  - Partial-failure orphaned memory: `archiveFeature`/`unarchiveFeature` are now
    IDEMPOTENT-COMPLETING — the moves run unconditionally (no-op via `moveDir` if already done),
    so a retry after a mid-way crash finishes the remaining moves instead of falsely reporting
    "done" while leaving live notes orphaned (which `rebuildWebIndex` would mis-index).
  - fid-reclaim clobber: `unarchiveFeature` now throws a `ConflictError` (→ route maps to **409**)
    when a LIVE feature has reclaimed the archived fid — refuses to clobber/merge; the bundle is
    preserved (inv-9). The route maps `.conflict` → 409, else 404.
  - Removed the unused `readArchivedMeta` export (YAGNI).
  - "ArchivedView never rendered" nit is the intended lane split (App.tsx out of lane;
    orchestrator swaps the `case 'archived'` placeholder — both share `data-testid="archived-view"`).
- **Extended functional test (temp vault, 17 assertions, all pass):** happy round-trip;
  partial-failure completion (orphaned memory relocated on retry); fid-reclaim → ConflictError +
  bundle preserved; unknown-fid throws (non-conflict).

## Final lane verification (per wave-isolation: NO build, NO commit)
- `npm run typecheck` (server) — clean.
- `cd web && npx tsc -p tsconfig.json --noEmit` — clean (exit 0).
- `node -e "require('./lib/vault/archive.js') …"` — ok.
- archive/unarchive functional suite — 17/17 pass.
- e2e — SKIPPED per this session's directive.
</content>
