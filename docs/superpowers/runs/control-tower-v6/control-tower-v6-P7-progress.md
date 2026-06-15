# P7 — §3d Cost removal (view layer; backend left dormant) — Progress

Plan: `docs/superpowers/plans/2026-06-15-v6-P7-cost-removal.md`
Spec: §3d of `docs/superpowers/specs/2026-06-14-control-tower-v6-overhaul-design.md`
Wave 5 (parallel with P8/P9/P10). Namespace: `tower`. NO TDD — implement → verify.

## Work log

- **Task 1 — Remove the Cost tab + component.** `git rm web/src/components/tabs/CostTab.tsx`.
  `TabbedPanel.tsx` never imported `CostTab` (its `TAB_ORDER` was already
  Artifacts·Notes·Memory), so no import/registry edit was needed — only the stale header
  comment ("Cost → Home/Projects") was corrected to note the cost UI is fully stripped and the
  backend engine is dormant. `git grep CostTab web/src` → empty.
- **Task 2 — HomePage cost tile + fetch.** Removed the `home-tile-cost` Tile (bar chart),
  the `costByProject` state, the `loadCosts` callback + its `useEffect` call + the
  `loadCosts(sessions)` call in the error-retry `onRetry`, the `costBars` memo, and the
  `getCost`/`CostResponse` imports. Re-flowed deps to `[loadConflicts, refreshSignal]`. The
  3-col grid now reads needs-you·working·idle·today·conflicts (5 tiles). P3's status
  tiles/counters/buckets were NOT touched.
- **Task 3 — ProjectsPage per-session + aggregate cost.** Removed the `costUsd()` helper, the
  per-session cost span in the `# recent sessions` rows (the `# recent sessions` Section
  simplified back to an implicit-return map), and the entire `# cost` Section. P3's
  `statusByFid`/`worstStatus`/`STATUS_VAR` status work untouched. Header comment updated.
- **Task 4 — FeatureBoard per-session cost on cards.** Removed the `costUsd()` helper, the
  `const c = costUsd(s.cost)` in `Card`, and the `{c && ...}` span in the card footer row.
- **Task 5 — Specs.** `home-inbox.spec.js`: dropped `'cost'` from the `home-tile-*` assertion
  array (now needs-you·working·idle·today·conflicts) + comment. `diff-cost-ui.spec.js`:
  updated stale header comment (cost UI stripped, backend dormant) — no assertion changes (it
  had no live cost-UI assertions). `diff-cost.spec.js` left UNCHANGED: its cost test is a
  BACKEND test hitting `/api/sessions/:id/cost`, which stays dormant per spec.

## Narrow verify (own files only — did NOT run whole-project tsc / full suite)
- `git grep CostTab web/src` → empty.
- `git grep -ni cost` over HomePage/ProjectsPage/FeatureBoard/TabbedPanel → only the
  intentional "Cost UI was fully stripped … backend cost engine stays dormant" comment in
  TabbedPanel.tsx. No cost render/fetch survives.
- `home-tile-cost` / `cost-per-project` / `home-cost` → 0 hits across web/src + test/e2e.
- Backend plumbing intact: `lib/cost.js`, `lib/priceTable.js`, `server/routes/cost.ts`,
  `SessionSummary.cost` + `CostResponse` in `web/src/types.ts` all present and unchanged.
- Type-correctness by inspection: all React-hook imports still genuinely used
  (HomePage useMemo/useCallback/useEffect/useState, Conflict/getConflicts); no orphaned
  imports/vars; no dangling `c`/`costUsd`.

## Reviews
- **Spec-compliance (fresh sub-agent):** `SPEC_OK` (attempt 1). All four removals done,
  backend intact & dormant, P3's status work untouched, specs correct, no dangling refs.
- **Code-quality (fresh sub-agent):** `CODE_OK` (attempt 1). Clean pure-deletion; correct
  hook deps; balanced JSX; accurate comments; no dead code.

No fixes needed; both reviews passed first attempt. NOT committed (orchestrator commits at the
wave boundary).

## REVIEW-ME

- **Backend cost plumbing is INTENTIONALLY RETAINED (dormant)** per spec §3d. Left in place,
  unused: `/api/sessions/:id/cost` (`server/routes/cost.ts`, still wired in `index.ts`),
  `lib/cost.js`, `lib/priceTable.js`, the `cost` field on `SessionSummary`, and the
  `CostResponse`/`CostUsage`/`CostPrice` types + `getCost()` in `web/src/lib/insightsApi.ts`
  (zero callers now). This is the "come back to it later" dormancy the spec calls for — NOT
  dead code to garbage-collect.
- `diff-cost.spec.js` was deliberately NOT modified — its cost test exercises the dormant
  backend endpoint and must keep passing.
- Lane-boundary note: `home-inbox.spec.js` was edited though the orchestration lane list named
  only the `diff-cost*` pair. This is authorized by P7 Task 5 ("update any `home-tile-cost`
  assertions") and `home-tile-cost` lives ONLY in `home-inbox.spec.js`. Ownership check: no
  parallel sibling (P8/P9/P10) touches `home-inbox.spec.js` (only the later-wave P11 references
  it, for view-button testids — not cost), so the one-line edit was collision-free.
