# Agent Control Tower — Claude Code over the web

Run and supervise multiple Claude Code (or any interactive CLI) sessions from a
browser tab. The shell is an **avatar rail** of projects, a **Feature→Session
tree**, the live **terminal**, and a tabbed right panel. Each session is a real
pseudo-terminal (`node-pty`); xterm.js renders it; one multiplexed WebSocket
carries keystrokes and output both ways.

Sessions are owned by the **server**, not by any browser connection, so they keep
running in the background when you switch away and survive a browser refresh — and
now survive a *socket drop* too (the client reconnects and re-subscribes without
losing or duplicating scrollback).

> **Status:** all five modules are built and pass an end-to-end suite (111 Playwright
> tests). (1) Shell & sessions, (2) Vault, memory & event bus, (3) Artifacts,
> (4) Ops system, (5) Graph, dashboard & insights. The right-panel tabs (Artifacts ·
> Notes · Diff · Cost · Files · Memory) and the Home/Memory-graph/Vault/Ops/Inbox
> pages are live; see `docs/superpowers/plans/` for the per-module plans. One caveat:
> the Cost tab's per-token **price magnitudes are placeholders** (no authoritative
> price source was available at build time) — the usage parsing and math are real, so
> swap in real numbers in `lib/priceTable.js`.

## Run

```bash
npm install        # installs deps incl. node-pty (native — needs a C/C++ toolchain; see below)
npm run build      # Vite builds the web/ React app into public/
npm start          # http://127.0.0.1:3000
```

Open http://127.0.0.1:3000, pick a project from the rail, and you're in a session.
For frontend development with hot reload, run `npm run dev` (Vite, proxies `/api`
and the WebSocket to the `npm start` server) alongside `npm start`.

## Frontend

The UI is a **React + TypeScript + Tailwind** app under `web/`, built by Vite into
`public/` (which the `server/` app serves statically). It uses the **Phosphor** theme — a
dark, terminal-native green-phosphor console where the terminal and the app are one
surface (mono type everywhere, 1px-bordered buttons, no glow/scanlines).

- **One terminal per session, all kept alive.** Switching sessions is instant
  show/hide; background sessions keep running and keep their scrollback.
- **Shift+Enter inserts a newline** (Claude reads plain Enter as submit).
- **⌘K** opens a fuzzy project/session switcher.

## Sessions, projects & features

