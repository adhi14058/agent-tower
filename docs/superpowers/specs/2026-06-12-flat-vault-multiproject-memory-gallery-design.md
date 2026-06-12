# Flat vault · multi-project features · running-log memory · artifact gallery

Date: 2026-06-12
Status: Draft v4 (design) — data model + memory + gallery + UI/UX (incl. per-page layouts) + theme +
session lifecycle/restore signed off. Implementation plans will live in `docs/superpowers/plans/`.

> This spec supersedes the *scope-encoded-in-path* vault from
> `2026-06-12-frontend-rewrite-and-agent-dashboard-design.md` (v3.3). It keeps that design's
> server-owned-PTY core and atomic-write/rebuildable-index discipline, but pivots the vault from
> **scope-in-path → scope-in-data** so a feature can span multiple projects, flattens the on-disk
> layout, promotes `manifest.json` to a headline derived `web.json`, turns memory into a per-turn
> running log injected into live sessions, adds a global artifact gallery, and **replaces the
> Phosphor theme with a new Slate theme (Appendix A).**

## 1. Context

The current app runs many Claude Code sessions in server-owned `node-pty` PTYs, exposed in a
React/Tailwind browser shell over one multiplexed WebSocket. PTYs are owned by the server (survive
refresh, run in background). The vault today is **nested and scope-encoded-in-path**:
`vault/projects/<p>/features/<f>/sessions/<id>/`. A session's `project`/`feature` are *not stored* —
they are the folder ancestors (`meta.js` deliberately omits them; `manifest.js#scopeOf` parses them
back out of the path; `rollup.js` and `.graphifyignore` assume the encoding). Memory is sparse
(agent-initiated `remember` + `/remember` only — invariant 8), injected once at `SessionStart` as
four stacked digests. Artifacts surface only in the per-session tab.

## 2. The ask

1. **A feature can contain multiple projects.** Features become the organizing unit; "project" stops
   being a feature's filesystem parent.
2. **Flatten the vault** (the deep nesting is backfiring): one folder each for sessions, features,
   memory, artifacts, shared assets, with a single headline `web.json` tracking everything.
3. **Better session identity:** every session starts named `<feature>-<index>` (not a bare UUID),
   with identity tracked in JSON.
4. **Memory as a running log:** drop session memory; after **every message** the agent appends a
   line to **feature** memory (or **project** memory for project-wide facts, omitting it from
   feature memory); when feature/project memory changes, the change is **injected into running
   sessions**.
5. **Per-layer indexes + a global artifact gallery:** redesign the per-level `index.html` (feature /
   project / root) and add one page showing **every artifact across every session** as a browsable
   thumbnail grid.

## 3. The pivot — scope-in-path → scope-in-data

The single architectural change underneath asks 1 + 2: a session's `project`/`feature` become
**fields** (in `meta.json` and the derived `web.json`), not folder ancestors. The vault flattens as
the physical consequence. A feature can span projects because "project" is now just a property of a
session, and a **feature is a first-class entity** owning a `projects[]` list.

**Precision:** invariant 3 ("one home per session") **survives** — every session still has exactly
one home folder (`sessions/<id>/`). What dissolves is the project→feature *nesting*, not session
identity. Invariant 12 ("derived/rebuildable index") **survives** — `web.json` is still rebuilt by
scanning disk, so disk stays the source of truth and a crash mid-write costs only un-acked in-flight
work.

## 4. Core concepts & invariants (delta from v3.3)

**Changed**
- **C1. Scope is data, not path.** `project`/`feature` live in `meta.json` + `web.json`, never in the
  folder hierarchy. The vault is flat (§5).
- **C2. `web.json` is the headline derived index** (successor to `manifest.json`). Rebuilt by a disk
  scan on boot and on demand (`rebuildWebIndex()`); discards stray `*.tmp`; reconciles orphans. It is
  a cache — *disk is truth* (invariant 12 held).
