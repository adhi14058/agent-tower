# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A server that runs multiple Claude Code (or any interactive CLI) sessions, each in a real
pseudo-terminal (`node-pty`), and exposes them in a browser via xterm.js over a WebSocket.
The defining property: **PTYs are owned by the server, not by any browser connection**, so
sessions keep running in the background and survive a page refresh.

The browser is a **React + TypeScript + Tailwind** single-page app (the "Agent Control Tower"
shell) on the **Slate** theme: a feature avatar rail + global views, a project-grouped
Feature→Session tree, the terminal, and a right panel of **Artifacts · Notes · Memory**. The
server backs it with a **flat, scope-as-data vault**: every session and feature has a
`meta.json` in an on-disk vault, structural writes are atomic, and a single derived
`web.json` index is rebuilt from disk on boot. Memory is a **per-turn running log** injected
into live sessions. `FLEET_*` env is injected at PTY spawn; reconnection is client-driven via
`resume`.

## Commands

```bash
npm install                 # installs deps incl. node-pty (native — needs a C/C++ toolchain; see README)
npm run build               # Vite builds the web/ React app into public/  (run before npm start)
npm start                   # tsx server/index.ts → http://127.0.0.1:3000  (serves the built public/)
npm run dev                 # Vite dev server with HMR + /api & WS proxy to :3000 (run alongside npm start)
npm run typecheck           # tsc --noEmit over server/**/*.ts (the server is TypeScript, run via tsx)
npm test                    # Playwright end-to-end suite (test/e2e/*.spec.js)
```

**The green gate is `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run
build && npm test`.** Both typechecks matter: `tsx`/Vite don't typecheck, so a wrong call-site
compiles clean — `tsc` catches it.

Testing is **end-to-end only — no TDD, no unit tests**. `test/helpers/server.js` boots the real
server (`server/index.ts` via `tsx`) on an ephemeral port with a deterministic `CMD` (e.g. `cat`,
never interactive `claude`) and a hermetic temp vault; `test/helpers/ws.js` is a small ws client
for protocol assertions. Expensive/external things (graphify, the real artifact skill, LLM ops)
are exercised with recorded fixtures, never live.

Config via env vars: `CMD` (default per-session command, the `clauded` alias
`claude --dangerously-skip-permissions --ide`), `ENABLE_TOOL_SEARCH` (default `true`),
`PORT` (default `3000`), `FLEET_VAULT_DIR` (vault root, default `~/.fleet/vault`),
`FLEET_RESUME_CMD` (base command for `/resume` spawn, default `claude --resume`),
`FLEET_OPS_CAP` (ops concurrency, default 3).

## Architecture

The server is **TypeScript, modularized under `server/`** (not a single `server.js`): `index.ts`
(boot + route wiring), `registry.ts` (session registry + lifecycle), `broadcast.ts`, `ws.ts`
(the multiplexed socket), `persisted.ts` (dormant rows), `routes/*` (REST), `ops/register.ts`
(ops handler registration). The vault + memory + ops logic is CommonJS under `lib/`
(`lib/vault/*`, `lib/ops/*`, `lib/conflicts.js`, `lib/graph.js`, `lib/projects.js`,
`lib/artifacts/*`), consumed across the `allowJs` boundary as `any`. The frontend is the `web/`
React/TS app, built by Vite into `public/` (served by `express.static`). Read the server files
before changing the session lifecycle — the invariants below are split across them.

### Session registry decoupled from sockets (`server/registry.ts`)

