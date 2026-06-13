# Control Tower v5 — Fixes & Extensions (design)

**Date:** 2026-06-13
**Author:** Adhi (brainstormed with Claude)
**Status:** Design complete — all five themes brainstormed and approved theme-by-theme. Ready for
implementation planning (writing-plans, batched). Not yet committed; CLAUDE.md's "Design reference"
pointer is updated to list this doc alongside v4 once the spec is approved.

## Relationship to the v4 design

This document **amends** the approved source-of-truth design
`2026-06-12-flat-vault-multiproject-memory-gallery-design.md` (Draft v4). It does not stand alone:
each theme below names the v4 sections it revises, and where they conflict, **this doc wins**. When
the design phase completes, CLAUDE.md's "Design reference" pointer is updated to list this doc
alongside v4.

**Origin.** These themes come from 18 hands-on observations the author logged after the v4
refactor landed, grouped into themes and brainstormed in priority order:

1. **Artifacts v2** — identity, sharing, vault structure, preview surfaces, live-server *(obs 1, 3, 5, 6, 14, 15, 18)* ← this pass
2. **Vault page + context-menu + command system** *(obs 2, 4, 7-as-cmd, and the "app needs its own context menu" ask)*
3. **Feature / Project / Session management** *(obs 8, 9, 10, 11, 16)*
4. **Settings & Dashboard** *(obs 12, 13)*
5. **Loose threads** — memory audit *(obs 7)*, user-session slash plugin *(obs 4)*, rail hover *(obs 17)*

**No-migrator invariant upheld.** Per CLAUDE.md, there is no data migration. Existing
`sessions/<id>/artifacts/` from before this change are **not** relocated; the author starts fresh.

---

# Theme 1 — Artifacts v2

**Amends v4:** §5 (vault layout), §8 (artifact model + gallery), §10/§10.1 (viewer & per-page
layouts), §20 (session lifecycle / resume).

**Observations addressed:** #1 (resume mints a new id + new vault session), #3 (vault folder
structure), #5/#15 (html & md preview broken), #6 (render md/html in the main area, not just the
terminal), #14 (md artifacts, live HTTP-server artifacts, expand panel to full), #18 (an artifact
is "just a file," referenceable from any session/feature, keeping a creator ref).

## 1.1 Core decision — artifacts are first-class entities

An artifact is **no longer owned by a session's path**. It becomes a first-class entity with its
own identity and its own home in the vault. Ownership is expressed as **data** (`createdBy` + a
`refs[]` list), matching the vault's existing "scope-as-data" philosophy. This single move:

