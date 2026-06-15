# Agent Control Tower — Claude Code over the web

Run and supervise many Claude Code (or any interactive CLI) sessions from a single
browser tab. Each session is a real pseudo-terminal (`node-pty`); xterm.js renders
it; one multiplexed WebSocket carries keystrokes and output both ways.

The defining property: **PTYs are owned by the server, not by any browser
connection.** Sessions keep running in the background when you switch away, survive a
page refresh, and survive a dropped socket (the client reconnects and re-subscribes
without losing or duplicating scrollback). A *server* restart still ends the live
PTYs — but each session's identity, scope, and conversation are restored and reopen
with `claude --resume`.

The browser shell is a **React + TypeScript + Tailwind** single-page app: a feature
avatar **rail** + global views, a project-grouped **Feature → Session** tree, the live
**terminal**, and a right panel of **Artifacts · Notes · Memory**. The server backs it
with a flat, scope-as-data **vault** on disk and a per-turn running-log **memory**
injected into live sessions.

> For the full architecture and design invariants, read **[`CLAUDE.md`](CLAUDE.md)**
> and the design doc under **[`docs/superpowers/specs/`](docs/superpowers/specs/)**.

---

## 1. Prerequisites

| Requirement | Notes |
|-------------|-------|
| **Node.js ≥ 20** (tested on 22) | The server runs as TypeScript via `tsx`; the web app builds with Vite 5. |
| **npm** | Comes with Node. (`package-lock.json` is committed — use `npm ci` for a reproducible install.) |
| **A C/C++ toolchain** | `node-pty` is a native module compiled on first `npm install`. See [§7](#7-building-node-pty). |
| **The `claude` CLI** | The default per-session command is `claude …`, so [Claude Code](https://docs.claude.com/en/docs/claude-code) must be installed and on your `PATH`. **No Anthropic API key is used by this server** — it drives the `claude` binary directly. To try the app without Claude, override the command (`CMD=bash npm start`). |
| **Chromium (for tests / thumbnails)** | `npx playwright install chromium` — needed for the e2e suite and for artifact thumbnail rendering (thumbnails degrade gracefully to a type badge if absent). |

---

## 2. Quick start

```bash
git clone <this-repo> agent-tower && cd agent-tower
npm install          # installs deps incl. node-pty (native — compiles on first run)
npm run build        # Vite builds web/ → public/  (must run before npm start)
npm start            # → http://127.0.0.1:3000
```

Open **http://127.0.0.1:3000**, pick a project from the rail, and you're in a live
session. The project rail is pre-filled from `~/.claude/projects/` — every directory
you've already run Claude in (true paths recovered from the `cwd` recorded in each
project's transcripts).

> **First run:** if the rail is empty, you haven't run `claude` anywhere yet. Add a
> project explicitly with a [`projects.json`](#5-customizing-the-project-list) or the
> in-app "Add project" picker.

---

## 3. Development

```bash
npm run dev          # Vite dev server (HMR) on :5173, proxies /api + WS to :3000
                     # run this ALONGSIDE `npm start`
```

Edit `web/` with hot reload while `npm start` serves the API and PTYs.

**The green gate** — run all four before pushing:

```bash
npm run typecheck                              # tsc over server/**/*.ts
(cd web && npx tsc -p tsconfig.json --noEmit)  # the web app's own typecheck
npm run build                                   # Vite production build
npm test                                        # Playwright e2e suite
```

Both typechecks matter: `tsx`/Vite don't typecheck, so a wrong call-site compiles
clean — only `tsc` catches it. Testing is **end-to-end only (Playwright) — no TDD, no
unit tests** (see [§6](#6-tests)).

---

## 4. Configuration (environment variables)

All configuration is via environment variables — there is no `.env` auto-loading, so
export them or prefix the command:

```bash
PORT=8080 TOWER_VAULT_DIR=/tmp/tower-vault npm start
```

### 4a. User-configurable

| Env var | Default | Purpose |
|---------|---------|---------|
| `CMD` | `claude --dangerously-skip-permissions --ide` | Default command run inside each PTY. A project's `cmd` (in `projects.json`) overrides it. Set `CMD=bash` to use the app as a plain web terminal. |
| `TOWER_RESUME_CMD` | `"$CMD --resume"` | Base command used when reopening a session for a saved transcript. **Derived from `CMD`** so any flag you add to `CMD` flows through automatically. |
| `TOWER_OPS_CMD` | falls back to `CMD` | Command for the internal **ops pool** sessions (maintenance agents). When it's `claude`, `--plugin-dir <repo>/skills/tower-ops` is appended automatically. |
| `PORT` | `3000` | HTTP + WebSocket port. |
| `HOST` | `127.0.0.1` | Bind address. **Loopback by default on purpose** (see [§8 Security](#8-security)). `HOST=0.0.0.0` exposes it on the LAN — only on a fully trusted network. |
| `ENABLE_TOOL_SEARCH` | `true` | Passed into the PTY env for Claude's tool-search. |
| `TOWER_VAULT_DIR` | `~/.agent-tower/vault` | Root of the on-disk vault (per-session `meta.json`, features, memory, artifacts, derived `web.json`). Point it at a temp dir for a throwaway instance. |
| `TOWER_PROJECTS_JSON` | `<repo>/projects.json` | Path to the optional [project-override file](#5-customizing-the-project-list). |
| `TOWER_OPS_CAP` | `3` | Global concurrency cap for the ops orchestrator. |
| `TOWER_CONSOLIDATE_N` | `40` | Memory-consolidation threshold (the `tower-consolidate` op fires once a scope exceeds this many live notes). |
| `TOWER_DISABLE_THUMBNAILS` | _(unset)_ | Set to `1` to skip headless-Playwright artifact thumbnails (they degrade to a type-badge card). |
| `TOWER_IDLE_MS` | `300000` (5 min) | Silence after which a **`working`** session's *status* decays to `idle`. **Status only — the PTY keeps running**; this does not kill anything. |
| `TOWER_IDLE_TICK_MS` | `30000` | How often the idle-status check runs. |
| `TOWER_GRAPHIFY_FANOUT` | `4` | Parallelism cap for the memory-graph rebuild. |
| `TOWER_GRAPH_IDLE_MS` | `60000` | Idle wait before a queued graph-rebuild op runs. |
| `TOWER_GRAPH_IDLE_RETRY_MS` | `120000` | Retry wait if the graph rebuild can't run yet. |

### 4b. Server-injected (do **not** set by hand)

These are written into each PTY's environment at spawn so session-aware skills, hooks,
and the bundled MCP server can reach the local server and know their own identity.
Setting them yourself will misroute sessions.

| Env var | Value |
|---------|-------|
| `TOWER_REPO` | Absolute path to **this** repo — lets the committed `.mcp.json` reference the MCP server portably (see [§9](#9-no-hardcoded-paths)). |
| `TOWER_PROJECT` | Project segment (`pseg`). |
| `TOWER_FEATURE` | Feature id (`fid`). |
| `TOWER_SESSION` | The session's registry UUID. |
| `TOWER_ARTIFACTS_DIR` | The session's artifacts directory. |
| `TOWER_NOTIFY_URL` | `http://127.0.0.1:$PORT` — the local REST bus skills/hooks `curl`. |
| `TOWER_OP_ID`, `TOWER_OP_ARGS` | Ops-pool sessions only: the op id and its JSON args. |

---

## 5. Customizing the project list — `projects.json` (optional)

Drop a `projects.json` at the repo root (or point `TOWER_PROJECTS_JSON` elsewhere) to
rename a project, give one a custom command, or list a directory you haven't run
Claude in yet:

```json
[
  { "name": "My API", "path": "/abs/path/to/api", "cmd": "claude --resume" },
  { "name": "Scratch shell", "path": "/abs/path/to/anywhere", "cmd": "bash" }
]
```

Entries are merged over the `~/.claude/projects/` scan (matched by `path`). Adding a
directory in-app (`add-dir`) auto-tracks it here too. The file is **not** committed —
paths are machine-specific.

---

## 6. Tests

End-to-end only (Playwright):

```bash
npx playwright install chromium   # one-time
npm test                          # full suite (test/e2e/*.spec.js)
npm run test:headed               # same, with a visible browser
```

The suite boots the **real** server (`tsx server/index.ts`) on an ephemeral port with
a deterministic command (`cat`/`bash`, never interactive `claude`) and a hermetic temp
vault. Expensive/external things (graphify, the artifact skill, LLM ops) run from
recorded fixtures, never live.

---

## 7. Building node-pty

`node-pty` is a native module, so the first `npm install` compiles it. You need a
toolchain:

- **macOS:** Xcode command-line tools — `xcode-select --install`
- **Debian/Ubuntu:** `sudo apt install -y build-essential python3`
- **Windows:** Visual Studio Build Tools (C++ workload), or `npm install --global windows-build-tools`

---

## 8. Security

This server runs **unauthenticated** PTYs, and the default `CMD` includes
`--dangerously-skip-permissions` — anyone who can reach the port gets a live
Claude/shell session on your machine that acts with **no approval prompts**. It binds
to `127.0.0.1` deliberately. All local REST/WS buses stay on loopback.

**Before exposing it anywhere** (reverse proxy, tunnel, LAN, `HOST=0.0.0.0`): add auth
+ TLS and drop the dangerous flag (e.g. `CMD=claude npm start`). The server prints a
loud warning when `HOST` is not loopback.

No Anthropic API key is used anywhere; the server never invokes `claude -p`.

---

## 9. No hardcoded paths

Project-local config files stay portable so the repo works on any clone:

- **`.claude/settings.json`** references hooks via `${TOWER_REPO:-$CLAUDE_PROJECT_DIR}/hooks/…`.
  The hooks live in **this** repo, but a spawned session's cwd is the *user's* project, so
  `$CLAUDE_PROJECT_DIR` alone would resolve to the wrong place — the injected `TOWER_REPO`
  pins them to the tower repo (with a `$CLAUDE_PROJECT_DIR` fallback for a `claude` launched
  directly in this repo).
- **`.mcp.json`** references the bundled MCP server as
  `${TOWER_REPO:-.}/mcp/tower-mcp.js`. The server injects `TOWER_REPO` (the absolute
  repo path) into every PTY, so the path resolves on any machine; the `:-.` fallback
  lets a `claude` session launched directly in the repo root resolve it too.

The only machine-specific file, `.claude/settings.local.json`, is git-ignored.

---

## 10. How it works

```
browser (one xterm.js per session)         server/ (tsx)
  keypress ─► {input,  sessionId}   ─►  sessions[id].pty.write()        ─► claude
  xterm.write ◄─ {output, sessionId} ◄─ pty.onData ─► ring buffer + broadcast
  attach   ─► {attach, sessionId}   ─►  replay buffer ONCE, then stream live
  resume   ─► {resume, sessionId}   ─►  re-subscribe live, NO replay (reconnect)
  resize   ─► {resize, sessionId}   ─►  sessions[id].pty.resize(cols, rows)
```

PTYs live in a server-side registry independent of any socket, so they run in the
background and survive page reloads and socket drops. Output is forwarded raw (it's
already ANSI/VT that xterm understands) and retained per session in a bounded ring
buffer for replay. The vault is flat and **scope is data, not path** — a session's
`project`/`feature` are fields in its `meta.json`; the `web.json` index is **derived**
and rebuilt from disk on every boot, so an interrupted write is never authoritative.

### Project layout

```
server/   TypeScript server (boot, registry, ws, routes/, ops/) — run via tsx
lib/      CommonJS vault + memory + ops + artifacts logic (lib/vault/*, lib/ops/*, …)
web/      React + TS + Tailwind SPA, built by Vite into public/
mcp/      tower-mcp.js — thin stdio MCP facade over the localhost REST bus
hooks/    Claude Code hook scripts wired by .claude/settings.json
skills/   tower-ops & tower-user — repo-local Claude Code plugins
test/     Playwright e2e suite + helpers
docs/     design specs & implementation plans
```

For the API surface (REST routes + WebSocket message types) and the deeper invariants,
see [`CLAUDE.md`](CLAUDE.md).
