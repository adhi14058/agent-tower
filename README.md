# Claude Code — Web Sessions

Run multiple Claude Code (or any interactive CLI) sessions from a browser tab, in
a VSCode-like layout: a left panel lists your open sessions, the right panel shows
the active one, and a `＋ New session` button starts a session in a project you
pick. Each session is a real pseudo-terminal (`node-pty`); xterm.js renders it; a
WebSocket carries keystrokes and output both ways.

Sessions are owned by the server, so they keep running in the background when you
switch away and survive a browser refresh.

## Run

```bash
npm install        # builds node-pty (needs a C/C++ toolchain — see below)
npm start          # http://127.0.0.1:3000
```

Open http://127.0.0.1:3000, click `＋`, pick a project, and you're in a session.
Switch between sessions in the left panel; their full scrollback is preserved.

## Sessions & projects

- **New session** (`＋` at the top of the sidebar, or the button in the empty
  panel) opens a picker. The picker is prefilled from `~/.claude/projects/` — every
  project you've already run Claude in. Pick one and a session starts there.
- **Multiple sessions per project** are allowed; extra ones get a ` (2)`, ` (3)`
  label suffix.
- **Switching** sessions is instant and never loses output — background sessions
  keep running.
- **Closing** a session (the `×` on its row) kills its process.
- **Refresh-safe:** reloading the page re-lists running sessions and reattaches.
  (A *server* restart still ends all sessions.)

### Customizing the project list — `projects.json` (optional)

The picker scans `~/.claude/projects/` automatically (recovering each true path
from the `cwd` recorded in its transcripts). To rename a project, give one a
custom command, or list a project you haven't run Claude in yet, add a
`projects.json` at the repo root:

```json
[
  { "name": "My API", "path": "/home/me/code/api", "cmd": "claude --resume" },
  { "name": "Scratch shell", "path": "/home/me", "cmd": "bash" }
]
```

Entries merge over the scan (matched by `path`); `cmd` defaults to `CMD` below.

## Configure

| Env var   | Default        | Purpose                                   |
|-----------|----------------|-------------------------------------------|
| `CMD`     | `claude --dangerously-skip-permissions --ide` | Default command per session (the `clauded` alias). A project's `cmd` in `projects.json` overrides it. |
| `ENABLE_TOOL_SEARCH` | `true` | Passed through to Claude (also part of the `clauded` alias). |
| `PORT`    | `3000`         | HTTP/WS port.                             |

> The default reproduces the `clauded` alias
> (`ENABLE_TOOL_SEARCH=true claude --dangerously-skip-permissions --ide`).
> `--ide` tries to attach to a running IDE via `~/.claude/ide/` lockfiles; when
> nothing launched this PTY from an IDE it simply no-ops.

## API

| Method | Route                | Purpose                                  |
|--------|----------------------|------------------------------------------|
| GET    | `/api/projects`      | Picker list (`.claude` scan + `projects.json`). |
| GET    | `/api/sessions`      | Running sessions (used to rebuild after reload). |
| POST   | `/api/sessions`      | Start a session: `{ path, name?, cmd? }`. |
| DELETE | `/api/sessions/:id`  | Kill a session.                          |

WebSocket messages are session-tagged: client sends `{type:'attach'|'input'|'resize', sessionId, …}`;
on `attach` the server replays the session's buffered scrollback once, then streams
`{type:'output', sessionId, data}`.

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
browser (xterm.js per session)          server.js
  keypress ─► {input, sessionId}  ─►  sessions[id].pty.write()  ─► claude
  xterm.write ◄─ {output, sessionId} ◄─ pty.onData ─► ring buffer + broadcast
  attach   ─► {attach, sessionId}  ─►  replay buffer once, then stream live
  resize   ─► {resize, sessionId}  ─►  sessions[id].pty.resize(cols, rows)
```

PTYs live in a server-side registry independent of any socket, so they run in the
background and survive page reloads. Output is forwarded raw (it's already ANSI/VT
that xterm understands) and retained per session in a bounded buffer for replay.
