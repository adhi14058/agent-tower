# Agent Control Tower — frontend rewrite + persistent memory/artifacts platform

Date: 2026-06-12
Status: Draft v3.3 (design) — signed off; adds the **Phosphor** visual theme + the **`frontend-design`** skill mandate (Appendix A); implementation plans live in `docs/superpowers/plans/`

> v3.3 change: added the **Phosphor** visual theme (dark, terminal-native green-phosphor — full
> token set in **Appendix A**) and mandated building all frontend UI with the **`frontend-design`
> skill** using those tokens (see §Module 1 + Appendix A).
> v3.2 changes (after a graphify-focused review of the actual skill source): the graph builder is an
> **ops agent running the `/graphify --update` skill** (cwd=vault) — *not* a server CLI; no-key doc
> extraction exists only via that skill's subagent dispatch. Removed the contradictory `index.md`
> catalog; replaced ignore-prose with a committed **`.graphifyignore`**; re-labeled graph cost as
> **semantic-dominant**; added a subagent-fan-out cap + global graph lock, a memory
> **consolidation/retention** policy, the **manifest rebuild-from-disk** algorithm, and client-driven
> reconnect.
> v3.1 change: the graph builder is now **graphify** (incremental `--update`, algorithmic community
> detection, clean `graph.json`, no dashboard) instead of understand-anything — simpler integration,
> and it removes the v3 `index.md`-synthesis / `INFRA_FILES`-patch / dashboard-suppression workarounds.
> v3 changes (after a multi-dimension review): fixed the memory-capture gap (standing awareness
> instruction + a user-triggered `/remember` command); added an atomic-write/rebuildable-index
> invariant; made graph rebuild deterministic-by-default with bounded optional enrichment; specified
> the tree→`index.md` category mapping + node exclusions; added connection/empty/error states, rail
> overflow, and a cross-project needs-you inbox; added digest freshness stamps and bounded `recall`.
> v2 changes: relaxed dependencies (Cytoscape.js, Toast UI Editor); fixed `FLEET_*` env provenance,
> `index.html` ownership, understand-anything phases, and the `Notification` assumption.

## 1. Context

The current app (`server.js`, `lib/projects.js`, `public/`) runs multiple Claude Code sessions,
each in a server-owned `node-pty` PTY, exposed in the browser via xterm.js over a single
multiplexed WebSocket. The defining property — **PTYs are owned by the server, not by any browser
connection**, so sessions survive page refresh and run in the background — is preserved unchanged.

Today: a flat session list, a project picker recovered from `~/.claude/projects/` transcripts,
auto labels only, xterm.js from a CDN.

## 2. The ask

Rewrite the **frontend in React + Tailwind** (Vite build). Build an **agent control tower**:
supervise many Claude sessions across projects, organized `Project → Feature → Session`, with a
persistent on-disk **memory + HTML artifacts vault**, per-session **notes / git-diff / cost**, an
**ops** system for vault maintenance, and a global **memory graph**. Core user goals: **supervise
many agents at once**, and **never lose the artifacts/memory/context agents produce**.

**Dependency stance:** internet is assumed (Claude Code needs it), so we favour mature libraries
(CDN/npm) over hand-rolling. The hard constraint: **HTML artifacts stay self-contained** (the skill
inlines them). "No phase 2": one umbrella project, ~5 bounded modules over one data model + one
local event bus.

## 3. Core concepts & invariants

1. **Server-owned PTYs.** A PTY dies only on explicit `DELETE` or its own `onExit`, never on WS
   close. (Unchanged.)
2. **A Fleet session ≠ a Claude conversation/transcript.** A Fleet session = a persistent PTY +
   vault home + `meta.json`. `/clear` and `/resume` mutate the *conversation*; they must never
   silently change what a session *is*. Fleet keeps a **session ↔ transcript-id map** and
   reconciles on every `SessionStart` (`source` ∈ startup/clear/resume/compact).
3. **One home per session.** `add-dir` grants *file access*, never identity. A session's memory/
   artifacts land in its home. Cross-project ties are `[[links]]` + derived backlinks, never
   symlinks.
4. **Single-writer of *structure*.** The **server** is the sole mutator of `manifest.json`, the
   **roll-up** `index.html` at each level, folder moves, the backlink index, and **all `digest.md`**
   — serialized + debounced. **Agents write prose content only.** (An artifact's *internal*
   `index.html`, produced by `html-over-md` in the session's own `artifacts/`, is content the skill
   owns — distinct from the roll-up structure.)
