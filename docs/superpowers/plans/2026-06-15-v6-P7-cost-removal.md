# P7 — §3d Cost removal (view layer; backend left dormant) — Implementation Plan

> **For the plan-lead (wave-execution):** **NO TDD — implement → verify.** **Parallel Wave 4** — verify
> your own files only, do NOT run whole-project typecheck/full suite, do NOT commit. Stay in lane.

**Goal:** Strip all cost UI while keeping the backend plumbing dormant ("come back to it later").

**Architecture:** Pure deletion in the view layer. Leave `/api/sessions/:id/cost`, `lib/cost.js`,
`priceTable.js`, and `SessionSummary.cost` in place (unused). Low risk.

**Tech Stack:** React/TS.

## Files
- Delete: `web/src/components/tabs/CostTab.tsx`
- Modify: `web/src/panels/TabbedPanel.tsx`, `web/src/pages/HomePage.tsx`,
  `web/src/pages/ProjectsPage.tsx`, `web/src/pages/FeatureBoard.tsx`

---

### Task 1: Remove the Cost tab + component
- [ ] **Step 1:** `git rm web/src/components/tabs/CostTab.tsx`.
- [ ] **Step 2:** In `TabbedPanel.tsx` remove any `CostTab` import / `setTabComponent('cost', …)` /
  cost tab entry. (Per current code the panel no longer lists Cost, but remove any residual import.)
- [ ] **Step 3: Verify** `git grep -n "CostTab" web/src` → no results.

### Task 2: HomePage — remove the cost tile + fetch
- [ ] **Step 1:** Remove the `home-tile-cost` tile (the per-project cost bar chart) and the
  `costByProject` fetch + any `CostTab`/cost imports in `HomePage.tsx`. Re-flow the remaining tiles so
  the grid has no gap. (Note: P3 already re-bucketed status tiles in this file in Wave 3 — your changes
  are additive deletions; do not touch the status tiles.)
- [ ] **Step 2: Verify** `git grep -n "cost" web/src/pages/HomePage.tsx` → no cost UI references.

### Task 3: ProjectsPage — remove per-session + aggregate cost
- [ ] **Step 1:** Remove the `costUsd()` helper, the `# cost` section, and per-session cost display in
  `ProjectsPage.tsx`.
- [ ] **Step 2: Verify** `git grep -n "cost\|costUsd" web/src/pages/ProjectsPage.tsx` → none.

### Task 4: FeatureBoard — remove per-session cost on cards
- [ ] **Step 1:** Remove the per-session cost shown on board cards in `FeatureBoard.tsx`.
- [ ] **Step 2: Verify** `git grep -n "cost" web/src/pages/FeatureBoard.tsx` → none.

### Task 5: Whole-web compile + spec sweep
- [ ] **Step 1: Verify** `(cd web && npx tsc -p tsconfig.json --noEmit)` → clean.
- [ ] **Step 2:** Update e2e specs that assert cost UI (`diff-cost.spec.js`, `diff-cost-ui.spec.js`,
  any `home-tile-cost` / `cost-per-project` assertions) to drop the cost expectations (keep the diff
  expectations). Do NOT delete cost *backend* tests that hit `/api/sessions/:id/cost` (it stays).

## REVIEW-ME guidance
- Backend cost plumbing is intentionally retained (dormant) per spec §3d — note that
  `/api/sessions/:id/cost`, `lib/cost.js`, `priceTable.js`, `SessionSummary.cost` are left in place.

## Self-review
- No cost UI remains in panel/Home/Projects/Board; backend untouched; web typecheck clean; cost-related
  specs updated (not the diff parts).
