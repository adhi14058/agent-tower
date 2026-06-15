# P11 — §5 IA-core (top bar + avatar rail + session column + star + context menus) — Progress

## Status: implemented + verified; under fresh review

## Work log

### Task 1 — TopBar (§5a)
- Created `web/src/components/TopBar.tsx`: brand `◆ Tower`, the 6 global views as **labeled
  pills** (Home · Projects · Gallery · Memory · Vault · Ops) with inline lucide-style line
  icons + a **filled-pill active state** (accent gradient + glow). Right cluster, in order:
  **search pill** (⌘K hint, opens palette) → **Inbox** pill (red-tinted + auto-highlight when
  count > 0, calm grey at 0) → **settings ⚙**.
- **Testid preservation (judgment call — keeps out-of-lane specs green):** the relocated
  pills keep their old rail testids — `rail-global-{home,projects,gallery,memory,vault,ops}`,
  `rail-global-inbox`, `rail-settings`, `needs-you-badge` — because ~13 specs (most out of
  lane: gallery, graph-ui, ops-ui, projects, terminal-browser, vault-*, settings, danger-zone,
  dialogs) click them. New testids added: `top-bar`, `topbar-search`, `topbar-brand`,
  `topbar-views`, `topbar-utils`.

### Task 2 — selection model + panelScope + archived slot (§5a)
- Replaced `boardOpen` with a `selection: {kind:'feature'|'session', id} | null` model
  (`Selection` type is **local to App.tsx** — P11-only). Feature-select → board overlay;
  session-row → that terminal (`setActiveId` only — attach-once preserved). Board is reached
  via the feature avatar (rail) or the feature-name header (`tree-open-board`, preserved).
- **`boardOpen` derived**, not stored: a feature-selection shows the board UNLESS the feature
  is empty (then the `Empty` overlay with `+ new session` + `▦ board` shows — out-of-lane
  `empty-states.spec.js` requires that), unless the board was explicitly requested via the
  header (`boardForced`).
- **panelScope (CROSS-PLAN CONTRACT — see REVIEW-ME).** Derived in App; stamped on the panel
  region as `data-panel-scope`.
- **archived view slot (CROSS-PLAN CONTRACT — see REVIEW-ME).** Added `'archived'` to
  `GlobalViewKey`; renders an `<div data-testid="archived-view">` placeholder inline in App's
  `renderOverlay` switch (no new component file — commit-coherence: out-of-lane files can't be
  committed in this lane).

### Task 3 — avatar rail + §5b hover-expand
- Rewrote `web/src/components/Rail.tsx` to **feature avatars only + `+` (new feature)**. Removed
  the global views / settings / ⌘K / inbox (now in TopBar).
- **§5b animated hover-expand:** the rail **animates its own width** open (52 → 196px) on
  **hover-intent** (a `setTimeout(hoverDelayMs)` dwell, default 400ms), with labels fading in
  beside each avatar (one row `⦿ Auth`) — **no second overlay strip**. `data-expanded` on the
  nav drives the test assertion. Leaving collapses it. `rail-pin` persists it (`tower.rail.pinned`).