5. **Atomic notes are new files; the write path is server-serialized.** Each saved memory is a
   brand-new uniquely-named file. The real single writer is the **server** (`remember()` →
   `POST /api/memory` → server writes), so the guarantee is **event-loop serialization**; concurrent
   saves can't collide (distinct files). The only agent-direct disk write is an **artifact** (into
   the session's own `artifacts/`), then announced via `POST /api/artifacts`.
6. **Two pipes: global graph ≠ session context.** The graph spans the whole vault; a session's
   *context* is the four scoped digests + on-demand `recall`, plus another project only if
   `shareMemory` is toggled on.
7. **`recall` reads the vault subtree directly** (bounded keyword + `[[link]]`/backlink traversal,
   via the manifest backlink index). It is the **live source of truth**; digests are
   eventually-consistent summaries layered on top.
8. **No Anthropic API key, no `claude -p`.** All LLM work runs in the agent pool. Naming = pure
   heuristic + manual. **Memory capture is agent-initiated *and* user-triggered, never a per-turn
   nudge:** a standing awareness instruction is injected at `SessionStart` so the agent knows the
   `remember`/`recall` tools exist and when to use them, and the user can force capture anytime with
   `/remember` (§Module 2). No automatic per-turn extraction.
9. **Conflict resolution is human-gated.** "Resolve" navigates; nothing auto-applies; a reconcile
   ops agent fires only on an explicit click.
10. **Ops are hybrid.** Server does mechanical work instantly (move files, reindex, archive, the
    file-move half of merge); agents do only semantic prose (rehome/consolidate/summarize/reconcile/
    rebuild-graph).
11. **The local event bus.** Hooks, touched skills, and the Fleet MCP talk to the server over
    `127.0.0.1` REST.
12. **Durable writes + rebuildable index.** Every server-owned structural file is written
    **atomically** (write `*.tmp`, then `rename`). `manifest.json` and the backlink index are
    **derived, not authoritative** — on startup (and on demand) the server **rebuilds them by
    scanning the vault**: walk the tree, register each note/artifact, re-derive backlinks from the
    `[[links]]` in note bodies. Any leftover `*.tmp` from an interrupted write is **discarded**; a
    `meta.json` that references a missing/half-written artifact is reconciled (dropped from the
    registry). So a crash mid-write can never lose committed vault content — only un-acked in-flight
    work.

## 4. Data model — one global vault, keyed by absolute path

A plain markdown folder (`[[links]]` + frontmatter as conventions; no Obsidian dependency).
Projects keyed by **absolute path**, so a project is the same subtree whether or not
`~/.claude/projects/` tracks it, reconciling if Claude tracks it later.

```
vault/
  .graphifyignore                      excludes scaffolding from the graph (digest.md, notes.md, *.index.html, index.html, manifest.json, meta.json, artifacts/, _archive/)
  preferences/   <notes>.md · digest.md · proposed/
  projects/<project>/
    project.index.html · digest.md · notes.md · memory/<notes>.md
    features/<feature>/
      feature.index.html · digest.md · notes.md · memory/<notes>.md
      sessions/<session>/
        meta.json   { id, name, name_source, tags, status, cost, cwd,
                      transcriptId, added_dirs[], shareMemory, createdAt }
        notes.md · memory/<notes>.md  (frontmatter: title, summary, created-by, feature, project, created, links[], tags[])
        artifacts/<slug>/index.html   (self-contained)
  manifest.json                        DERIVED index (file map, artifact registry, backlinks) — rebuildable from disk
```

Atomic notes exist **only** when an agent calls `remember(scope, text)` (invariant 8). Digests are
short per-level summaries (§Module 2). `index.html` = artifact roll-up (§Module 3). The graph builder
ignores scaffolding (`digest.md`, `notes.md`, `*.index.html`, `index.html`, `manifest.json`,
`meta.json`, `artifacts/`, `_archive/`) via a committed **`.graphifyignore`** (§Module 5) so the
graph is real memory, not server files. *(There is no `index.md` catalog — graphify clusters algorithmically.)*

## 5. Architecture — modules over one bus

