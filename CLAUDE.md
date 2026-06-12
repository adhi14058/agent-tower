# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A server that runs multiple Claude Code (or any interactive CLI) sessions, each in a real
pseudo-terminal (`node-pty`), and exposes them in a browser via xterm.js over a WebSocket.
The defining property: **PTYs are owned by the server, not by any browser connection**, so
sessions keep running in the background and survive a page refresh.

The browser is now a **React + TypeScript + Tailwind** single-page app (the "Agent Control
Tower" shell): an avatar rail, a Feature→Session tree, the terminal, and a tabbed right panel.
The panel's tab *contents* (Artifacts · Notes · Diff · Cost · Files · Memory) are **labeled
stubs** in this module — they are filled by later plans (see `docs/superpowers/plans/`). The
server has been extended into the shared foundation those plans consume: an enriched session
registry with a per-session `meta.json` in an on-disk vault, an atomic writer, a
rebuildable-from-disk `manifest.json`, a session↔transcript map, `FLEET_*` env injected at PTY
spawn, and client-driven `resume` reconnection.

## Commands

```bash
npm install                 # installs deps incl. node-pty (native — needs a C/C++ toolchain; see README)
npm run build               # Vite builds the web/ React app into public/  (run before npm start)
npm start                   # node server.js → http://127.0.0.1:3000  (serves the built public/)
npm run dev                 # Vite dev server with HMR + /api & WS proxy to :3000 (run alongside npm start)
npm test                    # Playwright end-to-end suite (test/e2e/*.spec.js)
```

Testing is **end-to-end only — no TDD, no unit tests**. `test/helpers/server.js` boots the real
`server.js` on an ephemeral port with a deterministic `CMD` (e.g. `cat`, never interactive
`claude`) and a hermetic temp vault; `test/helpers/ws.js` is a small ws client for protocol
assertions. Expensive/external things (graphify, the real artifact skill, LLM ops) are exercised
with recorded fixtures, never live.

Config via env vars: `CMD` (default per-session command, the `clauded` alias
`claude --dangerously-skip-permissions --ide`), `ENABLE_TOOL_SEARCH` (default `true`),
`PORT` (default `3000`), `FLEET_VAULT_DIR` (vault root, default `~/.fleet/vault`),
`FLEET_RESUME_CMD` (base command for `/resume` spawn, default `claude --resume`).

## Architecture

The server side: `server.js` (registry + REST + WS), `lib/projects.js` (project + feature
discovery), `lib/vault/*` (paths, atomic writer, `meta.json`, manifest, naming). The frontend:
the `web/` React/TS app, built by Vite into `public/` (served by the existing `express.static`).
Read the server files before changing the session lifecycle — the invariants below are split
across them.

### Session registry decoupled from sockets (`server.js`)

`sessions: Map<id, { id, projectPath, projectName, label, pty, buffer, clients:Set<ws>,
project, feature, session, cwd, status, cost, meta, transcriptId, cmd }>` is the source of
truth. A PTY is killed **only** on explicit `DELETE /api/sessions/:id` or its own `onExit` —
never on WebSocket close. `ws.on('close')` just removes the socket from each session's
`clients` set. This decoupling is the core design; preserve it. (`onExit` also guards against a
`restart`-replaced session: a killed PTY only deletes the registry entry if it's still the same
object.)

Each session retains a bounded ring buffer of raw output (`BUFFER_LIMIT`, ~1.5 MB, last-N
bytes) so a newly attached client can be shown scrollback.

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

### Vault, meta.json, and the rebuildable manifest (`lib/vault/*`)

Sessions live under `vault/projects/<project>/features/<feature>/sessions/<id>/` (one global
vault keyed by `FLEET_VAULT_DIR`). Every session gets a `meta.json` (the verbatim §4 shape:
`id, name, name_source, tags, status, cost, cwd, transcriptId, added_dirs, shareMemory,
createdAt`). **Structural disk writes go through `lib/vault/atomic.js`** (`atomicWrite` =
write `*.tmp` then `rename`). `manifest.json` is **derived, never authoritative**:
`rebuildManifest()` scans the vault on startup, discarding any stray `*.tmp` (interrupted
writes) and reconciling orphans (invariant 12). `FLEET_*` env (`FLEET_PROJECT`, `FLEET_FEATURE`,
`FLEET_SESSION` = the registry UUID, `FLEET_ARTIFACTS_DIR`, `FLEET_NOTIFY_URL`) is injected at
`pty.spawn`; `spawnSession` also accepts an `env?` passthrough so later plans can inject
`FLEET_OP_*`. Naming: a session starts `"<feature> · S<n>"` (`name_source:'default'`); the first
`Stop` (a `POST /api/sessions/:id/status {status:'idle'}` from the hook) runs a one-shot
heuristic (`lib/vault/naming.js`) deriving a label from the transcript's first user prompt
(`name_source:'auto'`) — it **never** overwrites a `manual` name.

### Recovering real project paths + features (`lib/projects.js`)

The picker lists projects from `~/.claude/projects/`, which has one folder per project named
by the absolute path with `/`→`-`. That encoding is **lossy** (real dir names contain dashes
too), so folder names can't be decoded. Instead, each folder holds `.jsonl` transcripts whose
records carry a `"cwd"` field — the true path. `cwdFromTranscript` chunk-reads a transcript
until it finds the first `cwd` (it can sit past 64 KB behind a large SessionStart attachment,
so neither a single small read nor reading the whole multi-MB file is right). The scan is
cached for 10 s. An optional `projects.json` (`[{ name?, path, cmd? }]`, path overridable via
`FLEET_PROJECTS_JSON`) is layered on top by `path`. `trackProject` upserts into it (used by
add-dir auto-track); `listFeatures` scans a project's vault `features/` folders (always
including `Unfiled`).

