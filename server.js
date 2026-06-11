const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const pty = require('node-pty');
const { listProjects } = require('./lib/projects');

// What to run inside each PTY by default. A project in projects.json may override
// it with its own `cmd`. node-pty execs a binary directly (no shell), so the
// `clauded` alias is baked in here: `claude` + flags, ENABLE_TOOL_SEARCH in env.
const DEFAULT_CMD = process.env.CMD || 'claude --dangerously-skip-permissions --ide';
const PORT = process.env.PORT || 3000;

// Per-session retained output (bytes), replayed once when a browser attaches so a
// reconnecting/switching client sees scrollback. Bounded to bound memory.
const BUFFER_LIMIT = 1_500_000;

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// The session registry. PTYs live here independent of any WebSocket; they are
// killed only on explicit DELETE or their own exit — that's what lets sessions
// run in the background and survive a browser refresh.
/** id -> { id, projectPath, projectName, label, pty, buffer, clients:Set<ws> } */
const sessions = new Map();

// project basename, with " (2)", " (3)" for additional sessions in the same project.
function labelFor(projectName) {
  const n = [...sessions.values()].filter((s) => s.projectName === projectName).length;
  return n === 0 ? projectName : `${projectName} (${n + 1})`;
}

function broadcast(session, msg) {
  const payload = JSON.stringify(msg);
  for (const ws of session.clients) {
    if (ws.readyState === ws.OPEN) ws.send(payload);
  }
}

function spawnSession(project) {
  const [file, ...args] = (project.cmd || DEFAULT_CMD).split(' ');

  const env = {
    ...process.env,
    // Part of the `clauded` alias; harmless for other commands.
    ENABLE_TOOL_SEARCH: process.env.ENABLE_TOOL_SEARCH || 'true',
  };
  // Keep Claude in its DEFAULT input mode (plain "\r" = submit, ESC+CR = newline)
  // regardless of what terminal launched this server — the browser's xterm.js is
  // the real terminal and doesn't speak the kitty keyboard protocol. See
  // public/app.js for the Shift+Enter contract this enables.
  delete env.TERM_PROGRAM;

  const term = pty.spawn(file, args, {
    name: 'xterm-256color',
    cols: 80,
    rows: 30,
    cwd: project.path,
    env,
  });

  const id = crypto.randomUUID();
  const session = {
    id,
    projectPath: project.path,
    projectName: project.name,
    label: labelFor(project.name),
    pty: term,
    buffer: '',
    clients: new Set(),
  };
  sessions.set(id, session);

  // PTY output -> retained buffer + every attached browser.
  term.onData((data) => {
    session.buffer += data;
    if (session.buffer.length > BUFFER_LIMIT) {
      session.buffer = session.buffer.slice(-BUFFER_LIMIT);
    }
    broadcast(session, { type: 'output', sessionId: id, data });
  });

  term.onExit(() => {
    broadcast(session, { type: 'exit', sessionId: id });
    sessions.delete(id);
  });

  return session;
}

const summarize = (s) => ({
  id: s.id,
  projectPath: s.projectPath,
  projectName: s.projectName,
  label: s.label,
});

// --- REST control API -------------------------------------------------------

app.get('/api/projects', (_req, res) => {
  res.json(listProjects());
});

app.get('/api/sessions', (_req, res) => {
  res.json([...sessions.values()].map(summarize));
});

app.post('/api/sessions', (req, res) => {
  const { path: projectPath, name, cmd } = req.body || {};
  if (!projectPath || typeof projectPath !== 'string') {
    return res.status(400).json({ error: 'path is required' });
  }
  // node-pty doesn't reliably throw for a missing cwd (the child just dies
  // asynchronously), so validate the directory here for a clean error.
  try {
    if (!fs.statSync(projectPath).isDirectory()) {
      return res.status(400).json({ error: `not a directory: ${projectPath}` });
    }
  } catch {
    return res.status(400).json({ error: `directory not found: ${projectPath}` });
  }
  try {
    const session = spawnSession({
      path: projectPath,
      name: name || path.basename(projectPath) || projectPath,
      ...(cmd ? { cmd } : {}),
    });
    res.status(201).json(summarize(session));
  } catch (err) {
    // e.g. the project directory no longer exists, or the command isn't found.
    res.status(500).json({ error: `failed to start session: ${err.message}` });
  }
});

app.delete('/api/sessions/:id', (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'no such session' });
  session.pty.kill();
  sessions.delete(session.id);
  res.status(204).end();
});

// --- WebSocket: attach / input / resize, output streaming -------------------

wss.on('connection', (ws) => {
  const attached = new Set(); // session ids this socket joined, for cleanup

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    const session = msg.sessionId && sessions.get(msg.sessionId);
    if (!session) return;

    if (msg.type === 'attach') {
      // Join the session and replay retained scrollback ONCE. After this, live
      // output arrives via the PTY's onData broadcast for the life of this socket.
      // Switching sessions in the browser is pure show/hide — no re-attach — so
      // the buffer is never replayed twice into the same terminal.
      session.clients.add(ws);
      attached.add(session.id);
      if (session.buffer) {
        ws.send(JSON.stringify({ type: 'output', sessionId: session.id, data: session.buffer }));
      }
    } else if (msg.type === 'input') {
      session.pty.write(msg.data);
    } else if (msg.type === 'resize') {
      session.pty.resize(msg.cols, msg.rows);
    } else if (msg.type === 'detach') {
      session.clients.delete(ws);
      attached.delete(session.id);
    }
  });

  // Tab closed or reloaded: detach this socket but DO NOT kill the PTYs — that's
  // the core change from the single-session version; sessions keep running.
  ws.on('close', () => {
    for (const id of attached) {
      const s = sessions.get(id);
      if (s) s.clients.delete(ws);
    }
  });
});

// SECURITY: bind to localhost only. These are UNAUTHENTICATED PTYs running with
// --dangerously-skip-permissions by default — anyone who can reach this port gets
// live Claude/shell sessions on your machine. Do not expose to 0.0.0.0 or the
// public internet without adding auth + TLS (and dropping the dangerous flag).
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Claude web terminal:  http://127.0.0.1:${PORT}`);
  console.log(`Default command:  ${DEFAULT_CMD}`);
});