```
browser (React/Tailwind; xterm, Cytoscape, Toast UI via CDN) ──WS──┐
                                                                   ▼
hooks / touched skills / Fleet MCP ──REST──► server (PTY registry, atomic vault writer,
                                                     manifest/index/digest/backlink owner,
                                                     git, transcript parsing, ops orchestrator)
                                                     ├── spawns ops agents (internal project, capped)
                                                     └── ops agent runs /graphify --update skill (cwd=vault) → graph.json
```

### Module 1 — Shell & sessions (the frontend rewrite)
- **Design system — the Phosphor theme** (Appendix A): a dark, terminal-native green-phosphor
  aesthetic where the terminal and the app are *one surface*; **mono type everywhere** (incl. nav),
  1px-bordered buttons (no fills), comment-style section labels, near-square radii, **no
  glow/scanlines**. **Build all UI with the `frontend-design` skill** using the Appendix-A tokens;
  Tailwind's theme is generated from them.
- React + Tailwind (Vite). Runtime libs via CDN/npm: **xterm.js + addon-fit**, **Cytoscape.js +
  fcose**, **Toast UI Editor**. Server runtime deps stay `express` + `ws` + `node-pty`.
- **Preserve the MVP terminal contract exactly** (per CLAUDE.md): one xterm per session, all
  mounted, inactive hidden via **visibility**; attach-once-per-session-per-load; replay buffer once
  then stream; resize-nudge; Shift+Enter → `\x1b\r`; `TERM_PROGRAM` deleted from child env.
- **Connection/state model:** define **loading / empty / error / disconnected** states for every
  screen. On WS drop: show the reconnecting pill and **reconnect without naively re-attaching** —
  re-attach replays the buffer (the existing invariant). A fresh socket gives the server no memory of
  the prior one, so reconnection is **client-driven**: the client sends `resume` (not `attach`) to
  re-subscribe to live output **without** a second buffer replay (it already holds the scrollback).
- **Layout:** `[avatar rail] · [feature→session tree] · [terminal] · [tabbed panel]`. Rail fixed
  width; tree/terminal/panel separated by **draggable splitters**; panel collapsible.
- **Avatar rail (overflow handled):** project circles (auto initials + color), needs-you badge,
  "linked" marker for auto-tracked projects. **Scrolls** when many; **⌘K palette** is the primary
  project/session switcher at scale. Top: global views (Home ▦, Memory ◔, Vault ▤, Ops ⚒, Inbox ⚑).
  Bottom: add-project, settings.
- **Tree:** selected project's `Feature ▸ Session`, status dots rolling up, `+ feature`/`+ session`,
  "Unfiled" feature, by-tag toggle, drag-to-reorder (with keyboard/ARIA equivalents).
- **Session menu bar:** editable title (✎), breadcrumb, live/reconnecting pill, `⋯` (rename,
  duplicate, close, restart, add-dir, reveal vault).
- **Tabbed panel:** Artifacts · Notes · Diff · Cost · Files · Memory (fixed order, v1).
- **Resume is focus-or-spawn** (§9). The **session↔transcript map** lives here.

### Module 2 — Vault & memory

**Capture has two entrypoints (invariant 8), both → `remember(scope, text)`:**
- **Agent-initiated (standing awareness):** the `SessionStart` context block includes a short
  standing instruction — *"You have `remember(scope,text)` and `recall(scope,query)`. As you work,
  capture non-obvious decisions, gotchas, and durable facts with `remember`, choosing the scope
  (session / feature / project) by how broadly the fact applies."* This is awareness, not a per-turn
  nudge.
- **User-triggered `/remember [scope?] [note?]`** (custom slash command): instructs the agent to
  capture the salient fact from the recent exchange (or the provided note) into memory **at the
  appropriate scope(s)** — session by default, promoted to feature/project when broader — calling
  `remember` once per relevant scope. An explicit scope hint forces the level.

Either way the server writes a **new atomic file** into the scoped `memory/` folder (frontmatter
title/summary from the text — no extra model call) and rebuilds the session digest.

**Digests — who/when/how.** A digest is a cheap always-injected *summary*; `recall` is the live
truth, so digests may lag without losing information. The **server is the only writer of every
`digest.md`** (for semantic levels an agent drafts the text, the server writes it). **Every digest
is stamped `as of <time> · N notes`** so the agent knows when to `recall` instead of trusting a thin
or stale summary.

