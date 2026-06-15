# P13 — §4c Feature board panel + feature-scoped aggregation — Progress

## Status: implementing

## Lane
- Modify ONLY: `web/src/pages/FeatureBoard.tsx`, `web/src/panels/TabbedPanel.tsx`
- Wave 7 (parallel): siblings P12 (App.tsx, Terminal*.tsx, CommandPalette.tsx) + P14
  (ProjectsPage.tsx, Rail.tsx, TopBar.tsx, ArchivedView.tsx, GalleryPage.tsx, routes) edit OTHER files.
- e2e SKIPPED this session (per directive).

## Orientation (read, not edited)
- `panelScope` shape (P11 REVIEW-ME, confirmed in `web/src/types.ts` + `App.tsx:538`):
  `type PanelScope = {kind:'feature';fid:string} | {kind:'session';id:string}`. App derives it from
  the `selection` model and stamps `data-panel-scope` on `panel-region`. The cross-plan handshake P11
  recorded: P13 adds `scope?: PanelScope` to `TabbedPanelProps`; App passes `scope={panelScope}` (the
  App half is ONE line, out of my lane — see REVIEW-ME).
- Gallery feed (`GET /api/artifacts`, no session) returns each artifact decorated with `features[]`
  (lib/artifacts/serve.js:95 `decorate`) + the owning session's `feature`/`project`. So the
  feature-scoped filter `features.includes(fid)` is a pure client-side filter over the existing feed.
- `<ArtifactCard>` (P5, web/src/components/ArtifactCard.tsx) is the shared thumbnail tile; props
  `{artifact, onOpen?, selected?, scopeLine?}`; degrades to a type-badge card when no thumb.
- `openArtifactDrawer(a)` (lib/artifactDrawer.ts) opens the single shared `<ArtifactViewer>` drawer.
- Feature notes: `getMemoryLog('feature', fid)` → `/api/memory/feature/log?key=<fid>`; newest-first;
  each `MemoryNote` carries `sessionId` (contributing session) + `superseded`.

## Work log

### Task 1 — FeatureBoard feature-scoped artifact tile (done)
- Replaced `BoardArtifacts` (which fetched per-session `/api/artifacts?session=<id>` for every
  session and unioned the results, rendering pills) with an EXPORTED `FeatureArtifacts({fid})` that
  fetches the gallery feed `GET /api/artifacts` ONCE and filters `(a.features ?? []).includes(fid)`.
