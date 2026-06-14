# P12 — §5d fuzzy search + §5f panel⇄terminal layout + §4e live-server frontend — Implementation Plan

> **For the plan-lead (wave-execution):** **NO TDD — implement → verify.** **Parallel Wave 6** — verify
> your own files only, do NOT run whole-project typecheck/full suite, do NOT commit. You are the **sole
> Wave-6 editor of `App.tsx`, `Terminal.tsx`, `Terminals.tsx`, `routes/artifacts.ts`, `server/index.ts`**.
> `@xterm/addon-web-links` is **pre-installed by the orchestrator** — import it, do NOT touch
> `package.json`. Builds on P11's IA-1 (top bar/rail/column) and P3's `livePorts`. Post-P1: `tower.*`.

**Goal:** Add fuzzy search across everything (§5d), the push-then-overlay terminal⇄panel layout with a
ResizeObserver-driven fit + corner lock (§5f), and the durable live-server chip + Live pane + clickable
terminal URLs (§4e frontend).

**Architecture:** A boot-built in-memory text index (`lib/search.js`) over web.json entities + note/
artifact text, queried via `GET /api/search?q=`, refreshed on note/artifact writes. A `ResizeObserver`
on the terminal host runs `fit()` + the resize-nudge on **any** width change (kills the "forgot to
nudge" class), and the right panel switches from a flex sibling (above the min terminal width) to a
right-anchored overlay (at/below it). Detected `livePorts` (durable from P3) re-offer a chip + a Live
pane on reload; the xterm web-links addon makes URLs clickable.

**Tech Stack:** Express, React, xterm.js + `@xterm/addon-web-links`, `ResizeObserver`.

## Files
- Modify: `web/src/App.tsx`, `web/src/components/Terminal.tsx`, `web/src/components/Terminals.tsx`,
  `web/src/components/CommandPalette.tsx`, `lib/vault/memory-router.js`, `server/routes/artifacts.ts`,
  `server/index.ts`
- Create: `server/routes/search.ts`, `lib/search.js`

---

### Task 1: §5d — `lib/search.js` index + `GET /api/search`
- [ ] **Step 1: `lib/search.js`** — build an in-memory index at boot over: feature names, session
  names, project names, **artifact titles/slugs** (from `web.json.artifacts`), and **note/memory bodies**
  (files under `memory/**`). Expose `buildIndex()` (boot), `refresh(kind)` (incremental), and
  `search(q)` returning ranked, **type-tagged** results (reuse the existing `fuzzyScore`). Keep entries
  `{type, id, title, snippet, route}` so the client can route.
- [ ] **Step 2: `server/routes/search.ts`** — `GET /api/search?q=` → `search(q)`; register it in
  `server/index.ts` next to the other `routes/*`. Call `buildIndex()` on boot (in `index.ts`).
- [ ] **Step 3: Incremental refresh** — call `refresh('note')` from `lib/vault/memory-router.js` after a
  note write, and `refresh('artifact')` from `server/routes/artifacts.ts` after a promotion. Keep these
  one-line best-effort calls (do NOT edit `webindex.js` — that's P14 this wave).
- [ ] **Step 4: Verify** `node -e "require('./lib/search.js').buildIndex && console.log('ok')"`.

### Task 2: §5d — wire the search pill + ⌘K to the endpoint
**Files:** `web/src/components/CommandPalette.tsx`, `web/src/App.tsx`.

- [ ] **Step 1:** Make the top-bar search pill (from P11) + ⌘K open the same palette, now querying
  `GET /api/search` (debounced) and showing ranked, type-tagged results across features/sessions/
  projects/artifacts/notes. Route on select: open feature / activate session / open project / open the
  artifact drawer / open the note in the Vault.
- [ ] **Step 2: Verify** `(cd web && npx tsc … --noEmit)` + `command-palette.spec.js` / a new
  `search.spec.js` (update to text coverage).

### Task 3: §5f — ResizeObserver fit + push-then-overlay + corner lock
**Files:** `web/src/components/Terminal.tsx`, `web/src/App.tsx`.

- [ ] **Step 1: ResizeObserver (5f-i bug fix).** Attach a `ResizeObserver` to the terminal host
  (rAF-debounced) that runs `fit()` + the resize-nudge on **any** width change — so collapsing the right
  panel (which doesn't dispatch a window resize today) reflows the terminal. Keep the window/activation
  nudges as belt-and-suspenders.
- [ ] **Step 2: Push-then-overlay (5f-ii).** As the right panel widens it shrinks the terminal **only
  until `minTerminalCols`** (settings, added by P11; default ~60). Past that the terminal width stays
  constant and the panel becomes a **right-anchored `position:absolute` overlay** (mild-glass, drop
  shadow at the seam — use the §6 overlay tokens P15 defines; for now a sensible default) sliding over
  the **live** terminal (no scrim). Below the floor it's a normal flex sibling; at/above it switches to
  the overlay.
- [ ] **Step 3: Corner lock (5f-iii, placement C).** A small lock at the terminal's top-right with a
  live **column readout** (`120c 🔒`), subtle at rest, brightening on hover. **Unlocked (🔓)** → push to
  the configured min then overlay. **Locked (🔒)** → pin the terminal at its current width + overlay
  immediately. Toggling pins/unpins; persist the pinned width to the `tower.layout.*` keys.
- [ ] **Step 4: Verify** collapsing/expanding the panel reflows the terminal (no jiggle needed); the
  lock pins width. Update `shell-layout.spec.js` accordingly.

### Task 4: §4e — durable live chip + Live pane + clickable URLs
**Files:** `web/src/components/Terminals.tsx`, `web/src/components/Terminal.tsx`, `web/src/App.tsx`.

- [ ] **Step 1: Durable chip.** Read `livePorts` from the session summary (durable, from P3) so the
  "open as artifact" chip / Live pane **re-appears on reload/attach for ANY session** (not just the
  active one that caught the transient `port-detected` frame). Keep handling the live `port-detected`
  frame too.
- [ ] **Step 2: Auto-open (gated by the existing `liveServer` setting).** When ON, auto-register the
  live url artifact (`POST /api/artifacts/url`) and surface it in the **Artifacts panel** AND a dedicated
  **"Live" pane/tab** ("Live server :PORT" — the proxied iframe via `/api/live/<port>`). When OFF, show
  the (now-durable) chip.
- [ ] **Step 3: Clickable terminal URLs.** Load `@xterm/addon-web-links` on the `<Terminal>`; a
  `localhost`/`127.0.0.1`/`0.0.0.0` link opens the **Live preview pane** (through the proxy); external
  URLs open normally. (Respect `readOnly` from P6 — the addon is output-only, fine.)
- [ ] **Step 4: Verify** start a Vite-style dev server in a session → reload the page → the live preview
  is still offered/open; clicking the URL opens the live pane. Update `live-server.spec.js`.

## REVIEW-ME guidance
- The incremental-index wiring (where to call `refresh`) and the overlay/lock thresholds are judgment
  calls — record them. If the boot index is heavy, note the cost; a query-time scan of web.json + note
  files is an acceptable lighter fallback (document if you choose it).

## Self-review
- Fuzzy search covers entities + note/artifact text and routes correctly; ResizeObserver kills the
  collapse-no-reflow bug; push-then-overlay + corner lock per §5f; live chip durable + Live pane +
  clickable URLs per §4e; no `package.json` / `webindex.js` edits.