- The rail is prefilled from `~/.claude/projects/` — every project you've run Claude
  in (true paths recovered from the `cwd` recorded in each project's transcripts).
- Sessions are organized **Project → Feature → Session**; a session defaults to the
  `Unfiled` feature and a `"<feature> · S<n>"` name. After its first idle ("Stop"),
  it auto-names from your first prompt; renaming pins a manual name that auto-naming
  never overwrites. Rename in the UI or with the `/rename <title>` command.
- **Refresh-safe and reconnect-safe:** reloading re-lists running sessions and
  reattaches; a dropped socket reconnects via `resume` (no scrollback duplication).
  A *server* restart still ends all sessions.

### Customizing the project list — `projects.json` (optional)

Add a `projects.json` at the repo root to rename a project, give one a custom
command, or list a project you haven't run Claude in yet:

```json
[
  { "name": "My API", "path": "/home/me/code/api", "cmd": "claude --resume" },
  { "name": "Scratch shell", "path": "/home/me", "cmd": "bash" }
]
```

Entries merge over the scan (matched by `path`). `add-dir` auto-tracks new
directories here too.

## Configure

| Env var              | Default                                       | Purpose |
|----------------------|-----------------------------------------------|---------|
| `CMD`                | `claude --dangerously-skip-permissions --ide` | Default per-session command (the `clauded` alias). A project's `cmd` overrides it. |
| `ENABLE_TOOL_SEARCH` | `true`                                        | Passed through to Claude (part of the `clauded` alias). |
| `PORT`               | `3000`                                        | HTTP/WS port. |
| `TOWER_VAULT_DIR`    | `~/.agent-tower/vault`                              | Root of the on-disk vault (per-session `meta.json`, future memory/artifacts). |
| `TOWER_RESUME_CMD`   | `claude --resume`                             | Base command used when `/resume` spawns a new session for a transcript. |
| `TOWER_OPS_CAP`      | `3`                                           | Global concurrency cap for the ops orchestrator (the `internal` pool). |
| `TOWER_OPS_CMD`      | `CMD`                                          | Command for ops-pool sessions; `--plugin-dir <repo>/skills/tower-ops` is appended automatically when it's `claude`. |
| `TOWER_CONSOLIDATE_N`| `40`                                          | Memory consolidation threshold (`tower-consolidate` archives once a scope exceeds it). |

Each PTY is spawned with `TOWER_PROJECT`, `TOWER_FEATURE`, `TOWER_SESSION` (the
registry id), `TOWER_ARTIFACTS_DIR`, and `TOWER_NOTIFY_URL` in its environment so
session-aware skills and hooks can reach the local server. Ops-pool sessions
additionally get `TOWER_OP_ID`, `TOWER_NOTIFY_URL`, and `TOWER_OP_ARGS` (JSON).

### Ops system (Module 4)

A single in-process **ops orchestrator** runs maintenance work as named *ops*. It is
**op-agnostic**: handlers register by name (`orchestrator.registerOp(name, handler)`)
and the engine owns one-per-scope-path locks, a FIFO queue, the `TOWER_OPS_CAP`
concurrency cap, and retry-with-backoff (`failed` → retried → `needs-you`). The
sentinel scope `'global'` locks exclusively against everything.

- **Mechanical ops** (`move`, `merge`, `archive`, `rebuild-indexes`) run instantly as
  server code, asserting an on-disk / manifest result.
- **Semantic ops** (`summarize`, `rehome-memory`, `consolidate`, `reconcile`) spawn a
  pooled Claude Code session in the `internal` reserved project (cwd = vault root)
  that runs a `/tower-*` skill and `curl`s `POST /api/ops/:id/complete` when done —
  **no API key, no `claude -p`**.

The four `tower-*` skills ship as a **repo-local Claude Code plugin** at
[`skills/tower-ops/`](skills/tower-ops/) (a `.claude-plugin/plugin.json` manifest +
`skills/<name>/SKILL.md`). Ops-pool sessions load them via `claude … --plugin-dir
skills/tower-ops`, so the server **never** touches the user's global `~/.claude`.
The `internal` reserved project + its ops sessions live in the registry but are
hidden from `GET /api/projects` and `GET /api/sessions` (they surface only via the
ops API).

## API

| Method | Route | Purpose |
|--------|-------|---------|
| GET    | `/api/projects` | Picker list (`.claude` scan + `projects.json`). |
| GET    | `/api/sessions` | Running sessions (used to rebuild after reload). |
| POST   | `/api/sessions` | Start a session: `{ path, name?, cmd?, project?, feature? }`. |
| DELETE | `/api/sessions/:id` | Kill a session. |
| POST   | `/api/sessions/:id/rename` | `{ name }` → manual name; broadcasts `renamed`. |
| POST   | `/api/sessions/:id/move` | `{ project?, feature? }` → re-scope + move the vault folder. |
| POST   | `/api/sessions/:id/duplicate` | New session in the same scope. |
| POST   | `/api/sessions/:id/restart` | Kill + respawn, keeping the same id + `meta.json`. |
| POST   | `/api/sessions/:id/add-dir` | `{ dir }` → record + auto-track the dir as a project. |
| POST   | `/api/sessions/:id/resume` | `{ transcriptId }` → focus the live session for it, else spawn `claude --resume`. |
| GET/POST | `/api/features` | List (`?project=<path>`) / create (`{ project, name }`) features. |
| POST   | `/api/sessions/:id/status` | Hook bus: `{ status, source? }` → updates status, runs first-Stop naming. |
| POST   | `/api/sessions/:id/transcript` | Hook bus: `{ transcriptId, source }` → session↔transcript map. |
| GET/POST | `/api/ops` | List `{ running, queue, recent }` / enqueue `{ name, scope, args?, triggeredBy? }` (400 on unknown op). |
| POST   | `/api/ops/:id/retry` | Re-run a `needs-you`/`failed` op (resets the retry budget). |
| POST   | `/api/ops/:id/complete` | Local-bus completion callback the `tower-*` skills curl: `{ ok, error?, digest?, scopeDir? }` (server writes the digest under the op's lock). |
| POST   | `/api/ops/:id/log` | `{ line }` → append a log line to the op. |
| GET    | `/api/conflicts` | List memory conflicts (`{ id, scope, winner, loser, ...Title, ...Created, resolved }`). |
| POST   | `/api/conflicts/:id/resolve` | `{ choice: 'keep-winner'\|'keep-loser'\|'write-your-own'\|'reconcile', text?, title? }`; mechanical `superseded-by` annotation (never deletes) or enqueues a `reconcile` agent op. |

WebSocket messages are session-tagged. Client → `attach | input | resize | detach |
resume`; server → `output | exit | renamed | status | tree | op` (`op` broadcasts
every ops state change to all sockets). On `attach` the server
replays buffered scrollback once, then streams `output`; `resume` re-subscribes to
live output **without** a replay (used on reconnect, since the client already holds
scrollback).

## Tests

End-to-end only (Playwright) — **no TDD, no unit tests**:

```bash
npx playwright install chromium   # one-time, for the browser specs
npm test                          # full suite (test/e2e/*.spec.js)
```

The suite boots the real `server/` app (`tsx server/index.ts`) on an ephemeral port with a deterministic
command (`cat`/`bash`, never interactive `claude`) and a hermetic temp vault. The
MVP terminal contract is locked in `mvp-contract.spec.js`; the React port is gated
by `terminal-browser.spec.js` and `shell-layout.spec.js`.

## Build prerequisites for node-pty

`node-pty` is a native module, so the first `npm install` compiles it:
- **macOS:** Xcode command line tools (`xcode-select --install`)
- **Debian/Ubuntu:** `sudo apt install -y build-essential python3`
- **Windows:** `npm install --global windows-build-tools` (or VS Build Tools)

## ⚠️ Security

This server runs **unauthenticated** PTYs. Anyone who can reach the port gets live
Claude/shell sessions on your machine, and the default `CMD` includes
`--dangerously-skip-permissions`, so they act with no approval prompts. It binds to
`127.0.0.1` on purpose. Before exposing it anywhere (reverse proxy, tunnel, LAN),
add auth + TLS and drop `--dangerously-skip-permissions` (e.g. `CMD=claude npm start`).

## How it works

```
browser (one xterm.js per session)        server/ (tsx)
  keypress ─► {input, sessionId}    ─►  sessions[id].pty.write()       ─► claude
  xterm.write ◄─ {output, sessionId} ◄─ pty.onData ─► ring buffer + broadcast
  attach   ─► {attach, sessionId}   ─►  replay buffer once, then stream live
  resume   ─► {resume, sessionId}   ─►  re-subscribe live, NO replay (reconnect)
  resize   ─► {resize, sessionId}   ─►  sessions[id].pty.resize(cols, rows)
```

PTYs live in a server-side registry independent of any socket, so they run in the
background and survive page reloads and socket drops. Output is forwarded raw (it's
already ANSI/VT that xterm understands) and retained per session in a bounded buffer
for replay. Per-session `meta.json` and a rebuildable `manifest.json` live in the
vault; the manifest is always re-derived from disk on startup, so an interrupted
write is never authoritative.