### Ops orchestrator + conflicts (`lib/ops/*`, `lib/conflicts.js`)

`lib/ops/orchestrator.js` is a single in-process, **op-agnostic** engine: handlers register
by name via `orchestrator.registerOp(name, handler)`, and the engine owns **one-per-scope-path
locks** (`lib/ops/locks.js` — segment-wise overlap, NOT string-prefix; sorted acquisition for
deadlock-freedom), a FIFO `queue`, a global concurrency `cap` (`FLEET_OPS_CAP`, default 3), and
retry-with-backoff (`failed` → re-queued → `needs-you` after the budget). The sentinel scope
`'global'` overlaps everything (its lock is exclusive) — that's how **Module 5 registers
`rebuild-graph` with `scope:'global'` and zero engine edits**. Mechanical handlers
(`move`/`merge`/`archive`/`rebuild-indexes`) resolve their promise = success; **semantic**
handlers (`summarize`/`rehome-memory`/`consolidate`/`reconcile`) return a *never-resolving*
promise and are settled only by `complete()`/`fail()` from `POST /api/ops/:id/complete`. Semantic
ops spawn a pooled session in the **`internal` reserved project** (`lib/ops/internalProject.js`,
cwd = vault root) that runs a `/fleet-*` skill and curls the completion bus — **no API key, no
`claude -p`** (invariant 8). The four `fleet-*` skills are a **repo-local plugin**
(`skills/fleet-ops/`, `.claude-plugin/plugin.json` + `skills/<name>/SKILL.md`) loaded via
`claude … --plugin-dir skills/fleet-ops`, so the user's global `~/.claude` is never touched.
Ops sessions carry the `FLEET_OP_*` env + a `reserved` flag; the `internal` project and reserved
sessions are filtered out of `GET /api/projects` and `GET /api/sessions`. `lib/conflicts.js`
detects conflicts (a note's `supersedes` field) and resolves them mechanically: `keep-winner`/
`keep-loser` write a `superseded-by`+`superseded-at` annotation on the losing note (atomic
temp+rename), `write-your-own` writes a new superseding note + annotates both, `reconcile`
annotates nothing and enqueues a `reconcile` agent op. **Nothing is ever hard-deleted (invariant
9).** After a mechanical annotation the server rebuilds the session digest (`rebuildSessionDigest`,
which excludes `superseded-by` notes) so the digest measurably changes.

### Frontend: one terminal per session, all kept alive (`web/`)

Every session gets its own xterm.js `Terminal`, all mounted in the DOM simultaneously;
inactive ones are hidden via **visibility (a `hidden` CSS class), not `display:none`**, so they
keep their layout size and `fit()` stays correct. The `Terminals`, menu bar, and panel stay
mounted even when a global view (Home/Memory/…) is showing — global views render as an overlay
— so navigating away never disposes a terminal (which would suppress the attach-once replay on
return). After replay, activation, or window resize, the client nudges the PTY with a `resize`
so Claude's TUI repaints at the real width. `useFleetSocket` is the single multiplexed socket;
consumers subscribe via `onMessage(type, handler)`. The UI is built with the **Phosphor** theme
(dark, terminal-native, mono everywhere, 1px-bordered buttons, no glow/scanlines — spec
Appendix A) via the `frontend-design` skill.

### Two terminal-behavior subtleties (don't "clean these up")

- **Shift+Enter = newline.** Claude reads plain `\r` as submit and `ESC+CR` (`\x1b\r`) as a
  literal newline. The terminal component intercepts Shift+Enter and sends `\x1b\r` (with
  `preventDefault` so the hidden textarea doesn't also emit a submitting `\r`).
- **`server.js` deletes `TERM_PROGRAM` from the child env** so Claude stays in its default
  input mode regardless of what launched the server. The browser's xterm.js is the real
  terminal and doesn't speak the kitty keyboard protocol; this keeps the Shift+Enter contract
  above working. (`server.js` also `tokenize`s the `cmd` string respecting quotes, so a quoted
  multi-word command — `bash -c "…"` — stays one argument.)

## Security

The server runs **unauthenticated** PTYs and the default `CMD` includes
`--dangerously-skip-permissions`. It binds to `127.0.0.1` deliberately. Do not change the
bind address or remove that intent without adding auth + TLS (and dropping the dangerous flag).
All new local REST endpoints (the hook bus, etc.) stay bound to `127.0.0.1`. No Anthropic API
key is used anywhere; never invoke `claude -p`.

## Design reference

`docs/superpowers/specs/2026-06-12-frontend-rewrite-and-agent-dashboard-design.md` (v3.3) is the
approved design behind the Agent Control Tower; `docs/superpowers/plans/2026-06-12-{1..5}-*.md`
are the implementation plans (build order 1 → 2 → (3 ∥ 4) → 5). The earlier
`2026-06-11-vscode-multisession-design.md` is the original multi-session MVP design.