- Rendered as the shared `<ArtifactCard>` thumbnail grid (degrades to a type-badge card via the
  card's own `thumbFailed`/`!a.thumb` logic). Cards `onOpen={openArtifactDrawer}` → the one shared
  `<ArtifactViewer>` drawer. Full loading/error/empty states.

### Task 2 — All-notes-for-feature tile (done)
- Renamed `BoardMemory` → EXPORTED `FeatureMemory({fid})`. Already backed by
  `getMemoryLog('feature', fid)` → `/api/memory/feature/log?key=<fid>`, newest-first, with
  loading/error/empty states. Strengthened the author tag: now `sessionId || createdBy` (an
  op-authored note has no sessionId) so every note shows its origin; header reworded to
  "# all notes across sessions · newest first". Superseded notes dimmed/struck.

### Task 3 — Panel follows the board (done)
- `TabbedPanel` gains optional `scope?: PanelScope` (exactly the P11 handshake contract). When
  `scope.kind === 'feature'`, the tabpanel body renders the SAME exported feature tiles the board
  uses (`FeatureArtifacts`/`FeatureMemory`) — one source of truth, panel & board can't drift. When
  scope is `session` or absent, today's session-scoped `<Active session={...}>` behavior is intact.
- Tab registry + testids unchanged (artifacts/notes/memory tabs, `tab-*`, `panel-*`,
  `tabbed-panel` all preserved); added `data-scope` on the panel root for observability.
- Notes↔Memory in feature scope: §4c maps the feature's "notes/memory" to the single
  `/api/memory/feature/log` feed (there is NO per-feature notes scratchpad — only sessions have
  `notes.md`). So the feature-scope Notes tab surfaces the feature running log, same as Memory
  (spec-faithful — §4c conflates them). See REVIEW-ME.

### Verify
- `(cd web && npx tsc -p tsconfig.json --noEmit)` → my two files (FeatureBoard.tsx, TabbedPanel.tsx)
  have ZERO errors. The only whole-app errors are sibling P12's half-written App.tsx
  (`liveCols`/`toggleTermLock` unused, TS6133) — out of my lane, ignored per the wave isolation
  policy (orchestrator runs the authoritative whole-project gate at the wave boundary).

### Reviews
- **Spec review (fresh agent): SPEC_ISSUES → both items were judgment calls the reviewer ACCEPTED
  as defensible/spec-faithful** (the optional-`scope` design + the Notes↔Memory feature-scope
  mapping). No required code changes. One nit (header comment over-claimed App already passes
  `scope`) → fixed (TabbedPanel header now states the handshake is the panel-side half, App must
  pass `scope={panelScope}`). Net: effectively SPEC_OK.
- **Code review (fresh agent): CODE_OK, zero [must-fix], 3 nits.** Actioned 2 in-lane:
  1. TabbedPanel readability — dropped the redundant doubled `isFeatureScope && scope.kind===...`
     in the JSX; narrow `scope` directly (kept `isFeatureScope` only for the `data-scope` attr) +
     a comment so it's not "simplified" into a type error.
  2. **Live WS refresh (freshness gap the reviewer flagged):** `FeatureArtifacts` now refetches on
     an `artifact` WS frame whose `feature === fid`; `FeatureMemory` refetches on any `feature`-scope
     `memory` frame — live parity with the per-session `ArtifactsTab`/`MemoryTab` (same
     `onMessage`-returns-unsubscribe pattern). Now a new artifact/note registered while the
     board/panel is open appears without re-selecting the feature.
  - Nit 3 (no `lib/api.ts` helper for the gallery feed) — the reviewer recommended NO in-lane fix
    (it'd touch out-of-lane `lib/api.ts`); left as-is. The inline `fetch('/api/artifacts')` mirrors
    how `ArtifactsTab`/`GalleryPage` fetch the feed today.

### Final own-file typecheck
- Re-ran after all fixes: FeatureBoard.tsx + TabbedPanel.tsx clean; only sibling App.tsx errors
  remain (P12). e2e SKIPPED per directive.

## REVIEW-ME

### `features[]` filter vs the old per-session union (Task 1) — what changed & why
- **Old:** `BoardArtifacts` fetched each session's `/api/artifacts?session=<id>` (which filters by
  `refs.includes(session)`) and unioned. **New:** filter the gallery feed by
  `a.features.includes(fid)`. Per `lib/artifacts/serve.js`, both the per-session list and the
  gallery feed run through `decorate()`, which always emits `features: a.features ?? []`.
- **Newly APPEARS:** an artifact tagged to the feature (its `features[]` has the fid) but whose
  `refs[]` no longer includes any CURRENT session of the feature — e.g. a **borrowed / human-curated
  feature-tagged** artifact (added via `addRef(fid)` with a bare feature, `lib/artifacts/meta.js`),
  or an artifact created by a session later moved out of the feature. The per-session union missed
  these; the `features[]` filter catches them (the spec's stated intent — "more correct … catches
  borrowed/feature-tagged artifacts").
- **Newly DISAPPEARS:** an artifact whose creating session is in the feature but whose meta was
  written WITHOUT the feature stamped into `features[]` (e.g. created before the session had a
  feature, or a data gap where `features[]` was never populated). Under the old union it showed via
  the session ref; now it won't. **Ruled acceptable:** §4a/P5 rehydration stamps `features[]` from
  the session's feature on promotion, so a correctly-promoted artifact carries its fid; the residual
  gap is only legacy/un-stamped records, and `features[]` is the authoritative scoping field per the
  spec. The board artifact tile and the global panel use the identical filter, so they agree.

### `panelScope` prop name/shape (matches P11)
- P11 REVIEW-ME prescribed verbatim: "add `scope?: PanelScope` to `TabbedPanelProps`". Done. The
  `PanelScope` type (`web/src/types.ts`) is the discriminated union
  `{kind:'feature';fid} | {kind:'session';id}`. App already derives `panelScope` (App.tsx:538).

### Cross-lane handshake — App must pass `scope={panelScope}` (ONE line, NOT in my lane)
- My `scope` prop is **optional** so App.tsx (P12's lane this wave) compiles UNCHANGED today:
  `<TabbedPanel session=… collapsed=… onToggleCollapse=… />` with no `scope` → `undefined` →
  session-scoped (current behavior, zero regression). The feature-scoped panel **lights up the moment
  App passes `scope={panelScope}`** — the App-side half of the handshake P11 explicitly deferred to
  "P13's handshake (one line of App + the panel)". I CANNOT add that line (App.tsx is out of my
  declared file set; P12 owns it this wave). **Required follow-up (out of my lane):** App.tsx adds
  `scope={panelScope}` to the `<TabbedPanel>` call. This is a deliberate optional-prop design, not an
  omission — it keeps the wave green and is forward-compatible. NOT a BLOCKED because my lane is
  complete and correct; the integration line is a known, documented, single-line App edit owned
  elsewhere.

### Live WS refresh (added after code review — within §4c's "authoritative aggregation" intent)
- The feature tiles now subscribe to the multiplexed socket and refetch on the relevant frame
  (`artifact` with `feature===fid` / any `feature`-scope `memory`), mirroring the per-session
  `ArtifactsTab`/`MemoryTab`. Rationale: §4c wants the board's tiles to be the AUTHORITATIVE live
  view; a session producing an artifact / writing a note while you watch the board is the exact
  live scenario. Refetch (not in-place merge) keeps the `features[]` filter the single source of
  truth. The `memory` frame lacks a fid, so any `feature`-scope note refetches — a cheap GET,
  over-refetch is harmless. Loading reset on refetch matches the established MemoryTab pattern.

### Notes vs Memory in feature scope
- The flat-vault model has NO per-feature notes scratchpad (only sessions have `sessions/<id>/notes.md`).
  §4c maps the feature's "notes/memory" to the single `/api/memory/feature/log` feed. So in feature
  scope BOTH the Notes and Memory tabs render `FeatureMemory` (the feature running log). Ruled-out
  alternatives: (a) inventing a `features/<fid>/notes.md` store — out of lane + no backend route;
  (b) hiding the Notes tab in feature scope — would break the "tab registry + testids stable"
  requirement (Task 3). Keeping all three tabs with notes→feature-log is the spec-faithful, testid-
  stable choice.