- makes the **resume-orphaning bug (#1) structurally impossible** — nothing hangs off the
  session-id path, so a session re-spawn can never strand its artifacts;
- makes **sharing (#18)** a list-append;
- settles the **vault folder structure (#3)**.

## 1.2 Vault layout & data model

```
vault/
  artifacts/
    <artifactId>/
      meta.json            { id, slug, type, entry, createdBy, refs[], features[],
                             url?, live?, created }
      <entry>              index.html | *.md | *.json | *.svg | image   (absent for type:url)
      assets/…             optional sibling assets (self-contained bundle)
      thumb.png            cached type-aware preview (Playwright)
  sessions/<id>/           meta.json (NO artifacts/ dir anymore) + pending.md
  …                        features/, memory/, preferences/, assets/, web.json (unchanged)
```

- **`type`** ∈ `html · md · json · svg · image · url` (`url` is new — §1.6).
- **`createdBy`** = the session id that produced it (kept forever, even if that session is later
  deleted — §1.9).
- **`refs[]`** = session ids that reference it (includes `createdBy`). **`features[]`** = feature
  ids it's surfaced in. Sharing = appending here.
- **`id` is deterministic**, not random: `id = stableHash(createdBy + ':' + slug)` (short hex).
  This is the idempotency key — see §1.3.
- **`web.json.artifacts{}`** re-keys from `"<session>/<slug>"` to `"<artifactId>"`, and each entry
  carries `createdBy`, `refs`, `features`, `type`, `entry`, `slug`, `created` (+ `url`/`live` for
  `url` type) so the gallery and pickers read straight from the index.
- Resolved only through `lib/vault/layout.js` (new `artifactDir(id)`, `artifactMeta(id)`) — no
  module string-joins an artifact path.

## 1.3 Create → register (both paths converge)

Agents still write into their **session-scoped staging dir** `$FLEET_ARTIFACTS_DIR/<slug>/<entry>`
(unchanged spawn env). Registration then promotes the staged bundle into the shared store:

1. **Trigger** — either (a) the agent calls `POST /api/artifacts { slug, entry, type? }`
   (non-HTML, explicit), or (b) the existing **`*.html` `PostToolUse` backup hook** fires on a
   `Write` of `…/<slug>/index.html` into staging and POSTs the same shape. Both carry
   `FLEET_SESSION` (→ `createdBy`).
2. **Derive id** — `id = stableHash(createdBy + ':' + slug)`. Because it's deterministic, the two
   trigger paths and any re-registration (agent regenerates the same slug) all land on the **same
   id** → the bundle is overwritten in place, never duplicated in the gallery.
3. **Promote** — move/copy the staged `<slug>/` bundle to `vault/artifacts/<id>/`, write
   `meta.json` (`createdBy`, `refs:[createdBy]`, `features:[<creator's feature>]`).
4. **Thumb** — render `thumb.png` headless via Playwright through the same type-aware path the
   viewer uses (gated on availability + `FLEET_DISABLE_THUMBNAILS`, degrading to a type badge).
5. **Index** — `reindex` the artifact slice of `web.json`; broadcast an `artifact` frame on the
   multiplexed socket (drives inline auto-open, §1.5).

**File route changes** from `/api/artifacts/file/<session>/<slug>/<entry…>` to the flat
**`/api/artifacts/file/<artifactId>/<entry…>`** (still path-traversal guarded, still serves
`assets/` siblings for self-contained bundles).

## 1.4 Session identity on resume (#1)

`POST /api/sessions/:id/resume` currently calls `spawnSession` **without** an `id`, so
`registry.ts` mints a fresh UUID and a brand-new vault session row. Fix: **resume rehydrates the
existing dormant row** — it passes the dormant session's own `id` (and `meta`) through to
`spawnSession`, exactly as `restart` already does. No new UUID, no duplicate `sessions/<id>/`. This
is correct independent of the artifact refactor; together they fully close #1.

## 1.5 Preview surfaces — one viewer, four homes (#6, #14a, #5, #15)

A single `<ArtifactViewer>` (type-aware: html/md/json/svg/image/url) is reused in **four homes**,
switched by a small toolbar `⤢ expand · ⧉ open-in-main · ⛶ fullscreen`:

1. **Inline** — in the right panel's Artifacts tab (today's home).
2. **Expanded panel** — the right panel widened (drag or `⤢`) for reading; terminal still visible.
3. **Open-in-main** — the viewer **replaces the terminal column**; the terminal is hidden via the
   existing visibility class (**kept alive**, never disposed — preserves the attach-once replay).
   This is the "render md/html on the right instead of the terminal" ask.
4. **Fullscreen** — overlay filling the window.

**Auto-open default:** when a new artifact is registered mid-session, it **auto-opens inline**
(the `artifact` socket frame already drives this) — informative without hijacking the terminal;
one click promotes it to main/fullscreen.

**Rendering quality (fixes #5/#15):** one **sanitized Markdown renderer** (markdown-it +
DOMPurify) is used **everywhere** md is shown (artifact viewer, vault preview, main-pane) so md
stops rendering half-broken and behaves identically across surfaces. HTML stays a **sandboxed,
server-served `<iframe>`** (`file://` is ruled out — a browser refuses `file://` inside an
`http://` page, and it would point at the *viewer's* disk, breaking browse-from-anywhere). The
specific "preview is broken" defects are reproduced and fixed against this unified path during
implementation (suspects: the `?raw=1` route, iframe sandbox attrs, the Toast-UI `display:none`
toggle).

## 1.6 Live-server `url` artifacts (#14b)

A 6th artifact type, **`url`** — a meta-only pointer (no `<entry>` file) to a **localhost** server,
rendered as an iframe with a live badge + refresh.

- **Scope:** **localhost / 127.0.0.1 only.** External URLs never become artifacts.
- **Detection — sniff → confirm:** the server watches PTY output for `localhost:PORT` /
  `127.0.0.1:PORT` and surfaces a transient chip *"● detected :PORT — open as artifact?"*; one
  click promotes it to a `url` artifact (`createdBy` = that session). No auto-junk; the user pins
  what they want. The **brainstorm companion's own `localhost:PORT` is a first-class case** — you'd
  see your mockups inside the tower's artifact pane.
- **Serving — proxy through the tower:** the iframe targets **`/api/live/<port>/…`**, a reverse
  proxy to `127.0.0.1:<port>` on the server box, so it works from **any** browser (a direct iframe
  to `localhost:PORT` would hit the *viewer's* machine — the `file://` problem again). **Security:
  the proxy only forwards to a port backed by a live, registered `url` artifact** — never an
  arbitrary localhost port — preserving the 127.0.0.1 single-purpose posture of the local buses.
- **proxy-v1 scope:** HTTP **+ basic WebSocket upgrade passthrough** (the brainstorm companion uses
  a WebSocket for live screen pushes — verified in `helper.js` — so ws can't be deferred), plus
  root-absolute URL handling for the served HTML (inject `<base>` / rewrite `/`-rooted asset paths
  for the proxied subpath). **Deferred:** full arbitrary-framework HMR + deep asset rewriting
  (Vite/Next dev servers) — best-effort, with a "open in new tab" fallback when an app sets
  frame-busting headers or can't be subpath-proxied.
- **Liveness:** `meta.live` is tracked; a dead port renders a stale/"server stopped" state rather
  than a broken iframe.

## 1.7 Sharing — one artifact, many sessions (#18)

**Human-curated** (no agent involvement in *reuse*; agents only *create*). Reuse appends the target
session to `refs[]` (and feature to `features[]`); `createdBy` is immutable.

- **Gallery / drawer card:** `★ created in <feature>/<session>` + `🔗 linked in N sessions`.
- **Drawer header action:** `＋ Use in ▾` → *Add to a session…* / *Add to a feature…*.
- **Session Artifacts tab:** owned artifacts render as solid pills; **referenced** ones render with
  a **dashed border + `↗ from <creator>`** so it's always clear what a session made vs borrowed.
- **Reference picker** is reachable two ways (per the command-system decision): the **⌘K palette**
  (*"link artifact"* → fuzzy-pick) **and** a terminal **`/artifact`** command that opens the same
  picker. The exact terminal-interception mechanism (how the tower grabs `/artifact` before the PTY
  without colliding with Claude's own slash commands) is **designed in Theme 2** (command system).

## 1.8 Gallery

Unchanged in shape (facet sidebar + thumbnail grid), re-pointed at the id-keyed
`web.json.artifacts{}`. Facets stay type/feature/project/session/tag; the **session** facet filters
on **`createdBy`** ("where did this come from" — refs are visible on the card, not faceted). Cards
surface creator + linked-in count; "open in session" jumps to `createdBy` (or a chosen ref).

## 1.9 Edge cases & invariants

- **Dangling creator:** deleting a session leaves its artifacts intact (decoupled). A referenced
  artifact whose `createdBy` session is gone renders `★ created in [deleted session]`.
- **GC:** per **invariant 9**, artifacts are **never hard-deleted** — kept forever even at zero
  `refs`. (Explicit user delete from the gallery is a separate, future affordance, not in scope.)
- **Idempotency:** the deterministic id (§1.3) guarantees the dual registration paths and
  regeneration converge — no duplicate gallery entries.
- **Fresh-start:** pre-existing `sessions/*/artifacts/` are ignored, not migrated (no migrator).
- **`web.json` is derived:** `rebuildWebIndex()` now scans `vault/artifacts/*/meta.json` to
  rebuild `artifacts{}`; stray `*.tmp` discarded; disk is truth (invariant 12).

## 1.10 API / route changes (summary)

| Endpoint | Change |
|---|---|
| `POST /api/sessions/:id/resume` | Pass the dormant row's `id` (+ `meta`) into `spawnSession`; no new UUID/row. |
| `POST /api/artifacts` | Body `{ slug, entry, type? }`; derive deterministic id; promote staged bundle to `vault/artifacts/<id>/`; stamp `createdBy`; thumb; reindex. |
| `GET /api/artifacts/file/<id>/<entry…>` | Flat id-keyed file route (was `<session>/<slug>/…`). |
| `GET /api/artifacts/thumb/<id>` | Id-keyed thumbnail. |
| `POST /api/artifacts/:id/ref` | Append a session/feature to `refs[]`/`features[]` (the "Use in" action). |
| `GET /api/live/:port/*` | **New** — reverse proxy (HTTP + ws) to `127.0.0.1:<port>`; localhost only. |
| `GET /api/artifacts` | Returns id-keyed list incl. `createdBy`/`refs`/`features`/`type`. |

## 1.11 Testing (end-to-end only, per the project mandate)

Hermetic temp vault + deterministic `CMD` (`cat`), recorded fixtures for anything external. Key
scenarios:

- **Resume keeps identity:** create session → artifact → stop → resume → same session id, artifact
  still present and served at the same `/api/artifacts/file/<id>/…`.
- **Register idempotency:** two registrations of the same `(createdBy, slug)` (explicit POST + html
  backup) yield **one** gallery entry.
- **Decoupling:** delete the creating session → artifact still resolves; card shows deleted-creator
  state.
- **Sharing:** `POST …/ref` makes the artifact appear (dashed, "↗ from") in a second session's tab
  and in that feature.
- **Live `url`:** a fixture server on an ephemeral port → sniff chip → promote → `GET /api/live/:port`
  proxies HTTP and upgrades a ws (assert a round-trip frame).
- **Fresh-start:** a vault containing legacy `sessions/*/artifacts/` rebuilds an **empty**
  `artifacts{}` (nothing migrated).

---

# Theme 2 — Vault page, context-menu primitive & command system

**Amends v4:** §10.1 (Vault per-page layout), §10 (UI/UX — adds the context-menu primitive + the
command system), §6 (rename surfaces).

**Observations addressed:** #2 (vault page "not how I asked" → three-pane + tree mutations), the
cross-cutting "the app should have its own context menu," #4/#7-as-command (`/remember` doesn't show
up in the typing area), and the `/artifact` picker deferred from Theme 1. (The rename *surface* for
#16 lives here; the rename MCP tool itself is Theme 3.)

## 2.1 Vault page — three-pane + guarded mutations

- **Three panes:** folders (directory tree) → files (the selected folder's files) → editor/preview.
- The editor/preview **reuses the unified renderer from Theme 1** — markdown-it + DOMPurify for md,
  sandboxed server-served iframe for html, type viewer for json/svg/image. (This is also where the
  "preview broken" defects of #5/#15 are fixed, against the same single path.)
- **Mutations from the tree** — New file · New folder · Rename · Duplicate · Move (drag or
  "Move to…") · Delete — via the context-menu primitive (§2.2) + drag-drop. New REST:
  `POST / PATCH / DELETE /api/vault/<relPath>`; every write goes through `lib/vault/atomic.js` and
  triggers `reindexScope` / `rebuildWebIndex` as needed.
- **Guarded stance (chosen, "A"):** structural files/dirs are **locked** — `web.json`, every
  `meta.json`, scope `digest.md`, and the scope root dirs (`features/`, `sessions/`, `artifacts/`,
  `memory/feature|project/`, `preferences/`) — shown but read-only (context menu offers only Copy
  path / Reveal). Everything else (notes, assets, artifact bundle entries, user-created files) is
  freely mutable. Rationale: prevents footguns (orphaning a session, dropping a note from its scope)
  while `web.json` self-heals on boot (inv 12). A freeform move that crosses scope reindexes both
  scopes; you cannot move anything *into* a locked structural dir.

## 2.2 The context-menu primitive

A single reusable right-click component (`<ContextMenu>`), context-aware by target. Approved set:

| Target | Actions |
|---|---|
| **Vault — file** | Open · Rename · Duplicate · Move to… · **Delete** · Copy path · Reveal |
| **Vault — folder** | New file · New folder · Rename · Move to… · **Delete** · *(structural: locked)* |
| **Session row** | Open · Rename · ✨ Rename with AI · Move to feature… · Add dir… · Restart/Resume · **Close (kill PTY)** |
| **Feature** (rail / header) | Rename feature · Add repo… · New session · Avatar/color · Merge into… · **Archive** |
| **Artifact** (pill / card) | Open (inline·main·⛶) · Use in session/feature… · Open in creator session · Copy link · Download · **Unlink** · *(no hard delete → Archive)* |
| **Project** | Open · New session here · Add to feature… · Track/untrack · Reveal |
| **Memory note** | Open in vault · Edit · Pin · Supersede… · **Archive** |
| **Ops / needs-you item** | Open/watch · Retry · Mark done · Jump to session · **Cancel** |
| **Terminal selection** | Copy · Paste · Select all · Clear scrollback · Save selection as artifact |

- Destructive actions confirm. **Artifacts never hard-delete** (inv 9): **Unlink** (drop this
  session's ref) + **Archive**, never Delete. **Session row** offers **Rename** (manual inline) and
  **Rename with AI** (on-demand trigger of the Theme 3 rename MCP).
- Where it makes sense, the same actions are mirrored into the ⌘K palette (§2.3).

## 2.3 Command system — ⌘K + "/" (callback model)

**Principle:** the tower **never intercepts raw terminal input**. Every "/" command is a *real
Claude slash command*; the tower exposes a parallel **⌘K palette**.

- **User-session plugin (new):** a repo-local plugin (e.g. `skills/fleet-user/`, separate from
  `skills/fleet-ops/`) loaded into **user** sessions via `--plugin-dir` — today only *ops* sessions
  load one, which is the root cause of "/remember doesn't show up." It defines the "/" commands so
  they appear in Claude's own menu, in the typing area. It must **not** bundle the internal ops
  skills.
- **Two command buckets:**
  - **Agent-executed** → call a fleet MCP tool: `/remember [scope?] [note?]`, `/rename <≤5 words>`,
    `/recall [scope?] <query>`, `/preference <text>`.
  - **Tower-callback** → call a new MCP tool `open_picker(kind, sessionId)` that POSTs to the tower
    bus; the tower broadcasts a UI frame on the multiplexed socket and opens the matching overlay
    for that session: `/artifact` (link-artifact picker), `/gallery`, `/vault`. The pick is applied
    via the tower API (e.g. `POST /api/artifacts/:id/ref`).
- **⌘K palette:** pure tower UI (no agent, never touches the PTY) over features + projects +
  sessions + artifacts + actions (link artifact, rename, jump-to, open gallery/vault, new session).
  Extends the existing `CommandPalette`.
- **Rationale:** reuses Claude's slash machinery (real autocomplete, no paste / mid-line "/" edge
  cases), zero collision, and the MCP→localhost callback pattern already exists (the fleet MCP
  already POSTs to tower endpoints for remember/recall).

## 2.4 Testing (end-to-end, per the project mandate)

- **Vault mutations:** create / rename / move / delete a *freeform* file via the new
  `POST/PATCH/DELETE /api/vault/...` → reflected on disk (atomic) + reindexed; a **locked**
  structural file rejects mutation (assert 4xx + unchanged disk).
- **Context menu:** target→action wiring exercised via e2e clicks (e.g. session "Move to feature"
  re-parents; artifact "Unlink" drops the ref).
- **Command system:** assert a user session is spawned with `--plugin-dir <fleet-user>` (the live
  "/" menu needs real `claude`, which the suite never runs — so we verify the *wiring*, not the
  menu). The **tower-callback** path is tested end-to-end: `open_picker` → the tower emits the
  open-picker frame → `POST /api/artifacts/:id/ref` applies the reference.

---

# Theme 3 — Feature / Project / Session management

**Amends v4:** §6 (session management / naming), §8 (projects + features). UI *surfaces* for
rename-feature / add-repo / new-session / reassign live in Theme 2's context menu; **this theme is
the behavior behind them.**

**Observations addressed:** #8 (rename feature), #9 (add repos to a feature), #10 (auto
`--add-dir` propagation), #11 (projects-page +session redesign), #16 (AI rename MCP behind "Rename
with AI").

## 3.1 Feature repos → session `--add-dir` propagation (#9, #10)

- **Bug fixed:** `--add-dir` is currently **never** passed to the PTY; `added_dirs` only affects
  memory routing. This theme both wires the flag into `spawnSession` and adds feature-level
  propagation.
- **Effective dirs** for a session = `feature.projects ∪ session.added_dirs − { session.cwd }`. At
  spawn, `spawnSession` appends `--add-dir <dir>` for each (same args path that adds
  `--settings` / `--mcp-config`).
- **Propagation when a repo is added** (feature context-menu "Add repo…"):
  - **dormant / new** sessions pick it up at next spawn (`--add-dir`);
  - **running** sessions get `/add-dir <path>\r` typed into the PTY **when the agent is idle**
    (queued if mid-turn) — chosen policy "A," no restart needed.
- **Removal** applies at next spawn only (Claude has no live un-add-dir) — accepted asymmetry,
  surfaced in the UI.
- REST: `POST /api/features/:fid/repos` / `DELETE …/repos/:pseg` update `feature.projects`,
  reindex, and drive propagation; `POST /api/sessions/:id/add-dir` stays for per-session dirs and
  now actually reaches the PTY.

## 3.2 AI rename — the `rename` MCP tool (#16)

- New fleet MCP tool **`rename(name)`** → `POST /api/sessions/:id/rename`, **≤5 words enforced**
  (reject/truncate beyond, trim).
- **Replaces** the server-side first-prompt transcript heuristic: the SessionStart instruction tells
  the agent, once it understands the task, to call `rename()` with a ≤5-word name. (Bonus: exercises
  the MCP write path end-to-end — useful evidence for the Theme 5 memory audit.)
- **name_source:** an AI rename is `auto`. A user **manual** rename (✎ / F2 / context "Rename")
  always wins and is **never** overwritten by the agent. The context-menu **"Rename with AI"** is an
  explicit user request — it applies even over a manual name and re-marks `auto`. `slug` stays
  separate from `name` (v4 §6, unchanged).

## 3.3 Projects-page + session redesign (#11)

- **`＋ session`** (on a project and on a feature) **spawns a real new PTY** in that repo — from a
  project it lands in a chosen feature (default *Unfiled*); from a feature, in that feature.
- **Reassign** → session-row context-menu **"Move to feature…"** (`POST /api/sessions/:id/move`).
- **Adopt transcript** → project context-menu **"Adopt transcript…"** (`POST /api/sessions/adopt`)
  — pick a raw `~/.claude` transcript, bring it into a feature.
- Net: per-target context actions replace today's overloaded global "+session → reassign/adopt"
  menu, which is removed.

## 3.4 Testing (end-to-end)

- **`--add-dir` reaches the PTY:** a session whose feature has 2 repos spawns with
  `--add-dir <repo1> --add-dir <repo2>` (minus cwd) in argv.
- **Propagation:** add a repo → a dormant session's next spawn includes it; a running idle fixture
  session receives the `/add-dir` PTY write.
- **AI rename:** `rename` MCP → sets name + `name_source:'auto'`; a manual rename then sets
  `'manual'` and a following auto attempt is a no-op; "Rename with AI" overrides manual.
- **Projects page:** `＋session` spawns a live PTY in the repo under the chosen feature; reassign
  moves membership; adopt pulls a fixture transcript into a feature.

---

# Theme 4 — Settings & Dashboard

**Amends v4:** §12 (turns the "decided defaults" into a real persisted page), §10.1 (Home — adds the
needs-you drawer), §5 (adds `vault/settings.json`).

**Observations addressed:** #13 (settings → a real page with knobs, not a bounce to Home), #12
(needs-you as a drawer). The #17 rail hover-expand *toggle* lives here; its *behavior* is Theme 5.

## 4.1 Settings page + persistence (#13)

- The ⚙ rail button opens a real **Settings page** (replaces today's no-op redirect to Home).
- **Persistence:** a single `vault/settings.json` (atomic write via `lib/vault/atomic.js`); the
  server **merges it over env defaults** at boot (precedence: env default < `settings.json`). **Live**
  knobs apply on save (broadcast to the registry / affected sessions where relevant); **restart-
  required** knobs (`⟳`) take effect at next spawn/boot and show a badge.
- **Knob set (by category):**
  - **General** — default `CMD` `⟳` · auto-track added dirs · AI auto-rename · rail hover-expand (#17)
  - **Memory** — per-turn capture · cross-project sharing default · consolidate threshold `N` ·
    nightly consolidate
  - **Ops** — concurrency cap `⟳` · failed-ops → needs-you · nightly rebuild-graph (idle-gated)
  - **Artifacts** — thumbnails (`FLEET_DISABLE_THUMBNAILS`) · live-server detect + proxy ·
    new-artifact auto-open (pill / inline / main)
  - **Appearance** — theme (Slate dark now; light later) · terminal font size · density
- REST: `GET /api/settings`, `PATCH /api/settings`.

## 4.2 Needs-you drawer (#12)

- The standalone Inbox page is **retired**; its content — the queue grouped by kind (sessions / ops
  / conflicts / preferences) with jump / retry / resolve — is re-housed in a **global right
  slide-in drawer**, toggled by the ⚑ rail button from **any** view, auto-peeking on Home.
- Reuses the existing InboxPage rendering + data sources (`GET /api/ops`, `/api/conflicts`,
  `/api/preferences/proposed`, sessions in `needs-you`).

## 4.3 Testing (end-to-end)

- **Settings:** `PATCH /api/settings` persists to `vault/settings.json` (atomic); a **live** knob
  (e.g. per-turn capture off) reflects in a subsequent session's SessionStart context; a `⟳` knob
  is staged, not applied to a running session.
- **Drawer:** ⚑ toggles the drawer from a non-Home view; an item's jump/retry/resolve hits the same
  endpoints the Inbox page used.

---

# Theme 5 — Loose threads

**Observations addressed:** #7 (memory-write audit), #17 (rail hover-expand).

## 5.1 Memory-write audit (#7) — verdict: **sound, no code change**

A full end-to-end audit (code-read + the **16 existing memory/hooks e2e specs, all green**)
confirmed every link of the running-log chain works:

- **SessionStart** prepends the per-turn `remember()` preamble + the 3-layer digest
  (preferences→project→feature) in correct precedence; the hook returns the exact
  `hookSpecificOutput.additionalContext` shape.
- **The fleet MCP is loaded in user sessions** — `withFleetConfig` adds `--mcp-config .mcp.json`;
  the MCP SDK resolves at runtime (the "MCP dead" failure mode is ruled out).
- **`remember(scope)`** (enum `feature|project`) → `POST /api/memory`: atomic note, digest rebuild
  (excludes `superseded-by`, skips a `<!-- pinned -->` digest), idempotent peer-delta enqueue
  (skips the writer; per-session cursor).
- **`UserPromptSubmit`** reads + atomically clears `pending.md` → exactly-once next-turn injection.
- **Both hooks** are wired via `--settings .claude/settings.json` at absolute paths.

Auto-approval of the MCP tool is handled by `--dangerously-skip-permissions` in the default
`clauded` CMD. The **sole residual is behavioral** — the model must *choose* to call `remember()`
each turn (instruction-driven, easy to skip) — which is prompt-tuning territory, not a wiring
defect. **Decision: accept as-is.** The Theme 3 AI-rename MCP call doubles as a per-session liveness
probe of this exact path. No code ships under this theme beyond recording the verdict.

## 5.2 Rail hover-expand (#17)

The 52px icon rail expands on hover to ~200px, revealing global-view labels + feature names, as an
**overlay** that floats over content — **no layout shift**, so terminals/panels never resize or
re-`fit()`. Collapses on mouse-leave; optional 📌 **pin** to keep it open. Gated by the Settings
"rail hover-expand" toggle (§4.1). Pure frontend (`Rail.tsx` + a hover/pin state). E2e: pin
persists; the expanded rail overlays rather than reflowing the terminal column.

---

# Design complete — build order

All five themes are designed. Recommended implementation order (keystone first, so later themes
build on a settled structure):

1. **Artifacts v2** — settles the vault layout + the unified viewer + the resume fix; everything
   else leans on it.
2. **Vault page + context-menu + command system** — builds on the settled structure; ships the
   primitives (context menu, ⌘K + `/` commands) themes 3–4 reuse.
3. **Feature / Project / Session management** — reuses the context menu; wires `--add-dir`.
4. **Settings & Dashboard** — the persisted settings page + needs-you drawer.
5. **Loose threads** — rail hover-expand (memory needs no code).

Each theme becomes its own implementation plan under `docs/superpowers/plans/` via the
writing-plans skill, executed in this order with the project's green gate
(`npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`)
between them.
