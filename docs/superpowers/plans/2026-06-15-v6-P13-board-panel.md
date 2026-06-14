# P13 — §4c Feature board panel + feature-scoped aggregation — Implementation Plan

> **For the plan-lead (wave-execution):** **NO TDD — implement → verify.** **Parallel Wave 6** — verify
> your own files only, do NOT run whole-project typecheck/full suite, do NOT commit. You are the **sole
> Wave-6 editor of `FeatureBoard.tsx` and `TabbedPanel.tsx`**. Builds on P11's panel-scope plumbing and
> P5's artifact rehydration + `<ArtifactCard>`. Post-P1: `tower.*`. Do NOT edit `App.tsx` (P12 owns it
> this wave; P11 already wired `panelScope`).

**Goal:** Make the feature board's tiles the authoritative feature-scoped aggregation, add the missing
"all notes across sessions for this feature" tile, and make the global right panel show the same
feature-scoped view when the board is open (so the panel is never contextless).

**Architecture:** Feature-scoped artifacts via `m.artifacts[*].features.includes(fid)` (the `features[]`
field already exists — more correct than the per-session union, and catches borrowed/feature-tagged
artifacts); notes/memory via `/api/memory/feature/log?key=<fid>`. P11 already exposes a `panelScope`
prop; here the board fills the feature-scoped tile content and the panel renders the feature-scoped
Artifacts/Notes/Memory when `panelScope.kind === 'feature'`.

**Tech Stack:** React/TS.

## Files
- Modify: `web/src/pages/FeatureBoard.tsx`, `web/src/panels/TabbedPanel.tsx`

---

### Task 1: FeatureBoard feature-scoped artifact tile
- [ ] **Step 1:** In `FeatureBoard.tsx`, compute the feature's artifacts from the gallery feed filtered
  by `features.includes(fid)` (NOT the per-session union). Render them with the shared
  `<ArtifactCard>` (from P5; §4d — consistent thumbnail tiles), degrading to a type-badge card.
  Most of this "lights up" now that P5 fixed §4a rehydration.
- [ ] **Step 2: Verify** `(cd web && npx tsc … --noEmit)`.

### Task 2: All-notes-for-feature tile
- [ ] **Step 1:** Add the missing **"all notes across sessions for this feature"** tile, backed by
  `/api/memory/feature/log?key=<fid>` (feature-scope notes live at `memory/feature/<fid>/`). Show
  newest-first with author/session tags; handle empty/loading/error states.
- [ ] **Step 2: Verify** typecheck + manual: the tile lists feature notes.

### Task 3: Panel follows the board (feature-scoped)
**Files:** `web/src/panels/TabbedPanel.tsx`.

- [ ] **Step 1:** When `panelScope.kind === 'feature'` (board open — plumbed by P11), the global right
  panel's Artifacts/Notes/Memory tabs render the **feature-scoped** data (same filters as Tasks 1–2),
  not a stale session panel. When `panelScope.kind === 'session'`, keep today's session-scoped behavior.
  Keep the tab registry + testids stable.
- [ ] **Step 2: Verify** opening a feature board switches the panel to feature scope; selecting a session
  switches back. `(cd web && npx tsc … --noEmit)`.

### Task 4: Acceptance
- [ ] **Step 1:** Extend `feature-board.spec.js`: the board's artifact tile shows artifacts tagged to the
  feature (after a restart, leaning on P5's rehydration); the all-notes tile lists feature notes; opening
  the board switches the right panel to the feature-scoped view.

## REVIEW-ME guidance
- Confirm the `features[]`-based artifact filter is correct vs the old per-session union (record any
  artifacts that newly appear/disappear and why). Confirm the `panelScope` prop name matches what P11
  exposed (read P11's REVIEW-ME).

## Self-review
- Board tiles are feature-scoped + use `<ArtifactCard>`; all-notes tile added; the right panel follows
  the board into feature scope; no `App.tsx` edits.
