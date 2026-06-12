# Control Tower — Refactor & Fixes Design

**Date:** 2026-06-12
**Status:** Approved-pending-review
**Supersedes nothing** — this is a corrective pass over the Agent Control Tower
(`2026-06-12-frontend-rewrite-and-agent-dashboard-design.md` v3.3) addressing 11
reported defects/gaps found in use.

## Context

The Control Tower shell shipped (commit `c77999f`) across 5 modules. In use, 11
issues surfaced — a mix of layout bugs, half-built panel tabs, a confusing status
model, and a couple of missing flows. This spec groups them into phases ordered by
what is load-bearing, preserving the project's hard invariants:

- **Attach-once invariant** — every session's xterm stays mounted for the life of the
  page; switching views is show/hide, never unmount/re-attach. Nothing here unmounts a
  terminal.
- **Server owns PTYs** — unchanged.
- **Testing is e2e-only** (Playwright, `test/e2e/*.spec.js`) — no TDD, no unit tests.
  Each phase adds/extends a spec; expensive externals use fixtures.
- **Phosphor theme** — dark, mono, 1px-bordered buttons, no glow.

## Issue → Phase map

| # | Issue | Phase |
|---|-------|-------|
| 5 | `window.alert/confirm/prompt` everywhere | A — Modal system |
| 1 | Tree panel shows on non-project (global) tabs | B — Shell layout |
| 2 | Right artifacts panel shows on non-project tabs | B — Shell layout |
| 3 | Splitter shrink/expand broken; terminal visible behind global views | B — Shell layout |
| 4 | Projects nav: one icon + hover flyout + click→grid | C — Projects nav |
| 10 | Open session reads "idle", not "active" | D — Status model |
| 6 | Notes & Files tabs are stubs ("built by Plan 2/3") | E — Notes & Files |
| 9 | Vault can't render non-md/html; limited editing | F — Vault any-format |
| 8 | "Move session to other feature" missing | G — Move session |
| 7 | Unhelpful default empty states | H — Empty-state UX |
| 11 | Many small UI issues | I — UI sweep |

---

## Phase A — Modal / dialog system (issue 5)

**Problem.** 8 native-dialog call sites: `App.tsx` (alert ×3, prompt ×2),
`SessionMenuBar.tsx` (prompt ×1, alert ×2), `VaultPage.tsx` (confirm ×1). Native
dialogs are ugly, block the event loop, and are unstyleable.

**Approach.** A Phosphor-themed `<Modal>` primitive + a `DialogProvider` mounted once
at the app root, exposing a `useDialog()` hook with promise-based methods:

- `alert(message, {title?}): Promise<void>`
- `confirm(message, {title?, danger?}): Promise<boolean>`
- `prompt(label, {default?, placeholder?, validate?}): Promise<string | null>`
- `pick({title, options, allowCreate?}): Promise<string | null>` — used by the feature
  picker (Phase G) and reusable elsewhere.

Modal: focus-trapped, `Esc` cancels, backdrop click cancels (except `danger` confirms),
mono type, 1px accent border, no filled buttons. Replace **all 8** native call sites;
after this phase `grep window.alert|window.confirm|window.prompt web/src` is empty.

**Files.** New `web/src/components/Modal.tsx`, `web/src/components/DialogProvider.tsx`,
`web/src/hooks/useDialog.ts`. Edits to `App.tsx`, `SessionMenuBar.tsx`, `VaultPage.tsx`,
`main.tsx` (wrap in provider).

**E2e.** A spec that triggers add-feature (prompt), a failed action (alert), and a
delete (confirm), asserting the modal renders, returns the typed value, and Esc cancels.

---

## Phase B — Shell layout restructure (issues 1, 2, 3)

**Problem.** The global-view overlay currently lives *inside* the center terminal column
(`App.tsx:367`), so it cannot cover the tree (issue 1) or the right panel (issue 2). The
Home/Memory/Inbox overlays are `z-20` with **no background class** (only Vault sets
`bg-bg-0`), so the terminal shows through (issue 3, "terminal visible behind"). Separately,
the xterm canvas only re-`fit()`s on window-resize/activation — **not on splitter drag** —
so dragging the panel splitter shrinks the center column while the canvas keeps its old
pixel width and overflows over the panel ("artifacts panel shrinks behind the terminal").

**Approach.**
1. **Lift the overlay.** Wrap the entire project layout — `SessionTree · splitter ·
   Terminals · splitter · TabbedPanel`, all still mounted — in a single `relative`
   "main-area" container. Global views render as an **opaque, full-main-area overlay**:
   `absolute inset-0 z-20 bg-bg-0`, spanning rail→edge. This hides tree (1) and panel (2)
   on every global view and eliminates bleed-through (3a) with **zero unmount/re-attach**
   (attach-once invariant preserved). Global views are **full width** (rail → right edge).
2. **Re-fit on splitter drag (3b).** Add a debounced `fit()` nudge fired on every
   splitter resize (both tree and panel splitters), reusing the existing resize-nudge
   path so the canvas tracks the real column width.

