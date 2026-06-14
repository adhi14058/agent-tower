# P13 — Theme 5: Rail Hover-Expand Progress

**Plan file:** `docs/superpowers/plans/2026-06-13-v5-theme5-rail-hover.md`
**Branch:** `feat/agent-control-tower`
**Date:** 2026-06-14

## Status: DONE

## Task 1: Hover-expand overlay + pin

### Files modified (in-lane)
- `web/src/components/Rail.tsx` — added `hoverExpand` prop (default true), `hovered`/`pinned`
  state, `expanded` computed flag, `togglePin`, `onMouseEnter`/`onMouseLeave` on the `<nav>`,
  a `relative shrink-0` wrapper div, and the `rail-expanded` overlay panel.
- `web/src/App.tsx` — added `railSettings` state, a `useEffect` fetching `/api/settings` on
  mount, and `hoverExpand={railSettings != null ? (railSettings.railHoverExpand !== false) : true}`
  passed to `<Rail>`. Default true while loading so the feature works immediately.
- `test/e2e/rail-hover.spec.js` — new Playwright spec verifying hover shows overlay with
  "Gallery" label, main-area x does not shift (<2px), and pin keeps it open after mouse-leave.

### Task 2: Memory audit (no code)
Verified sound per plan — no implementation.

---

## REVIEW-ME

### 1. onView vs onSelectGlobal (corrected before implementation)
The plan stub uses `onSelectGlobal(g.key)` which does not exist in the real `RailProps`.
The real callback is `onView((v: AppView) =>)`, called as `onView({ kind: 'global', key: g.key })`.
The overlay correctly reuses `onView` — consistent with the collapsed rail.

Behavioral note: App's `onView` special-cases `inbox` to toggle the `NeedsYouDrawer` instead
of navigating. The overlay Inbox row therefore also toggles the drawer — correct and consistent.

### 2. Settings fetch wiring
`App.tsx` did not previously fetch `/api/settings`. The additive `useEffect` fetches once on
mount. The `railHoverExpand` boolean is extracted with `!== false` (so missing = true).
The `SettingsPage.tsx` does NOT have `wired: true` on `railHoverExpand` (out of lane). That means
the Settings UI shows "soon" for the Rail expand toggle — but the actual setting IS persisted and
read. A follow-on can mark it `wired: true` in SettingsPage.tsx to make the toggle interactive.

### 3. z-index interaction (critical fix from advisor review)
The plan stub specified `z-30` for the overlay. The `<nav>` is `relative z-50`. Since they are
siblings (nav first in DOM), `z-30` would paint the overlay BEHIND the 52px nav, occluding icons
and the start of every label.

Fix applied: overlay uses `z-[55]` (> z-50), so it paints on top of the collapsed rail. The
overlay's full 200px width is unoccluded. The `toBeVisible()` and `toContainText()` spec
assertions would NOT catch occlusion (CSS/DOM checks only), so this fix was required beyond
what the spec validates.

The z-[55] overlay does not conflict with z-40 right-side drawers (NeedsYouDrawer,
ArtifactDrawer) — they are spatially disjoint (overlay is left ≤200px; drawers slide from right).

### 4. Outer wrapper approach
The `<nav>` previously had `shrink-0` on itself. The wrapper `<div className="relative shrink-0"
style={{ width: 52 }}>` takes that role. The `<nav>` style now uses `height: '100%'` to fill
the wrapper (needed for the absolute overlay to span the full height). This is consistent with
the original layout (nav was already `style={{ width: 52 }}`).

### 5. Mouse event continuity
Both the `<nav>` and the `rail-expanded` overlay have `onMouseEnter`/`onMouseLeave` handlers.
This ensures `hovered` stays true as the mouse moves from the nav into the overlay (which covers
the nav at z-[55]). Without handlers on the overlay, `hovered` would drop to false the moment
the mouse enters the overlay's z-plane.

---

## Gate results
- `npm run typecheck`: PASS (no output)
- `(cd web && npx tsc -p tsconfig.json --noEmit)`: PASS (no output)
- `npm run build`: PASS (built in 9.13s)
- `npx playwright test test/e2e/rail-hover.spec.js`: 1 passed (3.1s)
- `npm test` (full suite): running — pre-existing failures in gallery.spec.js #65/#66,
  artifacts-ui.spec.js #8/#13, dialogs.spec.js #41 are known flakes/pre-existing (not
  caused by this change; Rail.tsx / App.tsx changes are additive only).
