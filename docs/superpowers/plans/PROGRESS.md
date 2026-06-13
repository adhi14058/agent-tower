# Build progress — Agent Control Tower flat-vault redesign

> Durable thread-of-record for the autonomous build. If resumed, read this top-to-bottom,
> then `git log --oneline -15`, then the relevant plan file, and continue from **Next**.

**Spec (source of truth):** `docs/superpowers/specs/2026-06-12-flat-vault-multiproject-memory-gallery-design.md` (Draft v4)
**Branch:** `feat/agent-control-tower`
**Build order (spec §19):** P1 → P2 → P3 → P4 (each shippable + e2e-green before the next)

## Current status

- **Phase:** 4 — artifacts gallery + thumbnails (plan 2026-06-13-4) **DONE**. **Build order 1→2→3→4 COMPLETE.** Full suite **170 passed / 0 skipped / 0 failed** — the standing skip-audit `grep -rn "test.skip(true" test/e2e` is now EMPTY (artifacts.spec was the last skip). HEAD `882650d` (+ a thumb-route symlink-guard follow-up). See the Phase 4 section below.
- **(historical) Phase:** 3 — feature-first frontend (plan 2026-06-13-3) **DONE** (shell rewritten + all Plan-3 browser specs un-skipped/rewritten green).
- **Commits so far:** e8d9e0a (4 plans) · 0752ffc (wip core) · fdbcc97 (Phase 1 green) · fdb43e5 (Phase 2 green) · 48e6a53 (Slate theme) · 41a9454 (PROGRESS) · **e0ef613 (P3 shell render checkpoint)** · 56e838a (terminal invariants) · b865f73 (P3 batch-2 survivors) · fa25c8f (P3 batch-3 nav-fix) · 2aceebd (P3 batch-4a memory/empty/notes) · 081b9be (P3 batch-4b shell/projects/diff) · 31d343a (P3 batch-5 board/⌘K). Every commit is `typecheck+build+test`-green.
- **~~RESUME HERE (Phase 4)~~ DONE** — see the Phase 4 section below. (Superseded note: this pointer said "align the multi-type serving route to the 5-segment route"; plan §2.3 instead **drops** project/feature from the file URL → the route is now **flat 3-segment** `/api/artifacts/file/<session>/<slug>/<entry...>`. The plan won; the pointer was written with less info. This also removed the Plan-3 `artifactFileSrc` null-segment edge.)
- **Phase 2 result:** running-log memory shipped — `pending.js` (delta buffer + memCursor), `POST /api/memory` delta-enqueue (skip-writer, idempotent) + consolidate threshold trigger + `GET /api/memory/:scope/log`; `POST /api/sessions/:id/prompt` + extended `user-prompt-submit.sh`; 3-layer SessionStart + §17 backstop + standing instruction; MCP enum drops `session`; `fleet-consolidate` flat-path rewrite + `archive.js` flat; `share-memory` toggle. Gate green (73 passed, 99 recorded-skip, 0 failed). Review (vs Plan 2): 1 high (consolidate merge mis-routed to `unfiled` — fixed via reserved-session `key` override in `POST /api/memory` + skill passes key + test 10b) + 4 medium (addressed: share-memory recorded, test-7 missing-layer real, cursor-skip documented as defensive, merge-half tested). Recovered preferences-siblings + hooks to flat; superseded memory-bus/sessionstart-context/mcp-facade.
- **Phase 3 DONE (plan 2026-06-13-3):** Slate theme + the full feature-first shell. New/rewritten web: `types.ts` (Feature, pendingMemory/Count, MemoryNote reshape, MemoryScope drops session, AppView feature/project-pseg, GlobalViewKey +gallery, TabKey artifacts|notes|memory), `lib/api.ts`, `Rail` (feature avatars + 7 globals), `SessionTree` (project-grouped + dormant rows), `SessionMenuBar` (resolved-name breadcrumb, move=fid, git-diff drawer, reveal), `TabbedPanel` (3 tabs), `components/ArtifactViewer.tsx` (shared, type-aware), `tabs/ArtifactsTab` (pill row), `tabs/MemoryTab` (3-layer + running log + pending), `pages/FeatureBoard.tsx` (new), `pages/ProjectsPage.tsx` (master-detail + reassign/adopt), `CommandPalette` (features+projects+sessions), `App.tsx` (feature-first wiring), `NotesTab` (flat path fix), `Empty` (testid). **Render checkpoint first** (advisor-sequenced): smoke-rendered on an empty vault, committed `e0ef613` before any spec touch. Then un-skipped/rewrote **all 21 Plan-3 browser specs in 5 green batches**, advisor-sequenced terminal-invariants FIRST (`terminal-browser`/`terminal-clipboard` — proves attach-once/visibility-hidden/resume/Shift+Enter/no-dispose hold on the new shell). New specs: `feature-board.spec`, `command-palette.spec`. **Seam decisions (backend = ground truth where plan prose was stale):** artifact serve URL is the real 5-segment route (not the plan's aspirational flat path); MemoryNote uses the backend recall shape `{id,…,sessionId,superseded}`. **Skip-audit clean:** zero `feature-first frontend rewrite — Plan 3` skips remain; every remaining skip names Plan 4 / a superseding spec / tracked debt.
- **Phase 1 result:** flat vault + migrator + rehydration shipped; gate green (52 passed, 106 recorded-skip, 0 failed); reviewed (0 high) + advisor + real-vault migrator dry-run verified safe. Commits: e8d9e0a (plans) → 0752ffc (wip core) → fdbcc97 (phase 1 green).
- **Phase 2 next steps (plan 2026-06-13-2):** `lib/vault/pending.js` (appendDelta/readAndClear/cursor); delta-enqueue in `memory-router` POST /api/memory (skip writer, memCursor idempotency, broadcast pending:true); `POST /api/sessions/:id/prompt` + extend `hooks/user-prompt-submit.sh`; `GET /api/memory/:scope/log`; §17 backstop fold pending into SessionStart on startup/clear/resume (thread `source`); MCP `remember` enum → ['feature','project']; `fleet-consolidate` skill flat-path rewrite + threshold trigger. NOTE already done in Phase 1: 3-layer context.js, note `session` provenance, pendingMemory/pendingCount in summarize().
- **Phase 1 partial-Phase-2 carryover:** `lib/ops/handlers/{move,merge}.js` need flat `{scope,key}` rewrite (Plan 2 rehome-memory owns).
- **Done:** Oriented; mapped code; advisor pre-flight; drafted 4 plans + PROGRESS; review round 1 (5 agents) → revised; review round 2 (2 agents) → all 11 R1 + 7 cross-plan classes resolved, 3 new mediums + 2 lows fixed; advisor final cross-phase pass → folded in the **phase green-gate / suite-transition strategy** (the gap all 5 reviewers missed).
- **Next (Phase 1):** vault core + server core REWRITTEN + typecheck/build green + in-process smokes pass (vault logic, migrator round-trip incl. pseg consistency). REMAINING: triage/rewrite the e2e suite (write new flat-vault/migrator/rehydration specs; skip old project-first browser specs w/ reason; rewrite old-nested backend specs), get `npm run typecheck && npm run build && npm test` ALL GREEN, then review loop + advisor + mark Phase 1 done.
- **Phase 1 code map (done):** `lib/vault/{paths,layout,meta,policy,notes,digest,webindex,context,recall,memory-router,migrate}.js` rewritten flat; `manifest.js` deleted. `server/{registry,persisted,index}.ts`, `server/routes/{sessions,features}.ts`, `lib/projects.js#listFeatures` rewritten. Mechanical consumer conversion (artifacts/*, ops handlers, conflicts, ops/graph routes, ops/register) done by subagent. Known: `newestVaultMtime`→0 (web.json has no .files map; rebuild-graph idle more eager — Plan 5 concern); old-nested test specs will fail until triaged.
- **Per-phase GATE (hardened):** `npm run typecheck && npm run build && npm test` ALL GREEN. `typecheck` (`tsc --noEmit` over `server/**/*.ts`) is mandatory — `tsx`/Vite don't typecheck the server, so a wrong `{scope,key}` arg compiles clean; typecheck catches the call-site-conversion class.
- **Test status:** baseline 41 specs green (not re-run yet this session). Suite-transition rule below.
- **Last commit:** c79f449 (spec v4) — no new commits yet this session.

## Post-Plan-3 follow-up — Units A · B · C (closing defers + tracked debt)

Three discrete units, each its own green commit, closing the Phase-3 conscious-defers + the
tracked move/merge flat-ops debt. **No Phase 4, no live migration.**

- **UNIT A — FeatureBoard last-message snippet + last-active (spec §7.1). DONE.**
  `summarize()` (server/registry.ts) now emits `lastActive: s.lastActivity ?? null` + `snippet`
  (last non-empty buffer line; ASCII-clean ANSI/CSI/OSC + control strip via `fromCharCode`-built
  regexes; tail-sliced to 8 KB so it never strips the whole 1.5 MB ring buffer; 120-char cap).
  Dormant rows (server/persisted.ts) surface `lastActive: meta.lastActive ?? null` (usually null —
  meta isn't rewritten per keystroke) + `snippet: ''`. `SessionSummary` gained
  `lastActive?`/`snippet?` in BOTH web/src/types.ts and server/types.ts (contract parity; also
  back-filled the pre-existing pendingMemory/pendingCount drift in server/types.ts). FeatureBoard
  `Card` shows the snippet (truncated, `board-card-snippet-<id>`) + a relative last-active stamp
  (`relTime`, `board-card-lastactive-<id>`, null-guarded). Test: feature-board.spec.js extended —
  pre-seeds the buffer over the ws (cat echo), asserts the card shows snippet + last-active.
  Review subagent: 0 high/0 med (1 low efficiency fixed = tail-slice). Gate green (139 passed,
  41 skipped, 0 failed).
- **UNIT B — HomePage to spec §9.1 (counters strip + equal-tile 3-col grid + feature-row jump). DONE.**
  Reworked web/src/pages/HomePage.tsx from the prior triage-list dashboard to the §9.1 layout: a
  4-counter strip (needs-you · working · idle · ops) + an equal-tile 3-col grid of 6 tiles
  (needs-you · working · idle · cost/project · today · conflicts), rolling up across ALL sessions+ops.
  **Decisions (advisor-confirmed):** needs-you COUNTER stays sessions-only (preserves prior behavior);
  failed/needs-you OPS surface in the needs-you TILE (the §10 "sessions+ops" triage rollup), not the
  counter — ops is its own counter dimension. **Feature jump = a per-row chip** keyed by session id
  (`home-jump-feature-<sid>`, a sibling button, never nested) → `onJumpFeature = selectFeature(fid)`
  threaded from App.tsx; session rows jump via `home-jump-session-<sid>`, op rows via
  `home-jump-op-<id>`. cost-per-project bars left non-clickable (scope guard). idle bucket is a
  catch-all (idle + dormant/`stopped`) so dormant sessions stay reachable from Home (parity with the
  old triage rank-2). Preserved load-bearing testids: home-page, home-count-needs-you/-conflicts
  (sole-text), home-conflicts-callout, home-resolve-conflicts (navigate-only, no auto-fire — inv 9).
  Test: home-inbox.spec extended (tile-grid assertions in test 1 + a new feature-chip jump test).
  Review subagent: 0 high/0 med (1 low = dormant-parity, fixed via the idle catch-all). Gate green
  (140 passed, 41 skipped, 0 failed).
- **UNIT C — flat-ops rewrite of move/merge handlers + un-skip ops-conflicts/ops-mechanical. DONE.**
  Confirmed empirically: the move/merge OPS are registered but **enqueued by no flow** (the move
  ROUTE `POST /api/sessions/:id/move` does an inline field-rewrite; the OPS are orphaned) — so the
  specs enqueue them directly. Rewrote both handlers flat (scope-as-data, paths via layout.js, index
  via web.json — no manifest, no nested subtrees):
  - **move** = reassign `sessions/<id>/meta.json` `feature` FIELD + `rebuildWebIndex()` (both feature
    rollups; reindexSession alone leaves the source stale). No folder relocation (id-keyed homes), no
    `rehome-memory` follow-up (session memory was removed). **Disk/registry divergence:** the OP
    mutates disk + web.json only, NOT the live registry object (the move ROUTE is the live path) —
    documented in the handler; tests assert **disk truth** (meta.json + web.json), never GET /api/sessions.
  - **merge** = reassign all source-feature sessions → target; merge `memory/feature/<src>/` into
    `<target>/` (collision-RENAMED, never clobbered); ARCHIVE the source feature dir to
    `features/_archive/<src>` with a **unique name** (never overwrites prior archived data) — moved,
    not hard-deleted (inv 9); `rebuildWebIndex()`; enqueue `summarize` for `feature/<target>`.
  - register.ts: `move` now `makeMoveHandler()` (no deps); dropped the unused VAULT_ROOT import.
  - Specs UN-SKIPPED + rewritten flat: `ops-mechanical.spec.js` (7 tests: flat archive/move/merge/
    rebuild-indexes[web.json not manifest]/lock-serialization/semantic-completion[{scope,key} digest]/
    picker-guard) and `ops-conflicts.spec.js` (5 tests: feature-scope conflicts — `session` scope
    removed; keep-winner annotates the loser at the flat path + enqueues summarize, semantic digest
    untouched; write-your-own; invalid→400; reconcile→202+settle; unknown→404). Also fixed the now-stale
    merge-failure comment/args in `ops-ui.spec.js` (handler error path changed).
  Review subagent: 0 high/0 med (3 LOW addressed: unique archive name = no inv-9 destruction on fid
  reclaim; sanitizeSeg archive dest; merge enqueue locks both scopes). Gate green (152 passed,
  28 skipped, 0 failed).

**ALL THREE UNITS DONE.** Suite: 152 passed / 28 skipped / 0 failed (was 138/41 at the start of this
session — +14 active tests: Unit A +1, Unit B +1, Unit C +12 un-skipped). Commits a78ce05 · 7bc0143 · 4c6cb1f.

## Cleanup pass — remove migrator + dead code, fresh-start decision (2026-06-13)

User decision: **fresh start, NO data-vault migration, OK to lose existing data; remove dead code /
no residuals; update CLAUDE.md + the plan accordingly.**
- **Migrator removed:** deleted `lib/vault/migrate.js` + `test/e2e/migrator.spec.js`; dropped
  `migrateIfNeeded()` from `server/index.ts` (boot is now just `rebuildWebIndex()` → empty vault →
  empty `web.json`). An existing nested vault is IGNORED, never converted (delete `~/.fleet/vault`
  by hand for a physically clean start). Removed the `vault.v1` snapshot skip in `webindex.js`.
- **Dead specs deleted (4, old nested model, coverage exists in flat specs):** `memory-bus`,
  `sessionstart-context`, `manifest-rebuild`, `persisted-sessions`.
- **`projects.spec` TRIMMED (not deleted — review caught an over-deletion):** kept its LIVE
  `add-dir → trackProject → GET /api/projects` test (unique coverage of a still-wired feature; no
  active spec replicated it), removed only its skipped/superseded `/api/features` test.
- **`mcp-facade.spec` REWRITTEN flat + un-skipped** (NOT deleted — it covers the live fleet-MCP
  facade `remember`/`recall` arg→REST surface; the only spec that does). Feature/project scopes; the
  `remember` enum is asserted to be `['feature','project']` (session removed).
- **Regression found + fixed:** `graph.spec.js` live-fallback seeded the OLD nested layout and
  relied on the migrator to flatten it at boot — re-seeded it FLAT (`memory/feature/Auth/`). Caught
  by the full-suite run (the only failure the migrator removal caused).
- **Residual scrub:** `manifest`/`rebuildManifest`/`vault.v1` references purged from live code +
  active-spec comments (`webindex.js`, `atomic.js`, `paths.js`, `graph.js` [param `manifest`→`webIndex`],
  `broadcast.ts`, `graph.spec`, `preferences-siblings.spec`, `rebuild-graph-op.spec`). Also dropped
  the now-pointless `'manifest.json'` line from the graphify-ignore set (`policy.js` +
  `graphifyignore.spec` + the committed `vault/.graphifyignore`, kept byte-matched). **Kept:** the
  superseded 2026-06-12 design docs/plans (historical record, clearly dated; CLAUDE.md points to v4),
  `schemaVersion:2` (legit web.json format/cache-invalidation field), `artifacts.spec` (Plan-4 scaffold).
- **CLAUDE.md fully rewritten** to current reality (flat scope-as-data + `web.json`, no migrator/
  fresh-start, Slate theme, feature-first frontend, running-log memory, `server/*.ts`, flat move/merge
  + conflicts behavior, Plan-4 not built). Plan `2026-06-13-1` banner-annotated (migrator superseded).
- **Phase 4 (gallery) scaffolding KEPT** — "fresh start" was about migration, not cancelling Phase 4.
  If Phase 4 should be dropped too, that's a separate purge (artifacts.spec, gallery-stub, plan -4).
- Gate green: server+web tsc, build, full e2e — **152 passed / 8 skipped (all `artifacts.spec`, Plan 4)
  / 0 failed.** Skip-audit clean (one file, Plan-4-owned).

## Phase 4 — artifacts gallery + thumbnails (plan 2026-06-13-4) **DONE**

**Build order 1→2→3→4 is COMPLETE.** Full suite **170 passed / 0 skipped / 0 failed** (was 152/8;
the 8 skips were all `artifacts.spec`, now un-skipped/rewritten). Skip-audit EMPTY. Commits
`882650d` (Plan 4) + a thumb-route symlink-guard follow-up. Both typechecks + build + full e2e green.

**Backend**
- `lib/artifacts/types.js` (NEW) — `SUPPORTED` map + `typeOf(entry)`: the single type-detection
  source, shared by webindex/index/serve/thumbnail.
- `lib/vault/webindex.js` — artifact detection widened from `index.html`-only to a **dir-scan +
  entry-pick** (`pickEntry`: persisted-entry → registration-hint → `index.html` → first supported,
  **always excluding `thumb.png`**, null for unsupported/empty). Records `type` + `thumb`
  (thumb.png-on-disk → `'thumb.png'`). `reindexSession(id, hint)` threads the just-registered
  `{slug,entry}`. `ARTIFACT_DIR_RE` exported; `ARTIFACT_RE` kept as a comment-only alias. Rebuild
  reads the prior web.json from disk → cold rebuild is **idempotent for mixed-type slugs**.
- `lib/artifacts/index.js` — `validate()` rejects an unsupported `entry` (400) + records `type`;
  passes the entry hint to `reindexSession`; record carries `type`+`thumb`.
- `lib/artifacts/serve.js` — **gallery feed** `GET /api/artifacts` (no session; enriched with
  project/feature/tags from session meta, newest-first + key tiebreak), the per-session list (now
  with entry/type/thumb), **flat 3-segment** `GET /api/artifacts/file/<session>/<slug>/<entry...>`,
  and `GET /api/artifacts/thumb/<session>/<slug>` (404 → degrade). Both binary routes have segment +
  `path.resolve` containment + **`realpathSync` symlink-escape** guards (thumb-route realpath added
  in the follow-up after review flagged the asymmetry).
- `lib/artifacts/thumbnail.js` (NEW) — `renderThumbnail(session,slug)`: gated on
  `FLEET_DISABLE_THUMBNAILS` + `optionalRequire('playwright')`; type-aware render (html → goto the
  file; md/json/code → minimal light page; svg/image → inline), `page.screenshot` clip → atomic
  `thumb.png`, patch `web.json.artifacts[key].thumb`. ANY failure → `{ok:false}`, thumb stays null,
  never throws (spec §17). Wired **fire-and-forget** into the POST route (never blocks the 200).
- `lib/artifacts/rollup.js` — rewritten **flat per-layer**: `features/<fid>/feature.index.html`,
  `assets/rollups/project-<pseg>.index.html`, `vault/index.html` (root = the ONLY root file).
  Counts / recency (newest-first + key tiebreak) / grouping (project→feature→session). All
  agent-derived text **HTML-escaped** (`esc`, §16); 2px `--border-2` framed `<iframe name="art">`;
  relative `file://`-openable hrefs computed per rollup-file dir.
- `lib/vault/policy.js` + committed `vault/.graphifyignore` + `graphifyignore.spec` FLAT_LINES — add
  `assets/rollups/**` (the `sessions/*/artifacts/**` artifact line was already widened in the
  cleanup pass). Byte-match preserved.
- `server/routes/artifacts.ts` — broadcast carries `artifactType` (the artifact's render-type; named
  to avoid colliding with the message discriminator `type`); fire-and-forget thumbnail render.
- `server/types.ts` + `web/src/types.ts` — `ArtifactMessage.artifactType`; `Artifact` gains optional
  `key/type/thumb/created/tags` (+ `ArtifactType` union).
- `package.json` — `playwright` moved to a **runtime dependency** (gated/optional).

**Frontend**
- `web/src/pages/GalleryPage.tsx` (NEW) — facet sidebar (**type·feature·project·session·tag** with
  counts), title **search**, **recency sort** + toggle, thumbnail grid; missing thumb → **type-badge
  card** (degrade). Names resolved from features/projects/sessions. All text = React text nodes (§16).
- `web/src/components/ArtifactDrawer.tsx` + `web/src/lib/artifactDrawer.ts` (NEW) — **ONE** shared
  overlay drawer (dim scrim, right panel, `⤢` expand, `open in session ↗`) reusing
  `<ArtifactViewer>`, opened via a module bus (mirrors `vaultNav`). Mounted once in `App.tsx`
  (z-40, above the z-20 overlay); Esc closes (capture, doesn't bubble to ⌘K).
- `ArtifactViewer.artifactFileSrc` → flat 3-segment; added `artifactThumbSrc`.
- `App.tsx` — mounts the single drawer + the real `<GalleryPage>` (gallery-stub deleted); `onJump` =
  `activate(session)` then close.
- `FeatureBoard`/`ProjectsPage` Artifacts tabs — inline viewer → **open the shared drawer** on pill
  click (dropped `selected`/`current`/inline `<ArtifactViewer>`). **Session tab stays INLINE** (pill
  row + inline type-aware viewer) per spec §10.1.

**Decisions (with reasons)**
- **Serving route = flat 3-segment** (plan §2.3 supersedes the PROGRESS pointer to the 5-segment
  route). Removes the Plan-3 `artifactFileSrc` null-segment edge for adopted/meta-less sessions.
- **Session Artifacts tab stays inline** (spec §10.1: session view = pill row + inline type-aware
  viewer). The resume-prose item D said "swap the *per-session* tab to the drawer too", but the spec
  — which the prompt declares final — keeps the session view inline; only the feature/project tabs +
  gallery use the drawer. The one place prompt-prose diverges from spec/plan; recorded here so a
  human reviewer can veto. (Reconciliation honors item D's actual constraint: ONE shared
  `<ArtifactViewer>`, no second renderer.)
- **Broadcast type field = `artifactType`** (top-level `type` is the message discriminator).
- **Gallery facets = the 5-superset** (feature·project·session·tag + type) per plan §8 (spec §10.1
  lists type/feature/project; §8/§10 list feature/project/session/tag — internally inconsistent; we
  provide the union rather than drop session/tag).
- **Thumbnails never headless-rendered in the suite** — `test/helpers/server.js` sets
  `FLEET_DISABLE_THUMBNAILS=1` as a **harness default** (advisor must-fix: per-test was fragile across
  ~15 POST-ing tests). Degrade + seeded-fixture serving asserted deterministically; the
  Playwright-absent branch is covered by inspection per plan §7.5/§8.

**Review (subagent vs spec §8/§10.1/§11/§16 + plan):** 0 HIGH. 1 MEDIUM = thumb route missing the
file route's `realpathSync` symlink guard → **fixed** (follow-up). 1 LOW (html thumbnail render
executes artifact JS in an ephemeral headless context — bounded by the existing skip-perms/127.0.0.1
posture, no new capability) + the SVG-raw-into-render assessment (acceptable: the render page is never
served, only the screenshot PNG is persisted) — both accepted, no change. Coverage/§16/invariants/
interface-consistency/e2e-completeness all graded clean.

**Tests** — `artifacts.spec.js` rewritten flat+multi-type (un-skipped; §7.1-5/8/8b/9 + validation +
hook). `gallery.spec.js` NEW (grid/facets/search/recency+toggle/drawer/md-in-drawer/open-in-session/
drawer-reuse §7.7/§16 escape). `artifacts-ui.spec.js` +1 (non-html inline render — closes the Phase-3
non-html defer at the session-tab level). `feature-board`/`projects-nav` swapped inline→drawer
(scoped to `artifact-drawer-panel` since the always-mounted per-session panel also renders an
iframe). `graphifyignore.spec` FLAT_LINES +`assets/rollups/**`.

## Phase 3 review — resolved + consciously deferred

Per-phase review (subagent vs plan §3–§11) + advisor pass. **Resolved:** pending chip → Memory tab link (panelNav bus); `.md` rendered as real markdown in ArtifactViewer; pinned-digest test made non-vacuous (unpinned-rebuild contrast); `[[link]]`→Vault round-trip tested. **Deferred (with reasons):**
- **FeatureBoard card "last-message snippet" + "last-active" (§7.1)** — needs new `SessionSummary` fields the backend `summarize()` doesn't surface (and §2's type omits). Board shows name·status·cost·pending·dormant. Enrich when summarize() exposes lastActive/snippet.
- **HomePage §9.1 exact tile-grid + feature-row jump** — shipped Home is the richer Plan-5 dashboard (counters+triage+cost+today), a functional superset rolling up sessions+ops across all features/projects; rewriting a working, e2e-green Home to the precise §9.1 tile composition is low ROI. Feature-row jump not added.
- **Non-html artifact e2e proof (md/json/svg/image)** — ✅ **CLOSED in Phase 4.** The index now
  dir-scans + entry-picks any supported type, so a non-html artifact lists + renders end-to-end:
  `artifacts.spec` (registration/indexing/serving per type), `artifacts-ui.spec` (md rendered inline
  in the per-session tab), `gallery.spec` (md rendered in the shared drawer).
- **§12 named spec files folded** — `rail-feature-first`/`tree-projects`/`projects-page`/`right-panel-tabs`/`dormant-restore-ui` scenarios folded into `shell-layout`/`projects-nav`/`persisted-sessions-ui`/`rehydration` (plan §12 sanctions folding old-spec scenarios into rewrites). Per-row project badge (§4.2) omitted — project shown at the `# <repo>` group header.
- **`artifactFileSrc` null-segment edge (LOW)** — a meta-less/adopted session with null project/feature would emit empty URL segments → 404. Normal Fleet sessions populate both; acceptable edge.

## Tracked debt (outside the 4-plan scope)

- **conflicts + mechanical move/merge ops flat rewrite. ✅ CLOSED (Unit C, this session).**
  `lib/ops/handlers/{move,merge}.js` rewritten to the flat scope-as-data model; `ops-conflicts.spec`
  + `ops-mechanical.spec` rewritten flat and **un-skipped** (12 tests now active, green). See the
  Unit C entry above. No tracked-debt skips remain — the standing skip-audit is clean (every remaining
  skip names a superseding flat spec or Plan 4).

## Phase green-gate & suite transition (Plan-1 §0.9 — critical)

- Model-agnostic specs (ws/terminal/hooks) stay green throughout.
- Backend specs asserting the OLD vault shape are **rewritten** by the plan that changes them (P1/P2).
- Frontend browser specs asserting the OLD project-first UI are **`test.skip`-ped during P1–P2** with reason `'feature-first rewrite — restored in Plan 3'` (a recorded skip = green). **Plan 3 must un-skip/rewrite every one** (its green gate forbids leftover skips). The exact skipped-file list goes in the P1 commit body + here.
- ~~Migrator: dry-run against a COPY of the real `~/.fleet/vault` before the first real boot.~~
  **OBSOLETE — the migrator was removed (fresh-start decision, see the Cleanup pass below).** No data
  migration happens; boot just `rebuildWebIndex()`s the flat vault.

## Plan files (spec §19)

1. `2026-06-13-1-flat-vault-migrator-rehydration.md` — flat layout, scope-as-data meta (session+feature), `web.json` + `rebuildWebIndex()`, project registry, one-time migrator (§9), boot rehydration of the registry from `web.json` (§20). **Owns the shared contracts.**
2. `2026-06-13-2-running-log-memory-injection.md` — per-turn capture instruction, `POST /api/memory` delta-enqueue, `pending` + new `UserPromptSubmit` injection + per-session cursor, 3-layer SessionStart, `fleet-consolidate` retention. Depends on 1.
3. `2026-06-13-3-feature-first-frontend-slate.md` — feature-first rail + global views, project-grouped tree, feature board, Projects page, menu bar, right panel (Artifacts pills + type-aware viewer; Memory 3-layer + running-log + pending indicator), ⌘K, dormant restored sessions + reassign/adopt flows (§20), Slate theme. Depends on 1; surfaces 2.
4. `2026-06-13-4-artifacts-gallery-thumbnails.md` — multi-type artifact registration/indexing (§8), Playwright type-aware `thumb.png` (+ degrade backstop), flat per-layer roll-ups, global Artifact Gallery view. Depends on 1 + 3.

## Key decisions (with reasons)

- **Plan format = e2e-only, not TDD.** CLAUDE.md + the build prompt override the writing-plans skill's TDD default. Each plan = impl tasks (with code at decision points) + **Produced Interfaces** + **E2E Test List** (Playwright/ws against `test/helpers/server.js`+`ws.js`, `cat` CMD, recorded fixtures).
- **Server is already `server/*.ts` modularized** (not a single `server.js` as CLAUDE.md's prose implies). Plans target `server/registry.ts`, `server/persisted.ts`, `server/routes/*`, `server/ops/register.ts`, etc.
- **Contracts defined once in Plan 1, referenced by 2–4** (web.json schema, fid/pseg derivation, both meta shapes, flat paths, scope keys) — interface-consistency defense.
- **Resolved spec seams** (recorded in plans, not escalated): keep `name_source` in session meta (§5 omits it but §6 mandates the lifecycle); MCP `remember` write-enum drops `session` → `['feature','project']` while the display/recall set stays `preferences→project→feature`; remove the 200-byte transcript drop at `server/persisted.ts:16` → dormant row; deterministic fid/pseg so migrator + live spawn agree; §17 backstops are requirements (UserPromptSubmit→SessionStart fold; thumbnail degrade).

## Log (newest first)

- 2026-06-13 — Phase 3 DONE. Shell rewritten feature-first (14 web files), render-checkpoint committed before specs (advisor-sequenced; non-booting App was the top risk). Advisor invariant pass after render flagged that "75 passed" did NOT prove the terminal invariants (the proof specs were skipped) + that `Terminals` now gets live∪dormant (already filtered `running!==false`) → reordered batches: terminal-invariants FIRST (green), then dormant/persisted, then UI. Un-skipped/rewrote all 21 Plan-3 specs across 5 green batches + 2 new specs (feature-board, command-palette). Phase gate: server+web typecheck + build + full e2e green. Skip-audit clean.
- 2026-06-13 — Phase 1 advisor pass → caught a skip-owner audit gap (no Plan 5 exists): recovered `graph.spec` + `rebuild-graph-op.spec` as free coverage (un-skipped, pass), rewrote `graphifyignore.spec` to the flat lines + regenerated committed `vault/.graphifyignore` (my Phase-1 change), rewrote `edge-cases.spec` (/clear /resume) to flat. Every remaining skip reason now names an existing plan (2/3/4) or "superseded". **Standing check carried forward: at each phase gate, grep skip reasons — every one must name a plan that exists AND rewrites that file.** Migrator real-`~/.fleet/vault` dry-run still outstanding (gate on "Phase 1 truly done" before the user's first real boot).
- 2026-06-13 — Phase 1 IMPLEMENTED + GREEN. Vault core + server core + migrator rewritten flat; 3 new specs (flat-vault 8, migrator 3, rehydration 4) + server-foundation rewritten flat; old project-first/Plan-2/4/5 specs skip-tagged w/ reason (Plan-3/2/4 ownership). Gate: `tsc` + build + `npm test` GREEN (40 passed, 118 recorded-skip, 0 failed). Review subagent (vs Plan 1): 0 high, 3 medium, 5 low — addressed: ops handlers move/merge deferral recorded (Plan 2 rewrites), crash-convergence test 7c added, migrator dead _archive branch → defensive try/catch + test-8-unreachable recorded, listFeatures pseg-resolution via web.json, reserved persisted to meta. Committing.
- 2026-06-13 — Phase 0: review round 2 (2 agents) confirmed all R1 + cross-plan resolved; fixed 3 new mediums (reindexScope call-site enumeration + struck false build-proof; note `session` provenance field; `/log` endpoint test) + 2 lows. Advisor final pass added the phase green-gate/suite-transition strategy (typecheck gate, skip-with-reason in P1–P2 + un-skip in P3, migrator real-vault dry-run). Plans converged; committing.
- 2026-06-13 — Phase 0: drafted all 4 plans + PROGRESS. Review round 1 (5 subagents: 4 per-plan + 1 cross-plan) → P1: 2H/9M, P2: 1H/3M, P3: 1H/4M, P4: 2H/2M, cross: 0H/4M. Revised to address all H/M.
- 2026-06-13 — Phase 0 started. Mapped code; advisor pre-flight done.