**Files.** `App.tsx` (layout wrapper + overlay placement + opaque bg on every global
view), `Splitter.tsx` / `Terminals.tsx` (fit-on-resize nudge).

**E2e.** Switch to a global view → assert tree + panel are not visible and no terminal
canvas is painted over the page; switch back → terminal still attached (no re-replay).
Drag the panel splitter → assert the terminal does not overflow the panel column.

---

## Phase C — Projects navigation (issue 4)

**Problem.** The rail renders a column of project circles that doesn't scale and has no
"all projects" overview.

**Approach.** Replace the rail's circle column with **one "Projects" icon**.
- **Hover** → a **flyout secondary rail** (absolutely positioned to the right of the main
  rail) listing all project circles for quick-switch; clicking a circle selects that
  project (existing `onSelectProject`).
- **Click the icon** → a **full-page Projects grid** (new global view `projects`) of
  cards: name, path, session-count, status rollup, and "Open" / "+ new session" actions.

**Files.** `Rail.tsx` (icon + flyout), new `web/src/pages/ProjectsPage.tsx`, `App.tsx`
(route the new `projects` global key, full-width like other global views), `types.ts`
(add `'projects'` to `GlobalViewKey`).

**E2e.** Hover the Projects icon → flyout lists projects; click → grid renders a card per
project; a card "Open" selects the project (view becomes `project`).

---

## Phase D — Status model + "working" state (issue 10)

**Problem.** A freshly-opened session shows `idle` (grey) because the Stop hook fires the
moment Claude finishes its first render and waits for input. There is no signal for
"Claude is actively working", and grey reads as "dead".

**Approach.** Five states with explicit transitions:

| State | Color | Meaning |
|-------|-------|---------|
| `working` | amber, pulsing | Claude is generating / a turn is in progress |
| `active` | green | PTY alive, ready, awaiting you (the default for an open session) |
| `idle` | grey | **backgrounded** — ready but no activity for a while |
| `needs-you` | warn | needs attention (permission / question) |
| `exited` | red | PTY dead |

Transitions:

| Event | New status |
|-------|-----------|
| `SessionStart` hook | `active` |
| **`UserPromptSubmit` hook (new)** | `working` |
| `Stop` hook | `active` (was `idle`) |
| `Notification` hook | `needs-you` |
| PTY exit | `exited` |
| Server idle-sweep: no PTY activity > `FLEET_IDLE_MS` (default 5 min) **and** status `active` | `idle` |
| PTY activity (input/output) while `idle` | `active` |

**Two regression-risk must-dos (advisor-flagged):**
- **Re-key auto-naming.** `server.js:780` fires the naming heuristic on `status==='idle'`
  (the old first-Stop). Re-key it to first-Stop itself (`source==='stop'` + `!_autoNamed`)
  so repointing Stop→active doesn't silently kill auto-naming.
- **Status-vocabulary sweep.** Update client `STATUS_RANK` / `STATUS_COLOR` / `worstStatus`
  default (`SessionTree.tsx:10-25`), the server's "all idle/running" rollup
  (`server.js:334`, which checks a stale `'running'` value the hooks never set), and inbox
  counting — so the vocabulary is consistent (no third stale term). `needs-you` ranks
  highest; new order `needs-you > working > active > idle > exited`.

**Files.** New hook `hooks/user-prompt-submit.sh`; `hooks/stop.sh` (status `active`);
`server.js` (status endpoint naming re-key, idle-sweep `setInterval`, per-session
`lastActivity` stamped on PTY data/input, rollup fix); `SessionTree.tsx` (rank/color);
README/CLAUDE-doc note. The new hook must be registered in the project's Claude settings
the same way the others are (`session-start`, `stop`, `notification`).

**E2e.** POST `…/status {working}` → tree dot is amber; POST `{status:idle,source:stop}`
→ status becomes `active` AND (first time) auto-naming fires; assert the rollup helper
treats `working` correctly.

---

## Phase E — Notes & Files tabs (issue 6)

**Problem.** `TabbedPanel` registers real components only for `memory/artifacts/diff/cost`;
`notes` and `files` fall through to stubs labeled "built by Plan 2/3".

**Approach.**
- **Notes** — a markdown scratchpad per session, stored at the session's vault dir as
  `notes.md` (via the existing `/api/vault/*` PUT/GET). Create/edit/save inline (textarea
  or lightweight editor; reuse the Phosphor styling). Autosave-on-blur + explicit Save.
- **Files** — a browsable tree of the session's **working directory** (`cwd`). New safe
  server endpoint `GET /api/sessions/:id/files?path=` (list) and `…/file?path=` (read),
  rooted at the session `cwd` with the same path-traversal guard as `files-router.js`.
  Clicking a file opens it **read-only** in the panel (syntax-neutral monospace view).
  Editing project working-tree files is out of scope for v1 — the vault editor is
  vault-rooted and does not reach a session's cwd.

Register both via `setTabComponent('notes', NotesTab)` / `setTabComponent('files', FilesTab)`.

