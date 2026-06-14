# Agent Control Tower — v6 Overhaul (Design / Spec)

**Date:** 2026-06-14
**Status:** Draft — all 9 sections specced & decision-complete; ready for implementation plans
**Supersedes/extends:** `2026-06-13-control-tower-v5-fixes-and-extensions-design.md`

## Overview

A user-collected backlog of ~33 bugs and ideas (see `ideas.md`) is grouped here into **9
workstreams**. This is a *program of work*, not a single change: each workstream is designed as
its own section below and will hand off to its **own implementation plan**. They share one spec so
the cross-cutting decisions (naming, IA, depth language, status model) stay coherent.

Tags used per item: **🐛 confirmed bug · 💡 idea/feature · ❓ needs input · [S/M/L] size**.

## Workstreams & build order

1. **§1 Rebrand → Agent Tower + fresh vault** `[L mechanical]` — *land first; everything edits these files.*
2. **§2 Session lifecycle & status** `[M–L]` — resume-bypass bug, two-phase AI naming, the status model, feature default folder.
3. **§3 Quick-win bug batch** `[S×N]` — vault MD null-deref, folder-clears-editor, UUID→name, plus cost removal (§3d).
4. **§4 Artifacts** `[M]` — restart rehydration bug, HTML-preview assets, board panel + feature aggregation, projects list-vs-gallery.
5. **§5 Navigation & shell IA** `[L]` — top-bar/rail split, hover-expand animation, star sessions, fuzzy search, context menus.
6. **§6 Visual depth & polish** `[M]` — elevation language, modal depth, motion. Pairs with §5.
7. **§7 Memory routing & self-awareness** `[M]` — scope-routing prompts, session self-awareness primer, ops observability.
8. **§8 Vault page UX & hygiene** `[M]` — hide plumbing files, JSON editor, clear-the-vault danger zone.
9. **§9 Projects & features management** `[M]` — "add repo as project", archive-a-feature flow.

> Build order note: §1 first (foundation), then the cheap independent wins (§2 bug + §3 + §9-cost),
> then §4 (unblocks board/feature views), then the design-heavy §5+§6 as one coherent effort, then
> §7/§8/§9 to round out.

---

## §1 — Rebrand: Fleet → Agent Tower + fresh vault `[L mechanical]`

**Items:** rename `fleet`→`agent-tower` everywhere; move `~/.fleet` → `~/.agent-tower`.

### Decisions (locked)
- **Namespace = `tower`** for env (`TOWER_*`), code identifiers, MCP server, plugins, localStorage.
- **On-disk product dir = `~/.agent-tower/vault`** (full name in `$HOME` for clarity). The
  asymmetry (`tower` namespace vs `agent-tower` dir) is intentional, not a miss.
- **Clean break** — no `FLEET_*` fallback. Saved browser layout/pin state is lost (localStorage
  keys change); acceptable.
- **Fresh vault for free** — new path → empty `~/.agent-tower/vault` auto-created on boot; old
  `~/.fleet/vault` is orphaned for manual `rm`. (General-purpose "clear vault" UI is §8, separate.)
- **Historical docs left as-is** — `docs/superpowers/{specs,plans,runs}/*` are a dated record;
  only the authoritative live docs (`README.md`, `CLAUDE.md`) are updated. The exception: this
  very spec.

### Rename map

| Surface | From → To |
|---|---|
| Vault root | `~/.fleet/vault` → `~/.agent-tower/vault` (`lib/vault/paths.js`) |
| Env vars (24) | `FLEET_*` → `TOWER_*`: `VAULT_DIR, RESUME_CMD, OPS_CAP, OPS_CMD, PROJECT, FEATURE, SESSION, ARTIFACTS_DIR, NOTIFY_URL, PROJECTS_JSON, SETTINGS, MCP, USER_PLUGIN, DISABLE_THUMBNAILS, CONSOLIDATE_N, IDLE_MS, IDLE_TICK_MS, GRAPH_IDLE_MS, GRAPH_IDLE_RETRY_MS, GRAPHIFY_FANOUT, FIXTURE_DIR, OP_ID, OP_ARGS, OP_*` |
| MCP server | `.mcp.json` key `fleet`→`tower`; `mcp/fleet-mcp.js`→`mcp/tower-mcp.js` (+ abs path); tools become `mcp__tower__*` |
| Ops plugin | `skills/fleet-ops/`→`skills/tower-ops/`; skills `fleet-{consolidate,reconcile,rehome-memory,summarize}`→`tower-*`; `/fleet-*` invocations in `lib/ops/*` & `server/ops/register.ts`→`/tower-*` |
| User plugin | `skills/fleet-user/`→`skills/tower-user/` |
| localStorage | `fleet.{layout.panel, layout.tree, rail.pinned, tree.order}`→`tower.*` |
| Code identifiers | `useFleetSocket`(+file)→`useTowerSocket`; `FleetSocket`→`TowerSocket`; `withFleetConfig`→`withTowerConfig`; `alreadyFleet`→`alreadyTower` |
| Tests | `test/e2e/*.spec.js` — env names, skill names, MCP server name → tower |
| Docs | `README.md`, `CLAUDE.md` updated; historical specs/plans/runs left as-is |
| Left alone | reserved project `internal`; `package.json` name `claude-web-terminal` (optional cosmetic) |

**Critical lockstep:** `FLEET_*` names are *set* by the server at spawn and *read* by hooks, the
MCP server, and ops skills. Both sides flip together or the contract silently breaks; the e2e
tests guarantee it.

### Mechanics
- Directory/file moves via `git mv` (preserve history): `mcp/fleet-mcp.js`, `skills/fleet-ops/`,
  `skills/fleet-user/`, the four skill subdirs, `web/src/hooks/useFleetSocket.ts`.
- Token replacement is **enumerated, never blanket `s/fleet/tower/g`** — replace the specific
  tokens above over tracked files only (`git ls-files`), excluding `node_modules/`, `public/`,
  `test-results/`, and the historical docs dirs.
- Manual touch-point: the absolute path inside `.mcp.json`.

### Manual external steps (clean break has no fallback — these break *silently*)