The `sessions: Map<id, Session>` is the source of truth (a `Session` carries `id, projectPath,
projectName, label, pty, buffer, clients, project(pseg), feature(fid), cwd, status, cost, meta,
transcriptId, cmd, reserved, lastActivity`). A PTY is killed **only** on explicit
`DELETE /api/sessions/:id` or its own `onExit` — never on WebSocket close. `ws.on('close')` just
removes the socket from each session's `clients` set. This decoupling is the core design;
preserve it. (`onExit` guards against a `restart`-replaced session: a killed PTY only deletes the
registry entry if it's still the same object.) Each session retains a bounded ring buffer of raw
output (`BUFFER_LIMIT`, ~1.5 MB, last-N bytes) for scrollback replay. `summarize()` projects a
session to the wire shape (incl. `pendingMemory`/`pendingCount`, `lastActive`, a last-line
`snippet`).

### The attach / replay / resume invariant (server + client, must stay in sync)

There is **one** WebSocket per page, multiplexing all sessions; every message is tagged with
`sessionId`. On `attach`, the server replays the session's buffer **exactly once**, then
streams live `output` for the life of the socket. The client attaches **once per session per
page-load**; switching the visible session is pure show/hide in the DOM (toggling a `hidden`
visibility class), never a re-attach. On socket *reconnect*, the client sends **`resume`** (not
`attach`) for already-attached sessions — `resume` re-subscribes to live output **without**
replaying the buffer, because the client still holds scrollback in its live xterm instances.
Making switching (or reconnect) re-`attach` duplicates scrollback. Message types: client→server
`attach | input | resize | detach | resume`; server→client `output | exit | renamed | status |
tree | artifact | memory | op` (`op` rides the multiplexed socket via `broadcastAll`, so every
ops state change reaches all sockets like any session-tagged frame).

### Flat vault, scope-as-data, and the derived `web.json` (`lib/vault/*`)

The vault is **flat** and **scope is data, not path**: a session's `project`/`feature` are
**fields** in its `meta.json`, never folder ancestors. Layout (one global vault keyed by
`FLEET_VAULT_DIR`):

```
vault/
  web.json                  DERIVED index (schemaVersion 2) — rebuilt by scanning on boot
  features/<fid>/           meta.json { id, name, slug, projects[], nextIndex, created } + digest.md
  sessions/<id>/            meta.json { id, name, name_source, slug, feature(fid), project(pseg/cwd),
                            added_dirs[], tags[], status, cost, transcriptId, shareMemory, created } + artifacts/ + pending.md
  memory/feature/<fid>/     feature notes + _archive/    (feature digest lives in features/<fid>/digest.md)
  memory/project/<pseg>/    project notes + _archive/ + digest.md
  preferences/              preference notes + proposed/ + digest.md
  assets/                   shared / common assets
```

Paths resolve **only** through `lib/vault/paths.js` (string primitives, `sanitizeSeg`, `slugify`,
`psegFor`) + `lib/vault/layout.js` (flat resolvers keyed by scope *fields*) — no module
string-joins a vault path itself. **Structural disk writes go through `lib/vault/atomic.js`**
(`atomicWrite` = write `*.tmp` then `rename`). `web.json` is **derived, never authoritative**
(`lib/vault/webindex.js`): `rebuildWebIndex()` walks the flat tree on boot (and `reindexScope` /
`reindexSession` for incremental slices), discarding any stray `*.tmp` and reconciling orphans
(invariant 12 — disk is truth). `FLEET_*` env (`FLEET_PROJECT`=pseg, `FLEET_FEATURE`=fid,
`FLEET_SESSION`=the registry UUID, `FLEET_ARTIFACTS_DIR`, `FLEET_NOTIFY_URL`) is injected at
`pty.spawn`; `spawnSession` accepts an `env?` passthrough for `FLEET_OP_*`. Naming: a session
starts `"<feature-slug>-<n>"` where `n` is a **persisted monotonic counter** (`feature.nextIndex`),
`name_source:'default'`; the first `Stop` runs a one-shot first-prompt heuristic
(`name_source:'auto'`) — it **never** overwrites a `manual` name. `slug` is stored separately so a
rename never breaks links.

**No migrator — fresh start.** There is no one-time nested→flat migrator and no data migration.
On boot, `rebuildWebIndex()` stamps an empty `web.json` on a fresh vault; an existing pre-flat
(nested) vault is simply **ignored** (scanned as flat → nothing), never converted. To start from a
physically clean directory, delete `~/.fleet/vault` before first boot.

### Session lifecycle & restore (`server/persisted.ts`, §20)

PTY processes die with the server, but the **session is restored**: identity/scope/conversation
come back. `web.json` + each `meta.json` persist id/name/slug/feature/project/transcriptId/
status/cost/created/archived; on boot the registry rehydrates from `web.json` and every session
shows in the tree as **dormant** (`stopped`) until opened. Opening = focus-or-spawn
(`claude --resume <transcriptId>`); only live scrollback + live status are lost. A thin/absent
transcript is **not** dropped — it shows dormant and opens as a fresh PTY in the same home.
Membership is one feature, reassignable via `move`; a raw `~/.claude` transcript can be *adopted*
into a feature (`POST /api/sessions/adopt`).

### Memory — the running log (`lib/vault/{memory-router,digest,pending,context,recall}.js`)

Scopes are **`feature`, `project`, `preferences`** (no session scope). A standing `SessionStart`
instruction tells the agent to call `remember(scope, line)` once per turn (capture is in-agent —
no API key, no `claude -p`). `POST /api/memory` writes a brand-new atomic note, rebuilds that
scope's `digest.md` mechanically (`rebuildScopeDigest`, which **excludes** `superseded-by` notes
and **skips a `<!-- pinned -->` digest** so a user edit survives), reindexes the scope, and
**enqueues a delta** to every other running peer in the scope (skip the writer; a per-session
cursor in `pending.js` makes it idempotent). A new **`UserPromptSubmit`** hook reads + clears
`sessions/<id>/pending.md` and prepends the deltas on the agent's **next** prompt. `SessionStart`
injects three stacked freshness-stamped digests in precedence **preferences → project → feature**.
Retention: a `fleet-consolidate` op fires when a scope exceeds N live notes — an agent merges/dedupes
into the digest and **archives** the originals to `_archive/` (never deletes — inv 9).