**Files.** New `web/src/components/tabs/NotesTab.tsx`, `FilesTab.tsx`; `TabbedPanel.tsx`
(register, drop the stub labels); `server.js` (session-files endpoints) + a small
`lib/sessionFiles.js` (safe list/read rooted at cwd).

**E2e.** Notes: type + Save → GET the vault file shows the content; reopen the session →
content persists. Files: list returns the cwd entries (hermetic temp cwd), opening a file
shows its contents.

---

## Phase F — Vault renders any format + editing (issue 9)

**Problem.** `VaultPage` only handles `.md` (editor) and `.html` (iframe); everything else
sets `fileType=null` and renders nothing. And the HTML iframe is **already broken**: the
GET route always returns JSON `{path, content}`, so `src=/api/vault/foo.html` loads JSON,
not rendered HTML. Images would corrupt under utf8 read.

**Approach.**
1. **Raw mode on the file route.** `GET /api/vault/*?raw=1` returns the file as a **Buffer
   with `Content-Type` from the extension** (image/*, text/html, etc.). Fixes images *and*
   unbreaks the HTML iframe (`src=…?raw=1`).
2. **Render by type in VaultPage.**
   - `md` → rich editor (today, unchanged).
   - `html` → raw-source editor (edit/save) **plus** a live preview iframe (`?raw=1`).
   - images (`png/jpg/jpeg/gif/svg/webp`) → rendered inline (`<img src=…?raw=1>`), view-only.
   - any other text/json/code → a plain monospace code editor with edit/save (JSON shown
     as-is; no special pretty-print needed for v1, but valid JSON is preserved on save).
   - unknown/binary → a "binary — N bytes, download" affordance (view-only).

The user-stated requirement ("edit html and md") is met; text/json/code are also editable
since they go through the same atomic PUT.

**Files.** `lib/vault/files-router.js` (raw mode), `VaultPage.tsx` (type detection +
renderers), `web/src/styles/vault-editor.css` (code-view styling).

**E2e.** Open a `.json` file → code editor shows content, edit+Save round-trips via PUT.
Open an `.html` file → iframe preview renders (not JSON). Open a `.png` → `<img>` appears.

---

## Phase G — Move session to a feature (issue 8)

**Problem.** No UI to move a session between features, though `POST /api/sessions/:id/move
{feature}` already exists and atomically renames the vault scope dir.

**Approach.** Add **"Move to feature…"** to the `SessionMenuBar` ⋯ menu (and the tree-row
context). It opens the Phase-A `pick()` modal listing the project's features (from
`/api/features`) with an "create new" option, then POSTs `/move {feature}`. The `tree`
broadcast already refreshes the tree.

**Files.** `SessionMenuBar.tsx` (menu item + handler), optionally `SessionTree.tsx`
(row context action), reuse `useDialog().pick`.

**E2e.** Open ⋯ → Move to feature → pick a feature → assert the session reparents in the
tree and the move POST carried the chosen feature.

---

## Phase H — Default / empty-state UX (issue 7)

**Problem.** Reported "select an op" default. Confirmed: that string lives **only** in the
Ops page empty state; the right panel never renders it, and with the panel hidden off the
project tab (Phase B) there is no panel op-selector to remove.

**Approach (confirmed with user).**
- Replace no-session / empty-project states with prominent **`+ Add feature` / `+ Add
  session`** actions (using Phase A dialogs).
- Make the **Ops empty state friendlier** (explain what ops are; no bare "# select an op").
- Ensure the boot default lands on Home/Project, never an op view.

**Files.** `App.tsx` (empty state), `Empty.tsx` (action variants), `OpsPage.tsx` (empty
copy), `SessionTree.tsx` (empty-feature CTA).

**E2e.** Select a project with no sessions → the center offers +Add session / +Add
feature and clicking spawns/creates correctly.

---

## Phase I — Small-UI sweep (issue 11)

**Problem.** "Many small UI issues — scan and fix everything."

**Approach.** A dedicated audit pass after A–H land. Enumerate concrete findings (e.g.
the reveal-vault alert → modal, hover/focus consistency, text overflow/truncation,
keyboard focus order, any leftover stub labels), fix them, and **report the list** of what
was found and changed. No silent scope creep — each fix is named.

**Files.** Various, scoped to the findings.

---

## Build order

```
A (modals) ─┐
B (layout) ─┴─► C, D, E, F, G, H  ─►  I (sweep + report)
```

A and B are load-bearing (modals are consumed by G/H and the add flows; the layout
restructure underpins 1/2/3 and the full-width global views C uses). C–H are largely
independent. I runs last so the audit reflects the finished surface.

## Non-goals (v1)

- Editing project working-tree files from the Files tab (read-only + "open in Vault").
- JSON schema-aware editing / pretty-print toggles in the vault code editor.
- Per-session idle thresholds (single global `FLEET_IDLE_MS`).
- Any change to PTY ownership, the WS protocol shape (beyond the existing `status`/`tree`
  frames), or the security posture (still `127.0.0.1`, no auth — unchanged).