The rename is repo-scoped (`git ls-files`), but `FLEET_*` can be set **outside** the repo. With no
`FLEET_*` fallback, any of these silently revert behavior on next boot — the e2e tests can't catch
them. The spec must hand the user a checklist:
- Global `~/.claude/settings.json` `env` block — rename any `FLEET_*` keys to `TOWER_*`.
- Gitignored `settings.local.json` (repo + global) — same.
- Shell rc / the `clauded` alias environment — any exported `FLEET_*`.
- Anything pointing at the **old vault** `~/.fleet/vault` (scripts, backups). New default is
  `~/.agent-tower/vault`; the old dir is orphaned (manual `rm` once satisfied).
*(Verified: this repo's tracked `.claude/settings.json` sets no `FLEET_*` — so the in-repo lockstep
is clean; only out-of-repo locations need the manual pass.)*

### Verification gate
1. Green gate: `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`.
2. Zero-residual grep over tracked non-historical files for
   `FLEET_|fleet-mcp|fleet-ops|fleet-user|/fleet-|fleet\.(layout|rail|tree)|useFleetSocket|withFleetConfig|\.fleet/`
   → returns nothing.
3. Manual smoke: boot fresh → `~/.agent-tower/vault` created; `mcp__tower__*` tools resolve in a
   session; an ops skill (`/tower-*`) loads; resume spawns.

---

## §2 — Session lifecycle & status `[M–L]`

