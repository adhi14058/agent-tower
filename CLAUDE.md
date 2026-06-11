# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A server that runs multiple Claude Code (or any interactive CLI) sessions, each in a real
pseudo-terminal (`node-pty`), and exposes them in a browser via xterm.js over a WebSocket.
The defining property: **PTYs are owned by the server, not by any browser connection**, so
sessions keep running in the background and survive a page refresh.

## Commands

```bash
npm install   # compiles node-pty (native module — needs a C/C++ toolchain; see README)
npm start     # node server.js → http://127.0.0.1:3000
```

There is no test suite, linter, or build step. `npm start` is the only script.

Config via env vars: `CMD` (default per-session command, defaults to the `clauded` alias
`claude --dangerously-skip-permissions --ide`), `ENABLE_TOOL_SEARCH` (default `true`),
`PORT` (default `3000`).

## Architecture

Three source files do everything: `server.js` (registry + REST + WS), `lib/projects.js`
(project discovery), `public/app.js` (the whole frontend). Read all three before changing
the session lifecycle — the invariants below are split across them.

### Session registry decoupled from sockets (`server.js`)

`sessions: Map<id, { id, projectPath, projectName, label, pty, buffer, clients:Set<ws> }>`
is the source of truth. A PTY is killed **only** on explicit `DELETE /api/sessions/:id` or
its own `onExit` — never on WebSocket close. `ws.on('close')` just removes the socket from
each session's `clients` set. This decoupling is the core design; preserve it.

Each session retains a bounded ring buffer of raw output (`BUFFER_LIMIT`, ~1.5 MB, last-N
bytes) so a newly attached client can be shown scrollback.

### The attach / replay invariant (server + client, must stay in sync)

There is **one** WebSocket per page, multiplexing all sessions; every message is tagged with
`sessionId`. On `attach`, the server replays the session's buffer **exactly once**, then
streams live `output` for the life of the socket. The client therefore attaches **once per
session per page-load**; switching the visible session is pure show/hide in the DOM (toggling
a `hidden` class), never a re-attach. If you make switching re-attach, scrollback gets
duplicated into the terminal. Message types: client→server `attach | input | resize | detach`;
server→client `output | exit`.

### Recovering real project paths (`lib/projects.js`)

The picker lists projects from `~/.claude/projects/`, which has one folder per project named
by the absolute path with `/`→`-`. That encoding is **lossy** (real dir names contain dashes
too), so folder names can't be decoded. Instead, each folder holds `.jsonl` transcripts whose
records carry a `"cwd"` field — the true path. `cwdFromTranscript` chunk-reads a transcript
until it finds the first `cwd` (it can sit past 64 KB behind a large SessionStart attachment,
so neither a single small read nor reading the whole multi-MB file is right). The scan is
cached for 10 s. An optional repo-root `projects.json` (`[{ name?, path, cmd? }]`) is layered
on top by `path` to rename, add a custom `cmd`, or list projects not yet in `.claude`.

### Frontend: one terminal per session, all kept alive (`public/app.js`)

Every session gets its own xterm.js `Terminal`, all mounted in the DOM simultaneously;
inactive ones are hidden via **visibility (a `hidden` CSS class), not `display:none`**, so
they keep their layout size and `fit()` stays correct. After replay or window resize, the
client nudges the PTY with a `resize` so Claude's TUI repaints at the real width.

### Two terminal-behavior subtleties (don't "clean these up")

- **Shift+Enter = newline.** Claude reads plain `\r` as submit and `ESC+CR` (`\x1b\r`) as a
  literal newline. `app.js` intercepts Shift+Enter and sends `\x1b\r` (with `preventDefault`
  so the hidden textarea doesn't also emit a submitting `\r`).
- **`server.js` deletes `TERM_PROGRAM` from the child env** so Claude stays in its default
  input mode regardless of what launched the server. The browser's xterm.js is the real
  terminal and doesn't speak the kitty keyboard protocol; this keeps the Shift+Enter contract
  above working.

## Security

The server runs **unauthenticated** PTYs and the default `CMD` includes
`--dangerously-skip-permissions`. It binds to `127.0.0.1` deliberately. Do not change the
bind address or remove that intent without adding auth + TLS (and dropping the dangerous flag).

## Design reference

`docs/superpowers/specs/2026-06-11-vscode-multisession-design.md` is the approved design
behind the current multi-session architecture.