| Level | Built by | Kind | Trigger | How |
|---|---|---|---|---|
| **Session** | server | mechanical (free) | in the `POST /api/memory` handler, debounced | concatenate `title`+`summary` of the session's notes → write `digest.md` |
| **Feature / Project** | agent (`fleet-summarize`) | semantic (tokens) | session move · consolidate/reconcile · nightly · on-demand | synthesize ~300–500 tokens over that level's notes → POST → server writes, one-per-scope lock + debounce |
| **Preferences** | agent (`fleet-summarize`) | semantic | proposed-pref approved · nightly | same over `preferences/` |

**Context injection** at `SessionStart`: the standing capture instruction + the four `digest.md`s
(preferences → project → feature → session, with freshness stamps + the precedence preamble
`session > feature > project > preferences`). Missing digest → layer omitted. Cross-project: if
`shareMemory` is on and an added dir is a tracked project, inject its digest too.

**`recall(scope, query)`** (Fleet MCP): server reads the scope's subtree via the **manifest backlink
index** (bounded depth + result cap — not an unbounded fs walk). Live, no graph, no API.

**Consolidation & retention.** Memory grows unbounded (every `remember` is a new file), and a bounded
`recall` would silently drop notes as a scope fills. A `fleet-consolidate` op therefore triggers when
a scope exceeds **N notes** (configurable): it merges/dedupes redundant notes and **archives the
originals to `memory/_archive/` — never deletes** (consistent with invariant 9), keeping the live set
small enough for `recall` to stay complete. The mechanical frontmatter `title`/`summary` is a
*truncation* of the note text (no model call); an agent may pass a better `title` in the `remember`
call. When an agent drafts a feature/project digest, the server applies it under the **same
one-per-scope lock** that guards digest regeneration, so a draft can't land on a concurrently-rebuilt
digest.

**Vault browser/editor (▤):** folder tree; `.md` → **Toast UI Editor** (toolbar, WYSIWYG ⇄
markdown, preview, clickable `[[links]]`, Save/Delete); `.html` → iframe viewer. **Memory tab
(per session):** four layers stacked broad→specific, each digest editable + freshness-stamped,
`N notes ▸` expands the atomic notes.

### Module 3 — Artifacts
- **`html-over-md` touched:** write to `$FLEET_ARTIFACTS_DIR/<slug>/` (injected env); replace
  `xdg-open` with `curl POST $FLEET_NOTIFY_URL/api/artifacts`. Learns scope from injected env.
- **Server owns roll-up indexes:** on `POST /api/artifacts` it atomically updates `manifest.json`,
  regenerates the **roll-up** `index.html` at session→feature→project→root (left nav tree + right
  `<iframe>`, house-style CSS), and broadcasts `{type:'artifact'}` so the iframe **auto-opens** the
  new file. The artifact's *internal* `index.html` is the skill's (invariant 4). `PostToolUse` on
  `Write|Edit` of `*.html` is a backup signal.
- **Artifacts tab:** iframe + file switcher + "auto-opened" indicator.

