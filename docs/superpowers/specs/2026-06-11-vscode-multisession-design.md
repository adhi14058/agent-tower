# Multi-session VSCode-like layout for Claude Web Terminal

Date: 2026-06-11
Status: Approved (design)

## Problem

Today the app is a single full-screen terminal. Opening the page drops you into
exactly one Claude Code session: `server.js` spawns one PTY per WebSocket
connection and kills it when the socket closes. There is no concept of multiple,
named, persistent sessions.

We want a VSCode-like layout: a left panel listing open sessions, a right panel
showing the active session, and a "New session" affordance that starts a session
in a chosen project.

## Requirements (decided)

1. **Background persistence + full restore.** Switching away from a session keeps
   its PTY running; switching back shows its complete scrollback.
2. **New sessions are launched from a preset project list.** The list is prefilled
   by scanning `~/.claude/projects/` (every project you've run Claude in), and can
   be augmented/overridden by a hand-edited `projects.json`.
3. **Server-owned registry that survives a browser refresh.** PTYs outlive the
   page; a reload re-lists running sessions and reattaches. (A *server process*
   restart still loses sessions — out of scope.)
4. **Multiple sessions per project** are allowed; each gets a unique id and an
   auto label.

## Recovering real project paths

`~/.claude/projects/` contains one folder per project, named by the project's
absolute path with `/` replaced by `-`. That encoding is **lossy** (a real dir
like `claude-over-web` also contains dashes), so folder names cannot be decoded
reliably. Instead, each folder holds `.jsonl` transcript files whose entries carry
a `"cwd"` field with the true absolute path. We read the first `cwd` we find in
any transcript in the folder. Folders with no readable `cwd` are skipped.

## Architecture (Approach A: registry + multiplexed WS + REST control)

### Server (`server.js` + `lib/projects.js`)

- `lib/projects.js`: scans `~/.claude/projects/`, extracts each project's `cwd`
  from a transcript, returns `[{ name, path }]`. Merges entries from an optional
  `projects.json` (`[{ name, path, cmd? }]`) so users can rename, add a custom
  command, or list projects not in `.claude`. One clear job: produce the project
  list.
- Session registry: `sessions: Map<id, { id, projectPath, label, pty, buffer,
  clients: Set<ws> }>`.
- Each session's PTY spawns with `cwd = projectPath` and `cmd` = the project's
  `cmd` or the global `CMD` default. The PTY is **never killed on WebSocket
  close** — only on explicit `DELETE` or its own exit. (Removes today's
  `ws.on('close', () => term.kill())`.)
- `pty.onData` appends to a capped ring buffer (≈ last 1–2 MB of raw output) and
  broadcasts `{type:'output', sessionId, data}` to that session's attached clients.

### Protocol

REST (control + reload):
- `GET  /api/projects`          → live `.claude` scan merged with `projects.json`.
- `GET  /api/sessions`          → `[{id, projectPath, label}]` to rebuild sidebar.
- `POST /api/sessions {path}`   → spawn PTY in `path`, return the session.
- `DELETE /api/sessions/:id`    → kill PTY, drop session.

WebSocket (one per page, session-tagged):
- client → `{type:'attach', sessionId}`  — server replays the ring buffer (full
  scrollback) then live-streams.
- client → `{type:'input', sessionId, data}`
- client → `{type:'resize', sessionId, cols, rows}`
- server → `{type:'output', sessionId, data}`

### Client (`public/index.html` + `app.js` + `styles.css`)

- Flex split: left sidebar + right main.
- Sidebar: header with a `＋ New session` button (the "correct place" — top of the
  sessions panel, VSCode-style). Clicking it opens a project picker from
  `GET /api/projects`; choosing one `POST`s a session and focuses it. Below, the
  session list: one row per open session with its label, active highlight, and a
  `×` close button (`DELETE`). Clicking a row activates it.
- Main: one xterm instance per open session, kept in the DOM; only the active one
  is shown (others hidden). Output is written into a session's xterm even when
  hidden, preserving scroll position. On activate: show, `fit()`, send `resize`.
  Empty state (no sessions) shows a centered "Pick a project to start" with the
  same picker.
- Auto labels: project basename, with ` (2)`, ` (3)` suffixes for additional
  sessions in the same project.
- Shift+Enter → newline behavior (`\x1b\r`) is preserved per session.

## Persistence model

Sessions live in server memory. Browser refresh: client calls `GET /api/sessions`,
rebuilds the sidebar, reattaches (replaying buffers). Server restart loses
sessions — accepted; tmux-backed persistence (Approach C) is deferred.

## Security (unchanged posture)

Binds to `127.0.0.1`, unauthenticated, default `CMD` keeps
`--dangerously-skip-permissions` (matches the `clauded` alias). The picker only
exposes directories already present in `~/.claude/projects` (plus anything the
user adds to `projects.json`). README warning stays current; do not expose
without auth + TLS.

## Out of scope (YAGNI)

- Surviving a server-process restart (tmux/screen backing).
- Authentication / multi-user.
- Renaming sessions in the UI (auto labels only).
- Reordering / drag-and-drop of the session list.