- **C3. Memory is a per-turn running log.** Invariant 8's "no automatic per-turn capture" is
  **deliberately overridden**: a standing instruction makes the agent call `remember` once per turn.
  Capture is still **in-agent, no API key, no `claude -p`** — the session's own Claude writes the
  salient line; the server never summarizes (invariant 8's no-key half is held).
- **C4. Session memory is removed.** Only `feature`, `project`, and `preferences` scopes exist.
- **C5. A feature is a first-class entity** with `{id, name, slug, projects[], nextIndex, created}`.

**Held (unchanged from v3.3)**
- Server-owned PTYs; killed only on explicit `DELETE` or own `onExit` (inv 1).
- One home per session; `add-dir` grants file access, never identity; cross-project ties are
  `[[links]]`, never symlinks (inv 3).
- Server is the sole mutator of structure (`web.json`, roll-up `index.html`, folder moves, backlinks,
  all `digest.md`); every structural write is atomic temp+rename; agents write prose content + their
  own artifact `index.html` only (inv 4, 12).
- Atomic notes are brand-new uniquely-named files; write path is server-serialized (inv 5).
- `recall` reads the vault subtree directly via the backlink index; digests are eventually-consistent
  (inv 6, 7).
- Conflict resolution is human-gated; nothing auto-applies; nothing is hard-deleted — superseded /
  consolidated notes are annotated/archived, never removed (inv 9).
- Ops are hybrid (server mechanical, agents semantic); local bus is `127.0.0.1` REST (inv 10, 11).
- Binds to `127.0.0.1`, unauthenticated, default `CMD` keeps `--dangerously-skip-permissions`.

## 5. Data model — one flat vault, scope as data

```
vault/
  web.json                 DERIVED index — rebuilt by scanning on boot (schemaVersion: 2)
  .graphifyignore          updated patterns for the flat layout
  features/<fid>/
    meta.json              { id, name, slug, projects[], nextIndex, created }
    digest.md              stamped `as of <time> · N notes`
  sessions/<id>/
    meta.json              { id, name, slug, feature, project (cwd), added_dirs[], tags[],
                             status, cost, transcriptId, shareMemory, created }
    artifacts/<slug>/<entry>   entry ∈ { index.html | *.md | *.json | *.svg | image }
                               (default index.html, self-contained) + thumb.png (cached preview)
  memory/
    feature/<fid>/<note>.md   + _archive/
    project/<pseg>/<note>.md   + _archive/
  preferences/<note>.md       + proposed/
  assets/                   shared / common assets, project-agnostic
```

- **Feature** (`features/<fid>/meta.json`): `fid` is a stable slug-derived id; `name` is the editable
  display label; `slug` is URL/link-stable; `projects[]` is the set of repo paths this feature
  touches (auto-derived from its sessions' cwds + `added_dirs`, pinnable by hand); `nextIndex` is the
  monotonic session counter (§6).
- **Session** (`sessions/<id>/meta.json`): `id` is the registry UUID (load-bearing — WS protocol,
  transcripts map, locks); `feature` is the `fid`; `project` is the session's cwd (its primary repo).
  No `name_source`/`project`/`feature` derived from path anymore — all explicit fields.
- **Project**: not a folder. A project = a repo path, keyed by a sanitized segment (`pseg`). Its
  identity exists only in `web.json.projects{}` (derived from sessions + `projects.json` tracking) and
  in `memory/project/<pseg>/`. Project-level memory is keyed by `pseg`.
- **`web.json`**: `{ schemaVersion, features{}, sessions{}, projects{}, artifacts{}, backlinks{},
  notes{} }`. Rebuilt by `rebuildWebIndex()` (walk the flat tree, register each meta/note/artifact,
  re-derive backlinks from `[[links]]`, discard `*.tmp`, drop orphans). Identical crash-safety to
  today's `manifest.json`.

**`lib/vault/*` rewrite scope.** The pivot is concentrated here and is substantial: `paths.js` +
`layout.js` (flat resolvers keyed by scope *fields*, not path segments), `manifest.js` → the web
index (rename + flat walk + project/feature registries), `meta.js` (scope stored as fields, feature
meta added), `context.js` + `digest.js` (three layers, no session layer), `notes.js` (scope keyed by
field), `rollup.js` (flat path parsing). `server/registry.ts`, `lib/projects.js#listFeatures`, and the
ops handlers that compute scope paths follow. All structural writes stay atomic.

## 6. Session management

- **Default name `<feature-slug>-<n>`**, where `n` is a **persisted monotonic counter**
  (`feature.nextIndex`, incremented on spawn) — so deleting a session never causes index reuse or
  collision (today's `n = count of live sessions` does). The UUID remains the internal registry key.
- **`slug`** is stored separately from `name`, so a manual rename never breaks links/URLs.
- **`name_source` lifecycle unchanged:** `default` (`<feature>-<n>`) → `auto` on first `Stop`
  (first-prompt heuristic) → `manual` (✎ / F2 / `/rename` / editing meta.json), never overwritten by
  the heuristic.

## 7. Memory — the running log

**Scopes:** `feature`, `project`, `preferences`. **Session memory is removed.**

**Capture (in-agent, no API key — invariant 8's no-key half held).** The `SessionStart` context block
includes a **standing per-turn instruction**: *"After each exchange, call `remember(scope, line)` once
with the single most salient durable fact from it. Use `scope:'project'` for facts true of the whole
repo (and do NOT also write them to feature); otherwise `scope:'feature'`. Skip turns with nothing
durable."* The session's own Claude does the summarizing inline — no `claude -p`, no extra model call.
(`/remember [scope?] [note?]` remains as the manual force.)

**Server side of a `remember` write** (`POST /api/memory`):
1. Write a brand-new atomic note into `memory/<scope>/<key>/<noteId>.md` (frontmatter
   title/summary truncated from the text — no model call; an agent-supplied title wins).
2. Rebuild that scope's `digest.md` mechanically (concatenate live notes' title+summary — free).
3. **Enqueue a delta** for every *other* running session in the same scope (same `feature` for a
   feature write; every session whose `project == pseg` for a project write), skipping the writer.

**Injection (next-turn, no stdin clobber).** The server appends each delta to a per-session
`pending/<sid>.md`. A new **`UserPromptSubmit` hook** reads and clears that file and prepends its
contents to the agent's context on its **next** prompt. A per-session **cursor** (last-delivered note
id) guarantees a session never re-sees its own writes or an already-delivered delta. *Honest
tradeoff: injection lands on the next turn, not mid-turn — true mid-turn injection isn't safe with a
PTY.*

**SessionStart context** = the standing capture instruction + **three** stacked freshness-stamped
digests in precedence order **preferences → project → feature** (no session layer), plus the
precedence preamble. Missing digest → layer omitted. Cross-project: if `shareMemory` is on and an
added dir maps to a tracked project, inject that project's digest too.

**Retention (keeps `recall` complete).** A per-turn log grows fast and a bounded `recall` would
silently drop the tail. A **`fleet-consolidate` op** fires when a scope exceeds **N notes**
(configurable): an agent merges/dedupes the log into the digest and **archives the originals to
`memory/<scope>/<key>/_archive/`** — never deletes (inv 9). The live set stays small enough for
`recall` to stay complete; archived notes stay out of the graph (`.graphifyignore`).

## 8. Indexes + global artifact gallery

- **Artifact model is multi-type (not HTML-only).** An artifact is `artifacts/<slug>/<entry>` where
  `entry` may be `index.html`, `*.md`, `*.json`, `*.svg`, or an image (default `index.html`). HTML
  artifacts come from `html-over-md` (+ the `*.html` `PostToolUse` backup signal); non-HTML artifacts
  come from an agent writing the file into `$FLEET_ARTIFACTS_DIR/<slug>/` and announcing it via
  `POST /api/artifacts` with the `entry` filename. **Indexing widens accordingly:** today
  `manifest.js`'s `ARTIFACT_RE` matches `…/artifacts/<slug>/index.html$` only — the web-index detector
  + the registration default must accept any supported `entry` and record its type. The pill viewer
  (§10) and the gallery render by that type.
- **Per-layer roll-ups (server-owned, inv 4).** `rollup.js`, rewritten for the flat layout, emits
  static `file://`-openable Phosphor-chrome `index.html` pages at **feature**, **project**, and
  **root** levels (left-nav tree + right `<iframe>`), now with counts / recency / grouping. All
  agent-derived text stays HTML-escaped (§Security). These + the bare root `index.html` stay in
  `.graphifyignore`.
- **Global Artifact Gallery (new in-app view).** A new global view in the avatar rail (alongside
  Home / Memory / Vault / Ops / Inbox): a **thumbnail grid of every artifact across every session**,
  backed by `web.json.artifacts{}`, with facets (project / feature / session / tag), title search,
  and an "open in session" jump. Replaces today's artifacts-only-in-the-session-tab limitation.
- **Thumbnails.** On `POST /api/artifacts`, the server renders the artifact **through the same
  type-aware rendering the pill viewer uses** (html → the page itself; md → rendered markdown;
  json/code → mono; svg/image → inline — non-HTML types wrapped in a minimal render page) **headless
  with Playwright** (already a dev dep) and caches a `thumb.png` beside it, served statically. One
  render per registration; the gallery serves the cached PNGs.

## 9. Migration

A one-time **migrator** (gated on `web.json.schemaVersion`) walks the current nested vault, derives
`{feature, project}` from the old folder ancestors into scope-as-data, writes feature + session
`meta.json` in the flat layout, moves `memory/`/`artifacts/` to their flat homes, and builds
`web.json` (`schemaVersion: 2`). Existing memory + artifacts are preserved (moved, never deleted).
**Dropped session-scope notes have an explicit home:** since the `session` scope no longer exists
(§7), the migrator **promotes each existing session-scoped note to its owning feature's memory**
(retagged, `created-by` preserved); if the feature can't be resolved, the note is archived to the
feature's `_archive/` rather than dropped (inv 9). Runs once; a `vault.v1/` snapshot is kept until the
migrated vault is verified.

## 10. UI / UX — agent management for the new model

The pivot breaks the shell's old project-first assumption (rail = projects → select one → see *its*
features). A feature now spans projects, so navigation goes **feature-first**.

**Navigation — feature-first.**
- **Avatar rail = features** (auto initials + color, status dot rolling up its sessions, needs-you
  badge). Rail scrolls; **⌘K** is the switcher at scale and searches **features + projects +
  sessions**. Top of rail: global views **Home ▦ · Projects ▤ · Gallery ◫ · Memory ◔ · Vault ▤ ·
  Ops ⚒ · Inbox ⚑**. Bottom: add-feature, settings.
- **Tree (selected feature) = sessions grouped by project** (`# <repo> ▸ sessions`), with status dots
  rolling up **per-project group and per-feature**. A **feature header** shows the feature's
  `projects[]` as repo chips ("spans 3 repos · N sessions"). `+ session` picks which project (cwd) it
  runs in; attaching a repo adds it to `projects[]`.

**Projects overview page (new global view).** Lists each repo with the **features + sessions touching
it**, its **project memory/digest** (`N notes ▸` expands), and cost. Click a repo → its
features/sessions; "open project memory" → the project layer. Gives projects a first-class home
without making the rail project-first.

**Triage — feature board + Home.**
- **Feature board:** per-feature **status columns** (needs-you / working / idle) across that feature's
  sessions, each card tagged with its project; click → jump. The "supervise many agents at once"
  surface.
- **Home:** rolls up **needs-you → working → idle** across all features & projects (sessions + ops),
  a conflicts callout, and cost-per-project/feature bars. Every row jumps.

**Session menu bar.** Breadcrumb `feature / project / session`, editable title (✎ / F2 / `/rename`),
live/reconnecting pill, `⋯` (rename, duplicate, close, restart, add-dir, **git diff**, reveal vault).

**Right panel — tabs `Artifacts · Notes · Memory`** (Diff & Cost **removed** from the per-session
panel; cost rolls up on Home / the Projects page, git diff lives in the session `⋯` menu — both still
exist as data).
- **Artifacts tab = a pill row + a type-aware viewer.** One **pill per artifact** at the top of the
  pane (scrollable); clicking a pill opens that artifact in a **viewer that renders by file type** —
  `.html` → framed iframe (light editorial, 2px border), `.md` → rendered markdown, `.json`/code →
  mono code view, `.svg`/image → inline. The viewer bar shows the filename + render mode; newest
  artifact auto-opens on write.
- **Memory tab = three layers + a living log.** Stacked **preferences → project → feature** (no
  session layer), each digest **editable + freshness-stamped**. Feature memory additionally shows a
  **running-log view** (append-only, newest-first) distinct from the consolidated digest, with
  `_archive/` collapsible. A **pending-injection indicator** — *"⟳ N memory updates inject next
  turn"* — appears on a running session (tree row + menu bar) when it has undelivered deltas, making
  the running-log → live-session flow visible.

**Global Artifact Gallery (new global view).** Thumbnail grid of **every artifact across every
session** (Playwright-rendered `thumb.png`), **facets: feature / project / session / tag**, title
search, recency sort, **"open in session"** jump, optional pinned shelf. The per-session Artifacts
tab remains the single-session view.

**Session identity in the UI.** Display name **`<feature>-<n>`** in tree/board with a **project
badge**; the monotonic index means deleting a session never reshuffles names.

**Theme — Slate (Appendix A).** A modern IDE-style dark (cool blue-grey, soft blue accent),
**replacing Phosphor**, built with the `frontend-design` skill and generous spacing. Type pairing:
**IBM Plex Sans** (UI chrome) + **JetBrains Mono** (terminal/code). The artifact iframe + gallery
thumbnails keep a light editorial look, framed with a 2px border so they read as deliberate windows.

### 10.1 Per-page layouts (decided in the visual pass)

Chosen via interactive mockups; these are the v1 layouts for each screen.

- **Session view** — right panel tabs **`Artifacts · Notes · Memory`**; the Artifacts pane is a **pill
  row** (one pill per artifact) + a **type-aware viewer** (`.html` iframe · `.md` rendered · `.json`
  code · `.svg`/image inline).
- **Home** — **uniform dashboard grid**: a counters strip (needs-you · working · idle · ops) on top,
  then equal-size tiles in a 3-column grid (needs-you · working · idle · cost-per-project · today ·
  conflicts). Rolls up across all features & projects; every row jumps.
- **Projects** — **master-detail**: repo list left; right detail with tabs **`Overview · Memory ·
  Artifacts`** — Overview (features touching the repo + recent sessions), Memory (project-scoped
  memory across all its features, each note tagged with its contributing `feature·session`), Artifacts
  (every artifact in the repo across features/sessions).
- **Feature board** — **project swimlanes × status** (rows = the feature's repos, columns =
  needs-you / working / idle) with **rich cards** (last-message snippet, cost, last-active, `⟳`
  pending-memory). The feature's **memory + artifacts across all its sessions** are surfaced via
  **page tabs `Board · Memory · Artifacts`** (Memory = the cross-session running log + digest, each
  entry tagged by session; Artifacts = the union of the feature's sessions' artifacts).
- **Gallery** — **facet sidebar + thumbnail grid** (facets feature/project/type with counts, search,
  recency). Clicking a thumbnail opens an **expandable overlay drawer** from the right (dim scrim, on
  top of the page) showing the artifact in the **type-aware viewer**; `⤢ expand` widens it,
  `open in session ↗` jumps. **This drawer is the shared artifact viewer reused everywhere** — the
  feature/project Artifacts tabs open the same drawer.
- **Inbox** — **grouped-by-reason list + act-inline master-detail**: left list sectioned
  Permissions / Questions / Failed ops / Conflicts; the right pane **adapts per type** — permission →
  approve/deny/jump + terminal peek · question → an answer box that posts as the session's next
  prompt · failed op → retry/view-log/jump · conflict → keep-A/keep-B/reconcile.
- **Ops** — **live terminal tiles**: each running op (up to the concurrency cap) gets a live
  mini-terminal tile, with an idle-slot indicator; queue + recent as compact strips below. Cards carry
  the mechanical/semantic tag and scope-lock state; failed ops route to the Inbox.
- **Memory graph** — **canvas + inspector rail**: filters on top, the Cytoscape graph center
  (clusters → colors, god nodes emphasized, faded superseded), right rail = node inspector +
  Conflicts + Proposed preferences. Live link/backlink fallback when `graph.json` is stale.
- **Vault** — **three-pane** (folders → file list → editor): `.md` opens in the Toast UI editor
  (WYSIWYG ⇄ Markdown ⇄ Preview, clickable `[[links]]`, Save/Delete); `.html`/`.json` open in the
  type viewer. Flat tree: `memory/ · features/ · sessions/ · preferences/ · assets/ · web.json`.

## 11. Protocol / REST / hooks (delta)

- **REST:** `manifest` endpoints → `web.json`; **feature CRUD** (`POST /api/features`,
  attach/pin a project to a feature); `GET /api/artifacts` (gallery feed from `web.json`); static
  serving of cached `thumb.png`. `POST /api/memory` keeps its shape but now rebuilds the scope digest
  **and enqueues deltas**. Session create/rename/move adapt to scope-as-data.
- **Hooks (bash → curl `127.0.0.1`):** **`UserPromptSubmit` (new)** reads + clears `pending/<sid>.md`
  and prepends deltas; **`SessionStart`** injects the 3-layer digest + the standing per-turn capture
  instruction; `Stop` (idle + cost + naming heuristic), `PostToolUse` (artifact/diff/add-dir signals)
  largely unchanged.
- **WS:** message set unchanged; `tree` / `memory` broadcasts reflect the flat model.

## 12. Settings (decided defaults)

Default `CMD` = the `clauded` alias · auto-track added dirs as projects = ON · cross-project memory
sharing = OFF (per-session) · **per-turn memory capture = ON** · consolidate threshold `N` notes ·
nightly consolidate + rebuild-graph (idle-gated, single global graph lock) · keep all ops logs
forever · failed ops → needs-you · naming auto-source = first-prompt heuristic · `internal` ops cap.

## 13. Edge cases

- **`/clear` · `/resume`:** unchanged from v3.3 (decoupled session id; `source` reconciliation;
  resume = focus-or-spawn).
- **add-dir:** auto-tracked as a project; folds into the owning feature's `projects[]`.
- **Crash / concurrent writes:** atomic notes are new files; all structural writes temp+rename;
  `web.json` rebuilt from disk on startup (inv 5, 12). No vault content lost.
- **Pending-delta delivery:** if a session exits before its `pending/<sid>.md` is consumed, the file
  is discarded on cleanup; the cursor + digest still carry the fact on the next spawn.
- **Index reuse:** monotonic `feature.nextIndex` prevents collisions when sessions are deleted.

## 14. Skills / MCP / hooks inventory (delta)

- **Touched:** `html-over-md` (env output path + curl notify — unchanged); `fleet-consolidate` (now
  the load-bearing retention op for the running log).
- **New hook:** `UserPromptSubmit` (pending-delta injection).
- **Fleet MCP:** `remember(scope,text)`, `recall(scope,query)`, `propose_preference`,
  `list_siblings` — `scope` enum drops `session`.
- **Custom commands:** `/remember`, `/rename` (unchanged).
- **Reused:** graphify (`.graphifyignore` patterns updated for flat paths).

## 15. Build & dependencies

Frontend React + Tailwind (Vite); server deps unchanged (`express`, `ws`, `node-pty`). **Playwright**
graduates from dev-only to a runtime dependency for thumbnail rendering (already installed; gate the
render behind availability and degrade to no-thumbnail if it fails). Persistence is plain JSON written
atomically; `web.json` is derived/rebuildable. Self-contained constraint applies only to artifacts.

## 16. Security (unchanged posture)

Binds to `127.0.0.1`, unauthenticated, default `CMD` keeps `--dangerously-skip-permissions`. New
local REST endpoints stay on `127.0.0.1`. Escape all vault/LLM-derived text rendered in indexes, the
gallery, and the graph. Path-traversal guards on every scope/slug/feature segment (as today in
`lib/artifacts/index.js`).

## 17. Assumptions to verify (each has a deterministic backstop)

- **`UserPromptSubmit` hook can prepend context** the agent actually sees. *Backstop:* fold pending
  deltas into the `SessionStart` block on the next `source: startup/clear/resume`.
- **Per-turn `remember` discipline** holds (the agent actually captures each turn). *Backstop:*
  `/remember` manual force + nightly consolidate still produce a coherent digest from whatever landed.
- **Playwright renders self-contained artifacts headless** in this environment. *Backstop:* gallery
  degrades to title/metadata cards (no thumbnail).
- **Migrator round-trips** the existing nested vault. *Backstop:* `vault.v1/` snapshot retained;
  migration is re-runnable against the snapshot.

## 18. Out of scope (YAGNI, v1)

- Instantaneous mid-turn injection into a running PTY (next-turn only).
- Server-side (no-agent) per-message summarization (capture stays in-agent).
- Symlink-based cross-project linking (logical `[[links]]`).
- *Live* PTY processes surviving a restart: the process itself dies, but the **session is restored**
  (rehydrated tree + conversation via `--resume`, §20). Only live **scrollback** and live **status**
  do not survive — restored sessions show dormant until opened. *(Was out-of-scope in v1; now in-scope
  per §20.)*
- Authentication / multi-user / remote exposure.
- graphify's built-in HTML dashboard (we render `graph.json` with Cytoscape).

## 19. Decomposition & build order

This is a large change; it splits into four plans built in order (each shippable + e2e-tested before
the next, per CLAUDE.md):

1. **Vault data model + migrator + session rehydration** — flat layout, scope-as-data `meta.json`
   (session + feature), `web.json` derived index + `rebuildWebIndex()`, project registry, the one-time
   migrator (§9), **and rehydrating the session registry from `web.json` on boot** (§20). The
   foundation everything else keys off; rewrites the bulk of `lib/vault/*`.
2. **Memory: running-log + injection + retention** — standing per-turn capture instruction, the
   `POST /api/memory` delta-enqueue, `pending/<sid>.md` + the new `UserPromptSubmit` hook + per-session
   cursor, three-layer `SessionStart` context, and the `fleet-consolidate` retention op. Depends on 1.
3. **Frontend: feature-first shell + Slate** — rail (features + global views), project-grouped tree,
   feature board, Projects overview page, menu bar, right panel (Artifacts pills + type-aware viewer,
   Memory three-layer + running-log + pending-injection indicator), `⌘K`. **Includes dormant restored
   sessions in the tree + the reassign / adopt-transcript flows (§20).** Built with `frontend-design`
   on the Slate theme (Appendix A). Depends on 1; surfaces 2's indicators.
4. **Artifacts + gallery + thumbnails** — multi-type artifact registration/indexing (§8), Playwright
   type-aware `thumb.png`, the redesigned per-layer roll-ups, and the global Artifact Gallery view.
   Depends on 1 + 3.

Order **1 → 2 → 3 → 4** (2 and an early scaffold of 3 can overlap once 1 lands, but 3's Memory tab
needs 2's shapes). Each maps to one `docs/superpowers/plans/` file.

## 20. Session lifecycle & restore (persistence across restart)

Sessions survive a server restart at the **registry** level: the PTY *process* dies with the server,
but the session's identity, scope, and conversation come back. *(Much of this is already prototyped in
the nested code — `manifest.sessions`, `listPersisted`, the focus-or-spawn `resume`, `transcriptId`
persisted to `meta.json` — but it is keyed to the old nested path and is re-implemented for the flat
model here rather than patched.)*

**What persists vs what's restored vs what's lost (honest).**
- **Persisted on disk** (`sessions/<id>/meta.json` + `web.json`): id, name, slug, feature, project,
  `transcriptId`, last-known status, cost, created, `archived`.
- **Rehydrated on boot** from `web.json`/meta: the full session tree (registry rebuilt from disk).
- **Restored on open**: the *conversation*, by respawning `claude --resume <transcriptId>` (the
  focus-or-spawn `resume` path).
- **NOT restored**: live terminal **scrollback** (the in-memory ring buffer dies with the process) and
  live **status** — a restored session shows **dormant** (`stopped`) until opened.

**Restart behavior = lazy.** On boot the registry is rehydrated and every session appears in the tree
as **dormant**; the PTY respawns via `claude --resume` only when the user opens/activates it
(focus-or-spawn). No fleet of `claude` processes at boot. *(Future option, not v1: auto-reopen the
last-active session.)*

**Membership = one feature, reassignable** (the §3 one-home invariant). Reassign via `move` (updates
the `feature` field + relocates the session's flat folder). Cross-feature relevance is expressed with
`[[links]]` + project memory, never multi-homing — so there is always exactly one running-log owner
per session.

**Adding a session to a feature — two sources** (Projects page / "+ session" flow):
- **(a) Reassign a Fleet session** — pick an existing tracked session (Unfiled or another feature) and
  `move` it into the target feature.
- **(b) Adopt a raw Claude transcript** — browse a project's `~/.claude/projects/<proj>/*.jsonl`
  conversations that were never Fleet sessions, and adopt one into a feature: create a Fleet session
  (new id + meta, `feature`/`project` set, `transcriptId` = the adopted transcript), spawning
  `claude --resume` on first open. Brings pre-existing Claude work into the org.

**Bugs to fix by building correct in the flat model (not by patching the nested code):**
- **Rehydrate from the flat `web.json`/meta on boot** (replaces the nested `META_RE` scan).
- **Don't silently hide sessions with a thin/absent transcript.** Today `listPersisted` drops any
  session whose `transcriptId` is null or whose `.jsonl` is `<200` bytes — the likely cause of "my
  sessions disappeared after restart." Instead show them **dormant**: resumable if a transcript
  exists, otherwise openable as a fresh PTY in the same home; never dropped from the tree.
- **Resume must not duplicate**: focus a live transcript if present, else spawn once and archive the
  dormant source row (preserve the existing no-cascade behavior).
- **Dormant rows render with a distinct indicator** in the tree/board; opening = focus-or-spawn.

## Appendix A — Visual design: the Slate theme

**Replaces the Phosphor theme.** Slate is a modern IDE-style dark surface (think One-Dark / VS Code)
— cool blue-grey with a soft blue accent — chosen for comfort across long multi-session days.
**Generous spacing and a larger type scale** (the old theme read too compact). **Build all frontend UI
with the `frontend-design` skill** using the tokens below; Tailwind's theme is generated from them.

**Type pairing:** **IBM Plex Sans** for UI chrome (warmer/more characterful than Inter, still clean),
**JetBrains Mono** for the terminal and code-ish text (filenames, breadcrumbs, section labels).

Design tokens:

```css
--bg-0:#1b2027;  --bg-1:#222933;  --bg-2:#2b333f;
--bg-terminal:#161a20;            /* slightly deeper than the app so the terminal reads as its own surface */

--text-1:#dde3ec;  --text-2:#93a0b1;  --text-3:#62707f;

--border-1:#2c343f;  --border-2:#3a4452;

--accent:#62a8ea;        /* soft blue */
--accent-soft:#7fbcf2;   /* hover/emphasis */
--accent-bg:#1a2e44;     /* tinted fill behind active rail/pills */

--ok:#6cc18f;   /* active */
--warn:#e0b15c; /* needs-you / working */
--err:#e0726f;  /* exited / failed */

--font-ui:   "IBM Plex Sans", system-ui, -apple-system, "Segoe UI", sans-serif;
--font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;

--radius:8px;
--gap:14px;       /* generous; rows, rail avatars, panel padding all open */
```

Component rules:
- **Generous spacing:** ~40px rail avatars, tree rows ~8–10px vertical padding, terminal padded
  22–24px, panel padded ~18px, looser line-height (~1.6 UI / ~1.85 terminal). Base UI ~15px,
  terminal ~13.5px.
- **Buttons / pills:** 1px-bordered, `--text-2` text, **accent border + tint on hover/active**
  (`--accent-bg`), pill radius for the artifact + filter pills.
- **Section labels** render like code comments — e.g. `# api`, `# 4 artifacts` in `--text-3`, mono.
- **Status colors:** `--ok` active · `--warn` needs-you/working (working pulses) · `--err`
  exited/failed — drive tree/rail dots, the feature board columns, and Home counters.
- **Artifact iframe + gallery thumbnails** keep their own light editorial style; frame them with a
  **2px border** (`--border-2`) so they read as deliberate windows, not rendering glitches.
- **Never** add glow / scanlines / CRT effects.

Scope: applies across all global views (Home · Projects · Gallery · Memory · Vault · Ops · Inbox) and
the session view. The Cytoscape memory graph (cluster colors keyed off `--accent`/`--text-*`, faded
superseded nodes) and the Toast UI editor chrome are styled to these tokens; only the artifact iframe
+ thumbnails keep the light editorial style (framed as above).