### Recovering real project paths + features (`lib/projects.js`)

The picker lists projects from `~/.claude/projects/` (one folder per project, named by the
absolute path with `/`→`-` — a **lossy** encoding). Each folder holds `.jsonl` transcripts whose
records carry a `"cwd"` field (the true path); `cwdFromTranscript` chunk-reads a transcript until
the first `cwd` (it can sit past 64 KB behind a large SessionStart attachment). The scan is cached
for 10 s. An optional `projects.json` (`[{ name?, path, cmd? }]`, overridable via
`FLEET_PROJECTS_JSON`) is layered on top by `path`; `trackProject` upserts into it (add-dir
auto-track). `listFeatures` derives a project's features from `web.json` (always including
`Unfiled`).

### Ops orchestrator + conflicts (`lib/ops/*`, `lib/conflicts.js`)

`lib/ops/orchestrator.js` is a single in-process, **op-agnostic** engine: handlers register by
name via `orchestrator.registerOp(name, handler)`, and the engine owns **one-per-scope-path locks**
(`lib/ops/locks.js` — segment-wise overlap, NOT string-prefix; sorted acquisition for
deadlock-freedom), a FIFO `queue`, a global concurrency `cap` (`FLEET_OPS_CAP`, default 3), and
retry-with-backoff (`failed` → re-queued → `needs-you` after the budget). The sentinel scope
`'global'` overlaps everything (its lock is exclusive) — that's how `rebuild-graph` registers with
`scope:'global'` and zero engine edits. **Mechanical** handlers (`move`/`merge`/`archive`/
`rebuild-indexes`) resolve their promise = success; **semantic** handlers (`summarize`/
`rehome-memory`/`consolidate`/`reconcile`) return a *never-resolving* promise settled only by
`complete()`/`fail()` from `POST /api/ops/:id/complete`. Semantic ops spawn a pooled session in the
**`internal` reserved project** (`lib/ops/internalProject.js`, cwd = vault root) that runs a
`/fleet-*` skill and curls the completion bus — **no API key, no `claude -p`** (inv 8). The four
`fleet-*` skills are a **repo-local plugin** (`skills/fleet-ops/`) loaded via
`claude … --plugin-dir skills/fleet-ops`. Reserved sessions + the `internal` project are filtered
out of `GET /api/projects` and `GET /api/sessions`.

The flat **`move`** op reassigns a session's `feature` field (+ `rebuildWebIndex`) — no folder
move (sessions are id-keyed), no session-memory rehome (session scope is gone). **`merge`**
reassigns the source feature's sessions to the target, merges its memory notes (collision-renamed,
never clobbered), **archives** the source feature dir to `features/_archive/<src>/` (moved, not
hard-deleted — inv 9), and enqueues `summarize` for the target. *(Neither op is wired to a UI flow
today; the live "move a session" path is the `POST /api/sessions/:id/move` route, which also
updates the in-memory session.)*