**Items:** resume-bypass bug (#33), two-phase AI naming (#21), the status model (#24), feature
default folder (#2).

### 2a. Status model (redesign) `[L]`

Replaces today's `working|active|idle|needs-you|exited|stopped` enum. Status is **derived from
signals** (hook events + PTY liveness) in this precedence:

| State | Entered when | Decay |
|---|---|---|
| **error** | live PTY exited **non-cleanly** (crash) | sticky until reopened |
| **inactive** | no live PTY; clean dormant / boot-rehydrated | — |
| **new** | live PTY, **never received user input** since open/reopen | **persists until first input** (no time decay) |
| **working** | live PTY, last hook = `UserPromptSubmit` (turn in flight) | → needs-you on `Stop` |
| **needs-you** | live PTY, last hook = `Stop` **or** `Notification` (your turn) | **never auto-decays** — sticky until next `UserPromptSubmit` |
| **idle** | live PTY, quiet past `TOWER_IDLE_MS`, none of the above (e.g. non-Claude CLI, or a turn gone quiet without a clean Stop) | → working/needs-you on activity |

Resolution order for a session: `error` / `inactive` (no PTY) → else if never-submitted → `new`
→ else if turn-in-flight → `working` → else if awaiting-you → `needs-you` → else `idle`.

**Exits from `needs-you` (the full set — not just "next prompt").** Because it never auto-decays,
it needs explicit disposal or every finished agent becomes permanent red and the dashboard count
stops meaning "your turn":
- **Reply** → `working` (next `UserPromptSubmit`).
- **Mark handled / dismiss** → `idle`. needs-you sessions are an **inbox you triage** — this
  reuses the existing Inbox / `NeedsYouDrawer`: a dismiss action there (and a per-session "handled"
  affordance) clears it to idle without a reply.
- **Close / archive** → `inactive` (or `error` on crash).
- **Focusing/opening a session does NOT clear it** — you may open it just to read; clearing
  requires reply or an explicit dismiss, so nothing actionable is lost by glancing at it.

**Key consequences (from the decisions):**
- `needs-you` is the actionable state and is **honest** — it never silently drops to idle, so the
  Home dashboard's "your turn" count never hides work.
- `error` is distinct from `inactive` — a crash is visible at a glance (distinct dot color/icon),
  not indistinguishable from a clean dormant row.
- `new` accumulates for reopened-but-untouched sessions — useful ("these are freshly reopened").

**Wiring:** the `Stop`/`Notification`/`UserPromptSubmit` hooks already POST to
`/api/sessions/:id/status` and `/prompt`; this is a **state-derivation refactor in
`server/registry.ts`**, not new transport. `exited`→`error` (non-zero/​signal) vs `inactive`
(clean) is read from the PTY `onExit` code. Home dashboard (`HomePage.tsx`) and the rail/tree dots
re-bucket to the new six states. Persisted dormant rows rehydrate as `inactive`.

### 2b. New-spawn / resume flag parity `[S]` 🐛 *(confirmed — verified in code)*

**Verified:** both paths funnel through `spawnSession` (`registry.ts:86`), which uniformly applies
`withFleetConfig` (`--settings`/`--mcp-config`/`--plugin-dir`), the `--add-dir` loop over
`meta.added_dirs` (`registry.ts:122`), and the full env (`FLEET_*`/`TOWER_*`, `TERM_PROGRAM`
deletion, `ENABLE_TOOL_SEARCH`). So **add-dir, settings, MCP, plugin-dir, and env are already in
sync on resume.** The *only* drift is the base command:
- new → `DEFAULT_CMD` = `claude --dangerously-skip-permissions --ide` (`config.ts:7`)
- resume → `RESUME_BASE` = `claude --resume` (`config.ts:16`) — **missing `--dangerously-skip-permissions` and `--ide`.**

**Fix — derive, don't hardcode (so they can never drift):** make the resume base **inherit the
spawn base** rather than restating flags:
```
RESUME_BASE = process.env.TOWER_RESUME_CMD || `${DEFAULT_CMD} --resume`
```
Resume then becomes `claude --dangerously-skip-permissions --ide --resume <tid>` + (withFleetConfig
+ add-dir, already applied in `spawnSession`). **Any flag added to `CMD`/`DEFAULT_CMD` later flows
to resume automatically** — single source of truth, no per-flag list to maintain. The
`TOWER_RESUME_CMD` env override is preserved (tests substitute a deterministic resume command).
**Refinement:** prefer the session's **own persisted `cmd`** as the base when set (honors a
per-project `cmd` override), falling back to `DEFAULT_CMD` — so reopen mirrors how that specific
session was originally spawned.

**Acceptance:** reopen a dormant session → its launch argv equals the fresh-spawn argv except for
the added `--resume <tid>` (assert in an e2e).

### 2c. Two-phase AI naming `[M]`

- **First name (immediate):** server heuristic (`nameFromTranscript`) fires on the **first
  `UserPromptSubmit`** instead of the first `Stop` — so a useful label appears right away
  (`name_source:'auto'`).
- **Refined name (~3 turns):** a **standing instruction** tells the running agent, once it has
  done ~3 turns, to call the existing **`rename` MCP tool** with a concise descriptive title **iff
  the current name is still `auto`**. This is **agent-driven, no API key** — it mirrors how
  `remember` works, and matches "rename again once it understands more about what this session is
  about". Never overwrites a `manual` name. (A small `_renameTurns` counter gates the one-shot.)

### 2d. Feature folders: per-project spawn + cross-repo add-dir `[M]` (#2)

A feature's repos are its `pinnedProjects[]` (§9a). Two coupled behaviors:
- **Per-project spawn (no folder prompt).** The session column's per-group **`+ session`** (§5a)
  spawns with **that project as cwd** — one click, zero prompt. The header-level `+` defaults to
  the **most-recently-used** project; the picker appears only when the feature has **0** repos.
  Removes the "asked every time" friction (#2).
- **All feature repos as `--add-dir` (new requirement).** Regardless of which project a session's
  cwd is, **every project attached to the feature is wired into that session via `--add-dir`**
  (cwd = the project it was spawned under; the rest = add-dirs). So any session can read/edit any
  of the feature's repos. Persisted on the session's `added_dirs[]` and applied at `pty.spawn`.
- **Propagation.** Attaching/detaching a repo on the feature updates its sessions' add-dirs — live
  sessions via the existing add-dir flow, dormant ones on next open; new sessions get the current
  set at spawn.

### 2e. Manual status override — state-gated `[M]` (new)

Beyond the derived model (§2a), you can **manually set a session's status** from its context menu —
but only the **soft, intent-based** transitions, and **never while `working`** (Claude is
mid-response; status is locked). You triage *your* intent; you don't fake Claude's objective state.

**Principle — objective vs intent states:**
- **Objective (not manually settable):** `working` (Claude actually generating), `new`
  (never-submitted), `inactive`/`error` (no live PTY). A manual value here would just desync and be
  overwritten by the next signal. You reach these via real events / lifecycle actions, not a status
  pick.
- **Intent (manually settable):** `needs-you` ("flag this for me / remind me") and `idle`
  ("I've handled this"). The only pair you freely toggle — and only when live & not working.

**Semantics:**
- A manual choice is a **sticky `statusOverride`** that wins over the soft derivation
  (new/needs-you/idle) but **not** over the hard objective states. It's cleared by the next
  `UserPromptSubmit` (→working) or PTY exit (→inactive/error).
- **Server enforces the lock:** the manual status route **rejects any change while `working`**
  (the UI also hides/disables the options).

**State-gated menu (only valid options shown for the current status):**

| Current | Status options offered | Lifecycle actions |
|---|---|---|
| **working** | *(none — locked while Claude responds)* | Interrupt (Esc) |
| **needs-you** | Mark handled → **idle** | Close → inactive |
| **idle** | Flag for me → **needs-you** | Close → inactive |
| **new** | Mark seen → **idle** · Flag for me → **needs-you** | Close → inactive |
| **inactive** | *(none — no live PTY)* | **Reopen** → new · Archive |
| **error** | *(none)* | **Restart** → new · Dismiss → inactive |

Surfaces: the session-row context menu (§5e) and the Inbox triage. Home-dashboard counts reflect an
override immediately (it feeds the same derivation). Consistent with §2a's needs-you exit set —
this generalizes it to a full state-gated menu with the reverse (idle/new → needs-you) added.

**Complete transition map (auto = system event · man = manual override):**

| From → To | Trigger | Kind |
|---|---|---|
| inactive → new | open / reopen (spawn PTY) | man |
| new → working | first `UserPromptSubmit` | auto |
| working → needs-you | `Stop` **or** `Notification` | auto |
| needs-you → working | reply (`UserPromptSubmit`) | auto |
| working → idle | turn quiet > `IDLE_MS`, no clean Stop (hung / non-Claude CLI) | auto |
| idle → needs-you | late `Stop`/`Notification` (background task finishes) | auto |
| idle → working | submit (`UserPromptSubmit`) | auto |
| needs-you → idle | "mark handled / dismiss" | man |
| idle → needs-you | "flag for me / remind me" | man |
| new → idle | "mark seen" | man |
| new → needs-you | "flag for me" | man |
| new / needs-you / idle → inactive | Close | man |
| any live → error | PTY crash (non-clean exit) | auto |
| any live → inactive | server restart (PTYs die → rehydrate dormant) | auto |
| error → new | Restart | man |
| error → inactive | "Dismiss" (acknowledge crash) | man |
| working → (stays) | Interrupt = Esc only; no status set while responding | — |

**Invariants:** `working` is only ever *entered* by `UserPromptSubmit` and only *leaves* to
needs-you/idle/error (never a manual state); `new` never auto-decays (leaves via submit or a manual
mark); manual moves touch only `needs-you ↔ idle` (+ `new →` those), and are rejected while
`working`.

## §3 — Quick-win bug batch + cost removal `[S×N]`

Independent, small, high-satisfaction. Each is a contained fix; can ship as one PR.

### 3a. Vault MD preview link crash `[S]` 🐛 *(confirmed, root-caused)*

"Cannot read properties of null (reading '1')" when clicking a `[[wikilink]]` in a rendered note
(pending.md notes are link-heavy, hence the report). **Root cause:** `VaultPage.tsx:772`
`a.onclick = () => onLink(m![1].trim())` — the click closure captures the **loop variable `m`**,
which is `null` after the `while ((m = re.exec(text)) !== null)` loop exits. **Fix:** capture the
group in a block-scoped const inside the loop (`const target = m[1]; a.onclick = () =>
onLink(target.trim())`). (Note: `parseFrontmatter` nearby is *already* null-safe — not the bug.)

### 3b. Vault folder click doesn't clear the content pane `[S]` 🐛

`VaultPage.tsx:299` `onOpen` early-returns for non-file nodes, so selecting a **folder** leaves the
previously-opened **file** still rendered on the right. **Fix:** on folder/dir select, clear the
selected-file + content state so the content pane empties (#23).

### 3c. Vault shows raw session UUIDs `[S]` 🐛/💡

`sessions/<uuid>/` folders render the raw UUID; no name resolution (#29). **Fix:** resolve
UUID→session-name via `web.json` (the tree already does this for project psegs in
`SessionTree.tsx:114`). Show the friendly name, keep the UUID as a subtitle/tooltip for
disambiguation.

### 3d. Cost removal `[S]` 💡 (#19)

Strip all cost UI; **keep the backend plumbing dormant** ("come back to it later"). Remove/​hide:
- `web/src/components/tabs/CostTab.tsx` (and its panel tab)
- `HomePage.tsx` "cost / project" tile (`home-tile-cost`, the bar chart + `costByProject` fetch)
- `ProjectsPage.tsx` per-session + aggregate cost (`costUsd()`, the `# cost` section)
- `FeatureBoard.tsx` per-session cost on cards
Leave `/api/sessions/:id/cost`, `lib/cost.js`, `priceTable.js`, and the `cost` field on
`SessionSummary` in place (unused). Pure deletion in the view layer; low risk.

## §4 — Artifacts `[M]`

**Items:** restart rehydration (#11), HTML-preview assets (#4), board panel + feature
aggregation (#15/#16), projects list-vs-gallery (#18).

### 4a. Artifacts not linked after server restart `[M]` 🐛 *(invariant + repro-first)*

**What the code says:** the right panel fetches `GET /api/artifacts?session=<id>`, which filters
`web.json.artifacts{}` by `refs.includes(session)` (`serve.js`). Boot's `rebuildWebIndex()` *does*
walk the promoted store via `indexArtifactStore` (`webindex.js:59`), copying `refs`, `createdBy`,
and `features` from each `vault/artifacts/<id>/meta.json`. So **promoted artifacts with intact
meta.json should rehydrate and show after restart** — the on-paper path is sound.

**Therefore the bug is a runtime linkage break**, and the plan must **repro first**
(systematic-debugging) to confirm which of:
1. **Staging-not-promoted:** content created/shown but the `POST /api/artifacts` promotion never
   ran (or failed), so only a staging bundle exists under `sessions/<id>/artifacts/` — which boot
   does **not** scan. *(Most likely.)*
2. **Session-id instability on reopen:** if reopening a dormant session yields a different
   registry id than `createdBy`, the `refs` filter misses. (CLAUDE.md says id is preserved via
   `web.json`; verify it actually is.)
3. **Client fetch:** the tab doesn't re-fetch for the reopened session. (Code shows it keys on
   `sessionId` — verify.)

**Invariant to enforce + acceptance test:** *create an artifact → restart the server → reopen the
session → the artifact appears in the right panel.* Whichever link is broken, the fix makes
promotion durable and the rehydration deterministic. Add an e2e covering this exact round-trip.

### 4b. HTML preview not loading CSS/assets `[M]` 🐛 *(repro-first)*

**Diagnosis:** the viewer renders HTML in an `<iframe src="/api/artifacts/file/<id>/<entry>">`
with **no `sandbox`** (`ArtifactViewer.tsx:155`), and the file route serves nested entries
(`serve.js`). So **co-located relative assets** (`href="style.css"`, `src="assets/x.png"`)
**already resolve correctly**. CSS/asset failures come from the **bundle/authoring side**:
- **(a) Assets not co-located** — the agent wrote `index.html` referencing files that were never
  staged into the bundle, so `promoteBundle` never moved them → 404. *(Most likely.)*
- **(b) Root-relative refs** — `<link href="/style.css">` resolves to the server root, not the
  artifact dir → 404.
- **(c) External/CDN refs** — fine online, blank offline (out of scope).

**Fix design:** (1) the artifact-authoring skill/hook must stage the **whole referenced asset
set** alongside the entry (co-locate); (2) inject a `<base href="/api/artifacts/file/<id>/">` into
served HTML **and** rewrite leading-slash local refs (`/x` → `x`) as a safety net for case (b);
(3) prove it with a **multi-file repro artifact** (index.html + style.css + an image) through
register → restart → preview. Needs the repro to confirm (a) vs (b) dominates.

### 4c. Feature board panel + feature aggregation `[M]` 🐛/💡 (#15 + #16)

**Reality:** the right `TabbedPanel` is *always* mounted (the board is an overlay that doesn't
cover it); the board has its **own** internal Artifacts/Memory tiles. So "board doesn't show the
panel" means those **internal tiles read empty** — downstream of 4a (artifact rehydration) and the
memory fetch. **Design:**
- Make the board's tiles the authoritative **feature-scoped aggregation**: artifacts via
  `m.artifacts[*].features.includes(fid)` (the `features[]` field already exists — more correct
  than the current per-session union, and catches borrowed/feature-tagged artifacts); notes/memory
  via the existing `/api/memory/feature/log?key=<fid>`.
- Add the missing **"all notes across sessions for this feature"** tile (feature-scope notes are
  already at `memory/feature/<fid>/`).
- When the board is open, the **global right panel switches to the same feature-scoped view** (not
  a stale session panel), so the panel is never contextless on the board.
- Most of this lights up once **4a** is fixed.

### 4d. Consistent artifact tiles on the projects page `[S]` 💡 (#18)

Today the projects artifacts tile is a flat **pill list** (`ProjectsPage.tsx:275`), inconsistent
with the Gallery's thumbnail cards (the #18 wording conflates the two). **Resolution
(assumption — flag if wrong):** unify on **thumbnail card tiles** (the Gallery card, degrading to
a type-badge card when no thumb) **everywhere artifacts are listed** — projects page, feature
board, and optionally the session panel — so artifacts look the same wherever they appear.

### 4e. Live-server detection & preview (localhost URLs) `[M]` 🐛 *(new — root-caused)*

The plumbing all exists and works: `registry.ts:25` sniffs `http(s)://(localhost|127.0.0.1):PORT`
from PTY output → broadcasts `port-detected`; `Terminals.tsx` shows an "open as artifact" chip →
`POST /api/artifacts/url` registers a live `url` artifact rendered through the `/api/live/<port>`
reverse proxy with a LIVE badge. **What's broken is the *surfacing*, not the proxy:**
- **The signal is transient + lossy.** `port-detected` is a live frame that's **only handled for
  the active session** (`Terminals.tsx:24`), **not replayed on attach**, **not persisted**, and
  the server dedupes via `_seenPorts`. So a **page reload / session switch / background session**
  loses the chip **permanently** (event already fired, client missed it, never re-fires). *This is
  the main "it doesn't work".*
- **Detection edges.** The scan runs on **each raw `data` chunk in isolation**, so a URL split
  across two PTY reads is missed; `0.0.0.0` isn't matched.
- **Manual + easy to miss.** It requires clicking the chip; the user expects it to just open.

**Fix:**
1. **Durable detection state.** Persist detected live ports on the session and include them in
   `summarize()`, so the chip / live pane **re-appears on reload/attach** for *any* session (not
   just active). Scan an **ANSI-stripped sliding tail** of the buffer (catches chunk-split / colored
   URLs); add `0.0.0.0`.
2. **Auto-open (gated by the existing `liveServer` setting).** When **on**, auto-register the live
   url artifact and **surface it** in the **Artifacts panel** *and* a dedicated **"Live" pane/tab**
   ("Live server :PORT" — the proxied iframe). When off, show the (now-durable) chip.
3. **Clickable terminal URLs.** Add the **xterm web-links addon** so any URL in the terminal is
   clickable — a `localhost` link opens the **live preview pane** (through the proxy); external URLs
   open normally.

**Acceptance:** start a Vite-style dev server in a session → reload the page → the live preview is
still offered/open; clicking the URL in the terminal opens the live pane.

## §5 — Navigation & shell IA `[L]`

**Items:** top-bar/rail split (#27 + #13), hover-expand animation (#3 + #8), star sessions (#14),
fuzzy search (#28), context menus (#25).

### 5a. The IA restructure — top bar + avatar rail + session column `[L]` (chosen layout)

```
TOP BAR: ◆Tower  [Home][Projects][Gallery][Memory][Vault][Ops] ···· ⌕ search ⌘K  📥Inbox(3)  ⚙
┌────┬──────────────┬───────────────────────┬─────────┐
│⦿Au │ ▸ auth-login ●│                       │Artifacts│
│⦿Pa │   auth-oauth ◍│      TERMINAL         │  Notes  │
│⦿Da │   ★ pinned-3  │      or BOARD         │  Memory │
│ +  │   new-sess ◌  │                       │         │
└────┴──────────────┴───────────────────────┴─────────┘
```

- **Top bar** (new, design-locked): **left** = brand + the **6 global views as labeled pills**
  (Home · Projects · Gallery · Memory · Vault · Ops) using a **real line-icon set**
  (lucide/phosphor — replaces today's cryptic unicode glyphs), with a **filled-pill active state**
  (accent gradient + glow). **Right** = utilities: a **visible search pill** (with a `⌘K` hint,
  opens the fuzzy palette §5d) · **Inbox** · **settings ⚙**. These move out of the rail.
- **Inbox is pulled OUT of the main nav to the right** as a notifications surface — a **red-tinted
  pill with a needs-you count** that **auto-highlights when count > 0** and sits calm grey at zero.
  **Search is right-aligned** (in the utilities cluster), *not* centered — this supersedes the
  earlier "centered search" note. Order: search → Inbox → settings.
- **Left rail** (~52px) = **feature avatars only** + `+` (new feature) at the bottom. Status dot
  per avatar (worst-of its sessions, new 6-state palette from §2a).
- **Session column** (adjacent) — the chosen **project-grouped** layout (mock B refined): a
  `★ Starred` cluster pinned on top, then **collapsible project groups**, each group ending in a
  **`+ session`** that spawns a session with *that project* as cwd (one click, no folder prompt —
  §2d). 6-state status dots (§2a / §6c palette), star toggle (5c), drag-reorder, **dormant rows
  shown dimmed inline**. The hated **"session / board" buttons are removed**. The header `+`
  defaults to the most-recent project; `⌕` filters within the feature.
- **Selection model replaces the toggle:** App state is `selection = {kind:'feature'|'session',
  id}`. Selecting a **feature avatar → opens its board** in the main area; selecting a **session
  row → opens that terminal**. The board is simply "a feature is selected, no specific session" —
  not a mode button.
- **Board entry points (the old "board" button is REMOVED).** The dedicated `session / board`
  toggle that used to live in the left panel is gone. The board is reached by: (1) clicking a
  feature **avatar** in the rail (lands on its board by default); (2) clicking the
  **feature-name header** at the top of the session column — this is the persistent
  **"return to board"** link once you've drilled into a session; (3) the **breadcrumb's feature
  segment** in the top bar. Drilling into a session never loses the board — clicking the feature
  name brings it back.

```
┌─ Auth ───────── + ⌕ ─┐   ← click "Auth" (the feature-name header) = open the BOARD
│ ★ oauth-flow ●        │
│ ▾ web-app             │
│   ◍ login-form        │   ← click a session row = open its TERMINAL
│   + session           │
└───────────────────────┘
feature name / avatar = board   ·   session row = terminal   (no separate board button)
```
- **Invariants preserved:** global views + the board still render as **overlays** over the
  always-mounted Terminals + right panel, so terminals are never disposed (attach-once replay
  intact). When a feature/board is selected, the right panel shows the **feature-scoped**
  Artifacts/Notes/Memory (ties to §4c).

### 5b. Rail hover-expand: animate, don't pop a second strip `[M]` (#3 + #8)

Today hover instantly renders a **second 200px overlay strip** (`left-[52px]`), no delay, no
motion — and the `railHoverExpand` setting only toggles its existence (hence "settings not
working": there was no *experience* to control). **Redesign:**
- On **hover-intent** (default **~400ms**, *not* 3s — 3s reads as broken; intent-delay is the
  standard), the rail **animates its width open** so each avatar's **label slides in parallel to
  the icon** (one row: `⦿ Auth`), via a CSS width+opacity transition (~160ms ease). Leaving
  collapses it back.
- **Settings actually govern it:** `railHoverExpand` (enable), new `railHoverDelayMs` (default
  400), `railExpandPinned` (persist open — the existing pin). Wire all three to the behavior.

### 5c. Star / pin sessions `[M]` (#14)

- New `starred: boolean` on session meta (persisted to `meta.json` + surfaced in `web.json` +
  `summarize()`).
- Toggle via a **star icon on the session row** and the row **context menu** (5e).
- Starred sessions **float to a `★ Starred` cluster at the top** of the session column, above the
  project groups, so they're always one glance away.

### 5d. Fuzzy search across everything `[M]` (#28)

The centered top-bar input (and ⌘K, same backend) becomes a **fuzzy search over all entities and
text**:
- **Coverage:** feature names, session names, project names, **artifact titles/slugs**, and
  **note/memory bodies** (today ⌘K covers only entity titles).
- **Backend:** a new `GET /api/search?q=` that fuzzy-matches (reuse `fuzzyScore`) across the
  `web.json` entity maps **plus a note/artifact text index** built on boot and updated
  incrementally (notes live under `memory/**`; artifact titles in `web.json.artifacts`). Returns
  ranked, type-tagged results.
- **Routing:** result → open feature / activate session / open project / open artifact drawer /
  open the note in the Vault. ⌘K stays the keyboard entry into the same endpoint.

### 5e. Context menus on every entity surface `[M]` (#25)

Today: feature avatar, session row, vault folder/file, project card. **Standardize the existing
`<ContextMenu>`** with a consistent per-type action vocabulary and add it where it's missing:
- **Artifact tile/card** — open · open-in-main · copy link · delete.
- **Note / memory entry** — open · edit · archive · supersede.
- **Board tiles** & **Home dashboard session cards** — open · star · close.
- **Breadcrumb segments** — jump to feature / project.
- **Feature avatar** — rename · add repo · **archive feature** (§9) · star.
Define the vocabulary once so every surface feels the same.

### 5f. Session-page panel ⇄ terminal layout `[M]` (new — bug + suggestion)

**5f-i. Bug — terminal doesn't reflow when the right panel collapses** 🐛 *(root-caused).*
The terminal only `fit()`s on activation, `window.resize`, and **splitter drags** (which dispatch a
synthetic resize, `App.tsx:404` → `Terminal.tsx:118`). Collapsing the right panel
(`App.tsx:534`) just flips `panelCollapsed` → the container widens but **no resize is dispatched**,
so the terminal doesn't reflow to full width until you jiggle the *left* splitter. (The
programmatic expand-panel bus, `App.tsx:270`, has the same gap.) **Fix:** attach a
**`ResizeObserver` on the terminal host** (rAF-debounced) that runs `fit()` + the resize-nudge on
**any** width change — kills the whole "forgot to nudge" class. Keep the window/activation nudges
as belt-and-suspenders.

**5f-ii. Push-then-overlay** (the suggestion). As the right panel widens it pushes/shrinks the
terminal **only until a min terminal width**; past that the **terminal width stays constant** and
the panel **slides on top** of it as a **mild-glass overlay** (§6 overlay tokens, drop shadow at
the seam). The terminal stays **live beneath** (no scrim) — you just see less of it. Below the
floor the panel is a normal flex sibling; at/above it, it switches to a right-anchored
`position:absolute` overlay.

**5f-iii. Configurable min + on-page lock.**
- **Min terminal width** = a **Settings value** (default ~60 cols) — the automatic floor below
  which the terminal never shrinks (panel overlays past it), even unlocked. Plus a "panel overlays
  past min" toggle.
- **Corner lock (placement C, chosen):** a small **lock at the terminal's top-right** with a live
  **column readout** (`120c 🔒`), subtle at rest, brightens on hover. **Unlocked (🔓)** → push
  down to the configured min, then overlay. **Locked (🔒)** → pin the terminal at its *current*
  width and overlay immediately. Toggling pins/unpins; the pinned width persists (localStorage
  layout keys).

## §6 — Theming: Aurora Solid + token-driven theme system `[M]` (#17, #26)

**Chosen theme: Aurora Solid + mild glass.** Visual source of truth:
`docs/superpowers/design-refs/2026-06-14-aurora-solid-theme.html` (16-surface mockup); the
calm alternate is `…-alt-themes-slate-pro.html`. Built **token-driven from day one** so themes
swap from the Settings page — we ship **one** theme now but the system is multi-theme-ready.

### 6a. Theme architecture (multi-theme from the start)
- **Every visual value is a CSS custom property** (design token) — colors, surfaces, text ramp,
  accent, status palette, elevation/shadow steps, glass (overlay bg + blur), motion durations.
- **A theme = one token set**, declared under `:root[data-theme="aurora-solid"]` (and
  `[data-theme="slate-pro"]`, …). **Switching = set `data-theme` on `<html>`** → variables
  re-point → **zero component edits**.
- **Tailwind maps semantic names → vars** (`bg-0/1/2`, `surface`, `border`, `text-1/2/3`,
  `accent`, `status-*`) backed by `var(--…)`, so existing utility classes resolve per-theme.
- **Settings switcher:** a persisted `theme` setting on the main Settings page (settings.json +
  localStorage), defaulting to `aurora-solid`. **Adding a theme = author a token set**, nothing
  else. `slate-pro` is registered as the calm alternate (authored from its ref).
- The **glass discipline is itself a token** (`--overlay-bg`, `--overlay-blur`) so a theme can opt
  out of glass (e.g. `slate-pro` → opaque overlays, `--overlay-blur:0`).

### 6b. Aurora Solid token set (concrete)
- **Accent** `#8a9bff`, glow `0 0 13px rgba(138,155,255,.6)`. **Backdrop**
  `linear-gradient(150deg,#120e30,#0c1736 55%,#0b2030)`.
- **Surfaces (solid):** rail/column/panel `#141833`; card `#171b3a`; border `#2a3056`; hairline
  `rgba(255,255,255,.10)`. **Terminal/dense well** `#070b16` (always solid).
- **Text ramp:** `#e9ecff` / `#aab0d8` / `#868cba`.
- **Active row:** `linear-gradient(90deg,rgba(138,155,255,.20),rgba(90,214,255,.05))` + inset 3px
  accent bar. **Primary button:** `linear-gradient(135deg,#8a9bff,#5ad6ff)`, fg `#0c1030`, + glow.

### 6c. Surfaces, glass & motion rules
- **Solid chrome + content** (rail, column, panels, cards, viewers, terminal) — crisp, fast.
- **Mild glass ONLY on floating layers:** top bar (`rgba(20,24,52,.82)`, blur 6px — barely),
  drawers/modals/⌘K-palette/context-menu/toast/rail-hover (`~rgba(20,24,54,.74–.82)`, blur
  8–11px). Scrim `rgba(8,6,26,.46)` + blur 3px. **Never** glass behind text-dense content.
- **Elevation steps:** card `0 8px 22px rgba(6,4,24,.45)` → overlay deeper → modal
  `0 24px 60px`. Cards lift on hover (`translate-y` + shadow + accent-tinted border).
- **Motion grammar:** modal scale+fade (95→100%, ~150ms), drawer slide (~160ms), panel fade — one
  shared set.

### 6d. Status palette (6-state, §2a) with glow
needs-you `#ff6196` · working `#5ad6ff` (pulse) · new `#73ffc6` · idle `rgba(220,224,255,.40)` ·
error `#ff9b5a` · inactive `rgba(150,160,200,.32)`. Dots carry an `0 0 8px <color>` glow
(needs-you/working/new/error); idle/inactive are flat. Distinct + legible; needs-you ≠ error.

### 6e. Guardrails
- **`prefers-reduced-motion`** → disable scale/slide and the working-dot pulse (instant).
- **Contrast:** text-on-surface tuned ≥ WCAG AA for body; verify text contrast **on the glass
  overlays** specifically (translucency is where it slips).
- **`backdrop-filter` perf:** glass only on the few floating layers (never the always-mounted
  terminals or many simultaneous panels); solid fallback when unsupported + a "reduce
  transparency" setting.
- It's a **restyle of existing components** (no new layouts — those are §5): diffs in
  tokens + className passes; **testids unchanged**; must not break attach-once or the
  hidden-visibility terminal trick.

## §7 — Memory routing & self-awareness `[M]`

**Items:** routing prompts (#20), session self-awareness (#32), ops observability (#30). (Feature
memory *display* is §4c.)

### 7a. Memory-routing prompt rework `[M]` (#20)
Rewrite the SessionStart **PREAMBLE** (`lib/vault/context.js:39`) **and** `commands/remember.md`
so they're crisp and **mutually consistent** — today `remember.md` still references a **session
scope that no longer exists**. New guidance (one salient durable line per turn):
- **preferences** — true across *all* projects (working-style, conventions you always want).
  Usually surfaced via `propose_preference`, not written directly.
- **project** — facts true of the *whole repo*: architecture invariants, conventions, build/test
  commands, repo-wide gotchas. Reusable across every feature in that repo.
- **feature** — this work-thread's decisions, current state, what was tried and why.
- **Routing rule:** default to **feature**; choose **project** only when clearly repo-wide; **never
  write the same fact to both**. Skip ephemeral/transient facts (negative examples included).

### 7b. Session self-awareness primer `[M]` (#32)
Inject a concise SessionStart block so **every session knows about the Tower**: what it is (a vault
of features/projects with 3-layer running-log memory), and the MCP tools it can call —
`recall`, `list_siblings`, `remember`, `rename`, `open_picker`, `propose_preference`. Effect: any
session can answer *"what is this / what features exist / what can it do"* by **actually calling
`recall`/`list_siblings`**, not guessing. Names the `tower-*` tools (depends on §1). Gated by a
setting (like `perTurnCapture`); kept short for token budget.

### 7c. Ops observability + dead-op cleanup `[S]` (#30)
- Surface **why an op fired** on the Ops page: a per-op **trigger legend** (manual vs system) and
  a short *"fired because…"* note on each record (e.g. consolidate → *"scope `<key>` exceeded N
  live notes"*; rebuild-graph → *"vault idle ≥60s"*).
- **Remove the dead `rehome-memory` op** — registered (`handlers/semantic.js`) but **never
  enqueued**; its purpose (rehoming *session* memory on move) is obsolete post-flat-vault. Drop the
  registration + the `tower-rehome-memory` skill (one fewer skill to rename in §1).

> Trigger reference (current, for the legend): move/archive/rebuild-indexes/merge = manual;
> summarize = after a feature/project conflict resolve; consolidate = scope > N live notes
> (`consolidateThreshold`, default 40); reconcile = conflict resolved with AI flag; rebuild-graph =
> vault idle ~60s with no working sessions.

### 7d. Ops page: reliable command submission + view-only terminals `[S]` 🐛 *(new, root-caused)*
Two coupled bugs on the ops watch surface:
- **Op command lands in the input box, unsubmitted.** `rebuild-graph` (and the semantic ops) write
  the slash command **+ trailing `\r` in one shot, immediately after spawning the PTY**
  (`lib/rebuildGraph.js:75`, `lib/ops/handlers/semantic.js:38`). `\r` is the *correct* submit key,
  but it fires before Claude's TUI is ready, so the text sits in the input unsubmitted (exactly the
  report). **Fix:** decouple text from submit — **wait for the TUI to be ready** (poll the session
  output buffer for the input prompt, or a bounded readiness delay), write the prompt, then send
  `\r` as a **separate, slightly-delayed** write so it registers as a discrete submit. Apply to
  **all** op handlers, not just rebuild-graph.
- **Ops terminals must be view-only.** `OpsWatchTerminals` reuses the interactive `<Terminal>`,
  which wires `onData`/paste/keys → `input` (`Terminal.tsx:105`), so you can type into an ops PTY.
  **Fix:** a **`readOnly` prop** on `<Terminal>` — set `term.options.disableStdin`, skip the
  input/paste/key→`input` wiring, keep output + resize. `OpsWatchTerminals` renders
  `<Terminal readOnly />`. You observe ops, never drive them. (This is also why the submit fix
  matters: with input disabled, the server is the only thing that can submit.)

## §8 — Vault page UX & hygiene `[M]`

**Items:** hide plumbing files (#5), JSON editor (#31), clear-the-vault (#7/#22). *(The vault bug
fixes #6 MD-crash, #23 folder-clears-editor, #29 UUID→name live in §3.)*

### 8a. Hide plumbing files from the vault tree `[S]` (#5)
`pending.md` is the per-session **delta inbox** — written when a peer's memory delta fans in (so in
practice almost every session has one; it's normal, not a bug). It's just **noise** in the tree.
**Fix:** hide system/plumbing files (`pending.md`, stray `*.tmp`) by default, with a **"show
system files"** toggle to reveal them, and a tooltip explaining `pending.md` when shown.

### 8b. JSON-aware editor `[M]` (#31)
Replace the raw `<textarea>` for `.json` (`VaultPage.tsx` TEXT_EXT path) with a JSON editor:
- syntax highlight, **validate-on-save** (parse → surface error, block a corrupt write),
- a **format / pretty-print** action, and a **tree ⇄ raw** toggle.
- Lib choice (CodeMirror json mode vs a minimal highlighter) deferred to the plan; keep it light.

### 8c. Clear-vault / delete-all danger zone `[S]` (#7/#22)
No bulk delete exists today. Add **Settings → Danger Zone**, behind a **type-to-confirm** modal:
- *Delete all sessions* → new `DELETE /api/sessions` (kills PTYs + removes session dirs).
- *Clear entire vault (fresh start)* → new `POST /api/vault/clear` (wipes to empty, restamps an
  empty `web.json`).
- **inv-9 exception (explicit):** invariant 9 ("never hard-delete") governs the **automated**
  memory/ops lifecycle, not a deliberate user reset. So **single-session delete stays archival**;
  only these explicit danger-zone actions hard-delete. (Rebrand already yields a fresh vault via
  the new path; this is the reusable reset without renaming.)

### 8d. Universal type-aware file viewer `[M]` (new — "show content no matter the file type")
The vault viewer must render **every** file by extension, not just md/json/text. A
**renderer registry keyed by extension** drives the right pane:
- **md** → rendered markdown (existing `renderMarkdown` + `[[wikilinks]]`)
- **json** → the JSON editor (§8b: highlight · validate · format · tree⇄raw)
- **images** (png/jpg/gif/webp/avif) → `<img>`; **svg** → sanitized inline render + source toggle
- **html** → sandboxed iframe preview + source toggle
- **pdf** → embedded viewer
- **csv/tsv** → table view
- **code** (ts/js/py/sh/css/yaml/toml/…) → syntax-highlighted view (+ inline edit)
- **binary / unknown** → metadata + raw/hex peek + **download**
- **Dependencies:** *adding UI packages is explicitly sanctioned* (syntax highlighter, PDF viewer,
  CSV parser, etc.). Keep them **lazy-loaded** by type so the base bundle stays lean, and **degrade
  to download** when a renderer is missing. Every file is viewable; nothing is a dead end.

### 8e. Page layout (chosen): scope rail → adaptive tree → universal viewer `[M]`
The vault page becomes a **three-pane scope browser** (mock B, refined) — replacing today's
tree+content two-pane:
- **Scope rail** (far left): `Sessions · Features · Memory · Projects · Preferences · Archived`.
  Picks what the middle pane shows; abstracts the flat on-disk vault into meaning.
- **Adaptive tree** (middle): the selected scope's entries with **readable names** (no UUIDs — §3c)
  and **plumbing hidden** (§8a). **Flat when entries are shallow, an expandable tree when they
  nest** — a session's `artifacts/<slug>/…`, a feature's `memory/` + `_archive/`. One pane handles
  both; a `⌕` filters within the scope.
- **Universal viewer** (right): the §8d type-aware renderer/editor for the selected file; folder
  selection clears it (§3b).
This frames the §3b / §3c / §8a / §8b / §8d behaviors inside one coherent layout.

### 8f. File-type & folder icons (VS Code-style) `[S]`
Every row in the adaptive tree (and any file list) gets a **per-type icon on the left**, like a
VS Code icon theme:
- **Folders** — a distinct folder icon with **open/closed** states; optional special icons for
  known dirs (`artifacts/`, `memory/`, `_archive/`).
- **Files** — a **per-extension icon** (ts · js · json · md · html · css · png · svg · pdf · csv · …),
  from a VS Code-style icon set (e.g. `material-icon-theme` / `seti` / `react-file-icon` — adding
  the package is sanctioned, §8d), with a generic glyph fallback for unknown types.
Applied **consistently anywhere files appear** (vault tree, artifact bundles), so the vault reads
like a familiar file explorer.

## §9 — Projects & features management `[M]`

**Items:** "add repo as a project" (#10), archive a feature (#12).

### 9a. Add a repo as a first-class project `[M]` (#10) — *local path registration*
Clarify the model: **a Project ≡ a repo (a local path)**, registered once and **reusable across
features** (today "add repo" is feature-scoped via `pinnedProjects`, and the vocabulary is
muddled). **Design:**
- A first-class **"Add repo"** action on the **Projects page** (and the top bar): pick/enter an
  existing **local repo path** → `trackProject(path)` registers it (projects.json), it appears on
  the Projects page, and it can be **attached to any feature**.
- A feature's `pinnedProjects` is reframed in the UI as **"repos attached to this feature."**
- **No git clone / remote** (chosen) — local-path registration only; no creds/progress/error UI.

### 9b. Archive a feature (there is no delete) `[M]` (#12)
**Nothing is destroyed** — "removing" a feature **archives** it:
- **Feature avatar → "Archive feature"** (context menu, §5e), behind a confirm. It leaves the
  active rail and appears on an **Archived view** (low-frequency entry — top-bar overflow or a
  Features/Projects filter; placement is a minor UI detail).
- **Sessions stay attached to the feature** — their `feature` field is **unchanged** (NOT
  reassigned to Unfiled). You can still open the archived feature and its sessions; **un-archive**
  restores it to the rail.
- **Everything feature-owned *except artifacts* moves into a flat `archived/` area** of the vault:
  the feature's `meta.json` + `digest.md` and its feature-memory notes
  (`memory/feature/<fid>/`) move under **`archived/<fid>/`** — one dir per archived feature,
  flattest option. **Artifacts are NOT moved** (first-class, id-keyed, possibly shared). Session
  dirs stay put in `sessions/<id>/`.
- `web.json` marks the feature `archived:true` (+ `archivedAt`); active views filter it out, the
  Archived view lists it; un-archive moves the bundle back and clears the flag.
- Reuses/extends the existing archive machinery (the `merge` op already archives a feature dir);
  inv-9 holds trivially.

```
vault/archived/<fid>/
    meta.json     (feature meta + archived:true, archivedAt)
    digest.md
    memory/       (feature notes moved from memory/feature/<fid>/)
```

---

## Resolved review-gate items

- **#9 "on the main session page, …"** — **dropped** by the user (intentionally left out).
- **§4d** consistent thumbnail artifact tiles everywhere — **confirmed**.
- **§7c** remove the dead `rehome-memory` op — **confirmed**.
- **§9b** — **corrected**: not "delete" but **archive** (sessions stay attached, flat
  `archived/<fid>/`, artifacts not moved, nothing destroyed).

## Open design items
- ✅ **§6 theme — LOCKED: Aurora Solid + mild glass**, token-driven multi-theme system (ships
  Aurora Solid; Slate Pro registered as the calm alternate). Refs in `design-refs/`.
- ✅ **Top-bar nav icon treatment (§5a) — LOCKED:** 6 labeled view-pills (real line-icons,
  filled-pill active) on the left; search → Inbox (auto-highlight count pill) → settings on the
  right; Inbox out of the main nav.

## Resolved: feature execution model
- **add-dir, NOT symlink-folder (§2d locked).** Keep cwd = a real repo + `--add-dir` for the
  feature's other repos — *not* a per-feature vault folder of symlinks. Rationale: cwd stays a real
  git/buildable repo, transcripts stay linked to real repo paths, and we avoid the
  ripgrep-no-follow / non-buildable-cwd / vault-coupling pitfalls. The "unified feature workspace"
  feeling is delivered as a **UI-level aggregated tree** across the feature's repos, not on disk.