### Module 4 — Ops & integration
- **`internal` reserved project** = a pool of ops agents in the standard session layout (tree
  grouped Running / Queue / Recent; watch each op's terminal; slim Op-info panel). **Global
  concurrency cap** on `internal` + **retry backoff** on failures (no runaway spawning). Ops locked
  **one-per-scope** (hence the Queue); logs kept **forever**; failed ops → the needs-you inbox,
  retryable. **Lock/queue rule:** overlapping-scope ops queue (never run concurrently); acquisition
  order is by scope path to avoid deadlock.
- **Ops (hybrid, invariant 10):** move, merge, archive, rebuild-indexes (mechanical → server);
  rehome-memory, consolidate, summarize, reconcile, rebuild-graph (semantic → agent).
- **`FLEET_*` env injected at PTY spawn** (extend `spawnSession`'s `env`):
  `FLEET_PROJECT/FEATURE/SESSION/ARTIFACTS_DIR/NOTIFY_URL`. A hook can't set env on a running PTY.
- **Hooks (bash → curl localhost):**
  - `SessionStart` — register session; inject the standing capture instruction + four-digest
    context block; report status + transcript id; handle `source`. Does **not** set env.
  - `Notification` — needs-you. *Matcher TBD (§13)*, with the backstop below.
  - `Stop` — mark idle; recompute **cost** (bundled per-model price table; "unavailable" if usage
    fields absent); run the **naming** heuristic once if `name_source != manual`. **No digest work.**
  - `PostToolUse` — artifact/diff backup signals; add-dir sync.
  - **needs-you backstop:** if the `Notification` matcher is unreliable, the server infers needs-you
    from PTY cadence ("prompt submitted, then no `Stop`/output for N seconds").
- **Fleet MCP:** `remember(scope,text)` *(canonical)*, `recall(scope,query)`,
  `propose_preference(text)`, `list_siblings()`. `fleet-memory` skill, if kept, is a thin wrapper.
- **Custom commands:** `/remember [scope?] [note?]` (§Module 2), `/rename <name>` (curls the rename
  endpoint).
- **Naming:** creation `name = "<feature> · S<n>"` (`default`); first `Stop` → heuristic from the
  first prompt (`auto`); any manual rename → `manual` (heuristic never overwrites). Manual via ✎,
  double-click/F2, right-click, ⌘K, `/rename`, or editing `meta.json`.
- **Conflict resolution (human-gated, invariant 9):** detection via an optional `supersedes` flag or
  a reconcile op scan; digest keeps conflicts with timestamps; resolution on the Memory page (or
  "resolve →" from Home, which only navigates) = keep-A / keep-B / write-your-own
  (mechanical `superseded-by`, server-applied) or **reconcile** (then an agent merges). Never
  hard-deleted; superseded notes render faded. *(Expect this to populate sparsely — acceptable v1.)*
- **Preferences proposal:** `propose_preference` → `preferences/proposed/` inbox → Memory page →
  approve (server promotes) or dismiss.

### Module 5 — Graph & insights (graphify)
- **Builder (execution model):** `rebuild-graph` is an **`internal` ops agent that runs the
  `/graphify --update` skill** with **cwd = the vault root** — *not* a server-invoked CLI. This is the
  only path that does incremental doc extraction **with no API key**: the skill performs semantic
  extraction by **dispatching its own extraction subagents** in the agent pool (graphify does not read
  `ANTHROPIC_API_KEY`, and we do **not** use the headless `claude -p` backend — invariant 8). The bare
  binary `graphify update` is code-only and a no-op on a prose vault, so it is not used. Output:
  `graphify-out/graph.json` (GraphRAG-ready: community clusters + god nodes) + `cost.json`.
- **One graph op at a time + capped fan-out:** only one graph build runs (a single global **graph
  lock**), it is **idle-gated**, and the skill's **subagent fan-out is bounded** — those extraction
  subagents run *inside* the ops agent, so they are **not** counted by the `internal`-project session
  cap and must be capped explicitly (limit the skill's parallel batch).
- **Cost profile (honest):** a prose vault has **no code, so structural extraction is ≈ empty and the
  graph is essentially *all* LLM semantic extraction** — semantic-dominant, not "free structural +
  optional semantic." Incremental `--update` + graphify's per-file cache hold each run to only changed
  notes (~`ceil(changed_notes / 22)` extraction subagents), which is what makes a nightly run
  affordable instead of a full re-extract.
- **Why graphify:** algorithmic **community detection** clusters notes from graph structure — no
  hand-built category catalog, no "Other"-collapse; **incremental updates + per-file cache**; clean
  `graph.json` with **no Vite dashboard**; bonus **god-nodes / surprising-connections /
  query·path·explain / confidence audit**.
- **Scaffolding exclusion:** ship a committed **`.graphifyignore`** at the vault root with explicit
  lines — `digest.md`, `notes.md`, `*.index.html`, `index.html`, `manifest.json`, `meta.json`,
  `artifacts/`, `_archive/` — so the graph is real memory, not server files (`detect_incremental`
  honors it; consolidation-archived originals under `memory/_archive/` stay out of the graph).
  **Pin a graphify version** — `graph.json`'s schema isn't contractually stable across releases.
- **Renderer:** Fleet renders `graphify-out/graph.json` with **Cytoscape.js + fcose** in the Memory
  page — communities → cluster colors, god nodes → emphasized, edge confidence → styling; faded
  superseded nodes; filters; node inspector. **Node text is escaped** (LLM/vault-derived).
- **Bonus (optional, not v1-critical):** graphify `query`/`path`/`explain` can power a "trace /
  explain this node" affordance on the Memory page; `--watch` can structurally refresh the graph on
  vault changes with no LLM.
- **Live fallback:** the same Cytoscape view renders the server's live link/backlink index when
  `graph.json` is stale/absent.
- **Home stats** (cost per project, tokens, artifacts/memories written, busiest feature) from
  transcripts + manifest, plus graph-build cost from graphify's `cost.json`.

## 6. The screens
1. **Home (▦):** counter row; triage column (needs-you → running → idle, sessions + ops); conflicts
   callout; cost-per-project bars; Today stats. Every row jumps; "resolve →" only navigates.
2. **Session view:** rail · tree · terminal · tabbed panel.
3. **Memory tab:** four stacked, freshness-stamped layers.
4. **Ops (⚒):** session-style, grouped Running/Queue/Recent.
5. **Memory graph (◔):** filters · Cytoscape graph · right rail (node inspector, Conflicts,
   Proposed preferences).
6. **Vault browser/editor (▤):** tree + Toast UI editor / html viewer.
7. **Needs-you inbox (⚑, new):** the cross-project triage queue — every session/op waiting on you,
   one place, jump-to each. (Home shows a summary; this is the full list.)
8. **Settings:** §8.

Every screen defines loading / empty / error states (Module 1).

## 7. Protocol
- **WS (one per page, session-tagged):** client → `attach | input | resize | detach | resume`
  (`resume` = re-stream without buffer replay, for reconnection); server → `output | exit` +
  `artifact | status | renamed | cost | tree | memory`.
- **REST:** existing `GET /api/projects`, `GET/POST /api/sessions`, `DELETE /api/sessions/:id`, plus
  `POST /api/sessions/:id/{rename,move,duplicate,add-dir}`, `GET /api/vault/*` + `PUT/DELETE`,
  `GET /api/memory/:scope`, `GET /api/graph`, `GET /api/sessions/:id/diff` + `POST …/stage` +
  `…/cost`, `GET/POST /api/ops`, `GET /api/conflicts` + `POST …/resolve`,
  `GET/POST /api/preferences/proposed`, `GET /api/inbox`.
- **Local bus (`127.0.0.1` only):** `POST /api/artifacts`, `/api/memory` (writes note + rebuilds
  session digest), `/api/sessions/:id/status`, `/api/sessions/:id/transcript`,
  `/api/preferences/proposed`.

## 8. Settings (decided defaults)
Default `CMD` = the `clauded` alias · **auto-track added dirs as projects = ON** · **cross-project
memory sharing = OFF** (per-session toggle) · nightly **consolidate + rebuild-graph (the `/graphify
--update` skill, idle-gated, single global graph lock)** · keep all ops logs forever · failed ops →
needs-you · naming auto-source = first-prompt heuristic · `internal` ops concurrency cap.

## 9. Edge cases
- **`/clear`:** harmless by decoupling; `SessionStart(source: clear)` keeps the Fleet session id
  under a new transcript id. (Optional best-effort client-side no-op.)
- **`/resume`:** first-class Fleet action — focus the mapped session if open, else spawn a new PTY
  with `claude --resume <id>`. Raw in-terminal `/resume` detected via `SessionStart(source: resume)`
  and re-mapped.
- **`add-dir`:** existing dirs read from the project's settings at registration; future ones via a
  hook + `fs.watch` backstop. Auto-tracked as projects. Sharing off unless toggled. Path-keyed.
- **Concurrent writes / crash:** atomic notes are new files; all structural writes are temp+rename;
  the manifest is rebuildable from disk on startup (invariants 5, 12). No vault content lost.

## 10. Skills / MCP / hooks inventory
- **Touched:** `html-over-md` (env output path + curl notify). *(No graph-builder touch needed —
  graphify clusters algorithmically; scaffolding is excluded via a committed `.graphifyignore`.)*
- **New skills:** `fleet-summarize`, `fleet-rehome-memory`, `fleet-consolidate`, `fleet-reconcile`;
  optional `fleet-memory` (thin wrapper over `remember`).
- **Reused:** **graphify** — run as the `/graphify --update` skill by the `rebuild-graph` ops agent
  (cwd=vault) → `graph.json`, rendered by us with Cytoscape (its own HTML viz unused, no dashboard).
- **Fleet MCP:** `remember`, `recall`, `propose_preference`, `list_siblings`.
- **Custom commands:** `/remember`, `/rename`.
- **Hooks:** `SessionStart`, `Notification`, `Stop`, `PostToolUse`.
- **Frontend libs (CDN/npm):** xterm.js + addon-fit, Cytoscape.js + fcose, Toast UI Editor.

## 11. Build & dependencies
Internet assumed at runtime. Frontend: React + Tailwind (Vite); runtime libs via CDN/npm. Server
deps unchanged (`express`, `ws`, `node-pty`; `node-pty` compiles natively — README prereqs stand).
Git shells out. Persistence is plain JSON written **atomically (temp+rename)**; `manifest.json` is
**derived/rebuildable** (invariant 12). A **bundled per-model price table** powers cost (can drift).
Self-contained constraint applies only to artifacts.

## 12. Security (unchanged posture)
Binds to `127.0.0.1`, unauthenticated, default `CMD` keeps `--dangerously-skip-permissions`. New
local REST endpoints stay on `127.0.0.1`. Exposure beyond localhost needs auth + TLS and dropping
the dangerous flag. Escape vault/LLM-derived text rendered in the graph and indexes.

## 13. Assumptions to verify before/while building (each has a deterministic backstop)
- **`Notification` matcher** for "waiting on input/permission." *Backstop:* PTY-cadence heuristic.
- **The `rebuild-graph` ops agent dispatches graphify's extraction subagents from an in-PTY pooled
  session** — Claude Code supports subagents, so this is *likely* fine, but verify it works in-PTY and
  that the fan-out is capped (under the single global graph lock) + idle-gated. *Backstop:* a prose
  vault's structural-only extraction is near-empty, so if subagent dispatch fails the graph
  **degrades to the server's own live link/backlink index** rendered in Cytoscape (§Module 5 live
  fallback), not graphify output.
- **`SessionStart` `source` values + transcript-id exposure.** *Backstop:* diff `transcript_path`.
- **`add-dir` settings key.** *Backstop:* `fs.watch` the settings file.
- **Transcript token/usage fields.** *Backstop:* cost degrades to "unavailable".

## 14. Out of scope (YAGNI)
- Surviving a server-process restart for *PTYs* (in-memory; the vault on disk persists and rebuilds).
- Authentication / multi-user / remote exposure.
- Automatic per-turn memory extraction (capture is agent-initiated + `/remember`-triggered).
- Agent self-naming (`set_title`), suggestion-chip naming, a `name-session` op.
- graphify's built-in HTML viz / dashboard (we render `graph.json` with Cytoscape ourselves).
- Symlink-based cross-project linking (logical `[[links]]`).
- A fully offline app bundle (internet assumed; only artifacts stay self-contained).

## Appendix A — Visual design: the Phosphor theme

**Build all frontend UI with the `frontend-design` skill**, themed with the tokens below. **Phosphor**
is a dark, terminal-native take on a green-phosphor console: the terminal and the app are *one
surface*. Mono type everywhere (including navigation). Opinionated — chosen because this OS's
personality is "you live in the terminal."

Design tokens (Tailwind's theme is generated from these):

```css
--bg-0: #0a0e0c;          /* green-black */
--bg-1: #0e1411;
--bg-2: #15201a;
--bg-terminal: #0a0e0c;   /* terminal merges with the app bg — one surface */

--text-1: #cfe3d6;
--text-2: #8aa896;
--text-3: #5c7567;

--border-1: #16241d;
--border-2: #284334;

--accent: #4ade80;        /* phosphor green — desaturated enough to not glow */
--accent-text: #04130a;

--ok:   #4ade80;          /* ok intentionally shares the accent hue */
--warn: #d9b45b;
--err:  #e07070;

--font-ui:   "JetBrains Mono", ui-monospace, monospace; /* yes, mono UI */
--font-mono: "JetBrains Mono", ui-monospace, monospace;

--radius-sm: 2px;         /* near-square, hardware feel */
--radius-md: 4px;
--gap: 8px;
```

Component rules:
- **No filled buttons** — every button is 1px bordered, text in `--text-1`, **accent border on hover**.
- **Section labels render like code comments** — e.g. `# sessions` in `--text-3`.
- **Never** add scanlines, glow, or CRT curvature — the palette alone carries it.
- **Status colors:** `--ok` = active, `--warn` = needs-you, `--err` = exited/failed (`--ok` shares the
  accent hue intentionally) — used for the tree/rail dots and the Home counters.
- The **light editorial artifact iframe** (html-over-md output) contrasts hard against this — give its
  frame a **2px border** so it reads as a deliberate window, not a rendering glitch.

Scope: the theme applies across **all eight screens** (§6). The Cytoscape memory graph (cluster
colors keyed off `--accent`/`--text-*`, faded superseded nodes) and the Toast UI editor chrome are
styled to these tokens too; only the artifact iframe keeps its own light editorial style (framed as
above).