- **3 settings wired** (read in Rail via App's railSettings): `railHoverExpand`,
  `railHoverDelayMs`, `railExpandPinned`. Also added the §5f layout knobs to `SettingsPage.tsx`
  (new **Layout** category): `minTerminalCols`, `panelOverlayPastMin` (P12 reads them). All
  marked `wired:true` (backend defaults already registered by P4 in `lib/vault/settings.js`).

### Task 4 — session column + §5c star
- Created `web/src/components/SessionColumn.tsx` (the column the shell now renders). `SessionTree.tsx`
  is **folded into it** (kept as a thin re-export shim so existing imports + all its testids
  resolve). Structure: feature-name header (= `tree-open-board`, opens the board) · a `⌕` filter
  (`tree-filter`) · header `+` (defaults to the **MRU project** by `lastActive`; picker only when
  the feature has 0 repos) · a **★ Starred cluster** (`tree-starred`) atop the project groups ·
  collapsible project groups each ending in a `+ session` that spawns into **that project's cwd**
  (no prompt). 6-state dots, drag/keyboard reorder (`tower.tree.order.<fid>`), dormant rows dimmed.
- **§5c star UI:** per-row star button (`session-star-<id>`) + a Star/Unstar menu item → `POST
  /api/sessions/:id/star {value}`. Starred rows float to the cluster (read from `s.starred`,
  persisted/dormant-safe).
- The board/session toggle buttons are **gone** (selection is the model).

### Task 5 — standardized context menus + §2e status menu
- `ContextMenu.tsx` vocabulary kept; **exported `MenuItem`** so App/Rail/SessionColumn share it.
- **Session-row menu** (SessionColumn): Open · Star/Unstar · **[§2e state-gated status options
  injected by App via `rowMenuExtras`]** · Move to feature… · Rename · Rename with AI · Duplicate
  · Restart · Close.
- **§2e state-gated status menu** (App `statusMenuExtras`, mirrors server `SOFT_MOVES`):
  `new`→{Mark seen→idle, Flag for me→needs-you}; `needs-you`→{Mark handled→idle};
  `idle`→{Flag for me→needs-you}; `working`→**none (locked)**; `inactive`→{Reopen};
  `error`→{Restart, Dismiss}. Soft moves POST `/api/sessions/:id/status-override` (server returns
  409 while working; UI also hides options).
- **Feature-avatar menu** (App `featureMenu`, passed to Rail): Rename feature · Add repo… ·
  **Archive feature** (POSTs `/api/features/:id/archive`; **degrades gracefully** with a "coming
  soon" alert if P14's route 404s).
- **Home-card menu** (HomePage `home-card-<id>`): Open · Star · Close.

### Task 6 — Inbox / NeedsYou triage (§2a exits)
- `NeedsYouDrawer.tsx`: added a **triage strip** (`needs-you-triage`) listing every needs-you
  session with a per-session **"✓ handled"** dismiss (`needs-you-dismiss-<id>`) → App's
  `setStatusOverride(id,'idle')` (clears to idle without a reply). InboxPage (out of lane) is
  unchanged; the per-row "Mark handled → idle" also exists in the session-row §2e menu. Focusing/
  opening a session never clears it.

### Task 7 — gate
- Green gate run after each task; full suite run below.

## Reviews
- **Spec review (2 fresh rounds): SPEC_OK** after fixes. Round-1 issues fixed: duplicate
  `error`-row "Restart" (dropped from §2e extras, kept once in the standard vocabulary);
  `railExpandPinned` now governs independently (`expanded = pinned || (hoverExpand && hovered)`).
  Round-2 remaining flag = feature-avatar "star" = documented spec-gap (see above), not built.
- **Code review (fresh): CODE_ISSUES → all addressed.**
  - **[must-fix] reorder-while-filtered data loss** — `persistOrder` now MERGES the visible
    ids into the saved full order instead of overwriting it (filtered-out sessions keep their
    slots). Regression test added (`shell-layout.spec.js` "4b").
  - `grabbedId` now cleared on `fid` change (latent state leak).
  - TopBar Inbox: `aria-current` (structurally wrong — Inbox is a drawer toggle, not a routed
    view) replaced with `aria-haspopup="dialog"`.
  - Cross-group drag semantics left as-is (a stable global order; identical to the pre-existing
    SessionTree design — within-group reorder; cross-group *move* is the separate `move` flow).

## Tests
- Updated **in-lane** specs: `shell-layout.spec.js` (test 1 → top bar holds the pills; test 9
  attach-once guard still passes), `rail-hover.spec.js` (animated width-open, not a second strip).
- Added new coverage: §2e state-gated status menu (new→flag, working locked), §5c star
  float/cluster, §5e Home-card menu, §2a needs-you triage dismiss → idle.
- Out-of-lane specs (gallery, feature-board, empty-states, move-session, persisted-sessions-ui,
  projects-nav, dialogs add-feature, terminal-browser) pass **untouched** via testid preservation.
- **Pre-existing failure (NOT mine):** `dialogs.spec.js:44` (vault three-pane `vault-folder-scratch`
  — P8/P9 territory) fails identically on the clean base branch (verified by stash). Outside my lane.

---

## REVIEW-ME — cross-plan contracts (P13 / P14 MUST match these exactly)

### `panelScope` (consumed by P13)
- **Type** (in `web/src/types.ts`):
  ```ts
  export type PanelScope =
    | { kind: 'feature'; fid: string }
    | { kind: 'session'; id: string };
  ```
- **Derived in `App.tsx`** as `const panelScope: PanelScope` from the `selection` model:
  feature selected → `{kind:'feature', fid}`; session selected → `{kind:'session', id}`.
- **Surfaced today** on the panel region wrapper: `<div data-testid="panel-region"
  data-panel-scope={panelScope.kind}>`. **Why not a `scope` prop on `<TabbedPanel>` already:**
  `TabbedPanel.tsx` is OUT of P11's lane, and the commit rule (`git add` lane-files-only) means a
  TabbedPanel edit could not be in P11's commit — on a clean checkout of that commit App would pass
  a `scope=` prop TabbedPanel doesn't declare → `tsc` fails. So `data-panel-scope` + the recorded
  `PanelScope` type is the only lane-coherent pre-wire (verified with the advisor). **P13's
  handshake (one line of App + the panel):** add `scope?: PanelScope` to `TabbedPanelProps`, pass
  `scope={panelScope}` from App, render feature-scoped vs session-scoped tiles inside
  `TabbedPanel`/`FeatureBoard`. The session-scoped behavior is the current default; P13 fills the
  feature-scoped tile content. The full `{fid}`/`{id}` payload is intentional (do not simplify).

### Archived view slot (consumed by P14)
- **Route name:** `{ kind: 'global', key: 'archived' }` — `'archived'` is now a member of
  `GlobalViewKey` (`web/src/types.ts`).
- **Reached via** `setView({ kind: 'global', key: 'archived' })`. Rendered inline in App's
  `renderOverlay()` switch as a placeholder `<div data-testid="archived-view">`. **P14's
  handshake:** replace that placeholder case with the real `<ArchivedView>` (own file), and wire
  a UI entry point (top-bar overflow / Projects-Features filter — a minor placement detail).
- **Feature-avatar "Archive feature"** already POSTs `/api/features/:id/archive` and degrades
  gracefully (alert) when the route is absent — P14 adds the route + un-archive.

### Star backend (already wired)
- `session-star-<id>` row button + Star/Unstar menu → `POST /api/sessions/:id/star {value}`
  (P3 route). `s.starred` floats the row to the `tree-starred` cluster.

### Known spec-gaps (deferred, not omissions)
- **Feature-avatar "star" (§5e vocabulary line):** NOT built. Root cause = a **spec
  inconsistency**: §5e's per-type vocabulary line lists `… · star` on the feature avatar, but
  **§5c — the section that defines stars — scopes them to SESSIONS only** (the ★ cluster is a
  session cluster). There is no `Feature.starred` field, no `POST /api/features/:id/star` route,
  and **no consumer** that would render/float a starred feature, in any wave. A degrade-stub
  would POST to a route no owner will ever build with nothing to display — worse than omission
  and out-of-lane to back. So feature-star is treated as an **orphaned spec item**, not a P11
  omission. The two spec reviewers flagged it; both prior fixes (duplicate `error`-row Restart;
  `railExpandPinned` independent governance) were applied and re-verified. If a human wants
  feature-star, it needs a spec decision + a Feature.starred field + route + UI consumer first.

### Testid rename/preservation summary
- **Preserved on relocated elements:** `rail-global-*`, `rail-settings`, `needs-you-badge`
  (→ TopBar), `tree-open-board` (→ feature-name header), `session-tree`, `tree-session-*`,
  `tree-feature-name`, `tree-add-session`, `tree-add-session-<pseg>`, `session-dot-*`,
  `session-dormant-*`, `project-dot-*`, `tree-empty-add`, `tree-feature-spans`,
  `tree-feature-chips`, `rail-feature-*`, `rail-add-feature`.
- **New:** `top-bar`, `topbar-search`, `panel-region`/`data-panel-scope`, `archived-view`,
  `tree-starred`, `tree-filter`, `session-star-<id>`, `tree-group-add-<pseg>`, `home-card-<id>`,
  `needs-you-triage`, `needs-you-dismiss-<id>`, `needs-you-jump-<id>`.
- **Changed:** `rail-expanded` (a separate overlay strip) is **gone** — the rail animates its own
  width; `rail-hover.spec.js` updated to assert `data-expanded` on the rail nav instead.