`lib/conflicts.js` (flat) detects conflicts (a note's `supersedes` field) and resolves them
mechanically: `keep-winner`/`keep-loser` write a `superseded-by`+`superseded-at` annotation on the
losing note (atomic temp+rename), `write-your-own` writes a new superseding note + annotates both,
`reconcile` annotates nothing and enqueues a `reconcile` agent op. **Nothing is ever hard-deleted
(inv 9).** After a mechanical annotation the server reindexes the scope and re-derives its digest:
**`preferences`** is rebuilt mechanically (excludes superseded notes); **`feature`/`project`**
enqueue `summarize` instead (those digests are owned by the semantic generator, so a mechanical
bullet-list would clobber the synthesized prose). There is no session-level digest.

### Frontend: one terminal per session, all kept alive (`web/`)

Every session gets its own xterm.js `Terminal`, all mounted in the DOM simultaneously; inactive
ones are hidden via **visibility (a `hidden` CSS class), not `display:none`**, so they keep their
layout size and `fit()` stays correct. `Terminals`, the menu bar, and the panel stay mounted even
when a global view (Home/Projects/Gallery/Memory/Vault/Ops/Inbox) is showing — global views render
as an **overlay** — so navigating away never disposes a terminal (which would suppress the
attach-once replay on return). After replay, activation, or resize, the client nudges the PTY with
a `resize` so Claude's TUI repaints at the real width. `useFleetSocket` is the single multiplexed
socket; consumers subscribe via `onMessage(type, handler)`. The shell is **feature-first**: a
`Rail` of feature avatars + global views, a project-grouped `SessionTree` (with dormant rows), a
`FeatureBoard`, a `ProjectsPage`, a `HomePage` dashboard, a `TabbedPanel` (Artifacts pill row +
type-aware `ArtifactViewer` · Notes · 3-layer Memory + running log + pending-injection indicator),
and a `⌘K` `CommandPalette` over features+projects+sessions. The UI is built with the
**`frontend-design` skill on the Slate theme** (modern IDE dark, soft-blue accent, generous
spacing; **IBM Plex Sans** UI + **JetBrains Mono** terminal/code — spec Appendix A).

### Two terminal-behavior subtleties (don't "clean these up")

- **Shift+Enter = newline.** Claude reads plain `\r` as submit and `ESC+CR` (`\x1b\r`) as a
  literal newline. The terminal component intercepts Shift+Enter and sends `\x1b\r` (with
  `preventDefault` so the hidden textarea doesn't also emit a submitting `\r`).
- **The server deletes `TERM_PROGRAM` from the child env** so Claude stays in its default input
  mode regardless of what launched the server. The browser's xterm.js is the real terminal and
  doesn't speak the kitty keyboard protocol; this keeps the Shift+Enter contract above working.
  (The server also `tokenize`s the `cmd` string respecting quotes, so a quoted multi-word command —
  `bash -c "…"` — stays one argument.)

## Security

The server runs **unauthenticated** PTYs and the default `CMD` includes
`--dangerously-skip-permissions`. It binds to `127.0.0.1` deliberately. Do not change the bind
address or remove that intent without adding auth + TLS (and dropping the dangerous flag). All
local REST endpoints (the hook bus, the ops/memory bus, etc.) stay bound to `127.0.0.1`. Escape all
vault/LLM-derived text rendered in indexes/the gallery/the graph. No Anthropic API key is used
anywhere; never invoke `claude -p`.

## Design reference

`docs/superpowers/specs/2026-06-12-flat-vault-multiproject-memory-gallery-design.md` (Draft v4) is
the approved design behind the current flat-vault Agent Control Tower; it supersedes the earlier
`2026-06-12-frontend-rewrite-and-agent-dashboard-design.md` (v3.3). The implementation plans are
`docs/superpowers/plans/2026-06-13-{1..4}-*.md` (build order 1 → 2 → 3 → 4). **All four plans are
built and green** (flat vault + rehydration; running-log memory; feature-first Slate frontend;
multi-type artifacts + global Gallery + degrade-safe thumbnails + flat roll-ups). Artifacts are
**multi-type** (`html · md · json · svg · image`): registration/indexing widen to a dir-scan +
entry-pick (`lib/artifacts/types.js#typeOf`), the **Gallery** rail view (`web/src/pages/GalleryPage.tsx`)
is a facet sidebar + thumbnail grid backed by `web.json.artifacts{}`, and one shared
`<ArtifactViewer>` is reused inline in the session tab and inside a single overlay
`<ArtifactDrawer>` (gallery + feature/project tabs). The artifact file route is **flat 3-segment**
`/api/artifacts/file/<session>/<slug>/<entry...>`; thumbnails render headless via Playwright
(gated on availability + `FLEET_DISABLE_THUMBNAILS`, degrading to a type-badge card). The one-time
migrator from plan 1 was **removed** (fresh start, no data migration). `docs/superpowers/plans/
PROGRESS.md` is the durable build log.
