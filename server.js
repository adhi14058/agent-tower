const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const pty = require('node-pty');
const { listProjects, trackProject, listFeatures } = require('./lib/projects');
const { scopePath, sanitizeSeg, projectSegment } = require('./lib/vault/paths');
const { writeMeta, defaultMeta } = require('./lib/vault/meta');
const { rebuildManifest, reindexScope, writeManifest, getManifest } = require('./lib/vault/manifest');
const { VAULT_ROOT } = require('./lib/vault/paths');
const { rebuildSessionDigest, writeDigest } = require('./lib/vault/digest');
const { Orchestrator } = require('./lib/ops/orchestrator');
const { INTERNAL_PROJECT, isInternalPath } = require('./lib/ops/internalProject');
const { makeMoveHandler } = require('./lib/ops/handlers/move');
const { makeArchiveHandler } = require('./lib/ops/handlers/archive');
const { makeRebuildIndexesHandler } = require('./lib/ops/handlers/rebuildIndexes');
const { makeMergeHandler } = require('./lib/ops/handlers/merge');
const { makeSemanticHandler } = require('./lib/ops/handlers/semantic');
const { listConflicts, resolveConflict } = require('./lib/conflicts');
const { nameFromTranscript } = require('./lib/vault/naming');
const { ensureGraphifyignore } = require('./lib/vault/graphifyignore');
// Module 5 (Graph, dashboard & insights): graph reader/normalizer + live fallback,
// the rebuild-graph op, git diff/stage/commit, transcript cost, and the inbox.
const graph = require('./lib/graph');
const { makeRebuildGraphHandler } = require('./lib/rebuildGraph');
const diffLib = require('./lib/diff');
const { costForSession } = require('./lib/cost');
const { buildInbox } = require('./lib/inbox');
const { memoryRouter } = require('./lib/vault/memory-router');
const { sessionBusRouter } = require('./lib/vault/session-bus-router');
const { filesRouter } = require('./lib/vault/files-router');
const sessionFiles = require('./lib/sessionFiles');
const { registerArtifact } = require('./lib/artifacts');
const { artifactsRouter } = require('./lib/artifacts/serve');

// What to run inside each PTY by default. A project in projects.json may override
// it with its own `cmd`. node-pty execs a binary directly (no shell), so the
// `clauded` alias is baked in here: `claude` + flags, ENABLE_TOOL_SEARCH in env.
const DEFAULT_CMD = process.env.CMD || 'claude --dangerously-skip-permissions --ide';
const PORT = process.env.PORT || 3000;
// The command used to resume a Claude transcript (focus-or-spawn, §9). Overridable
// so tests can substitute a deterministic command instead of launching claude.
const RESUME_BASE = process.env.FLEET_RESUME_CMD || 'claude --resume';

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
/** id -> { id, projectPath, projectName, label, pty, buffer, clients:Set<ws>,
 *          project, feature, session, cwd, status, cost, meta, transcriptId, cmd } */
const sessions = new Map();
// session<->transcript map: current Claude transcript id -> Fleet session id.
const transcripts = new Map();

function optionalRequire(p) { try { return require(p); } catch { return null; } }

// Split a command string into [file, ...args], respecting single/double quotes so
// a quoted argument with spaces (e.g. bash -c "echo a; echo b") stays one token.
// node-pty execs the binary directly (no shell), so this is the whole parse.
// The default `claude --flags` cmd has no quotes and tokenizes identically to the
// old `split(' ')`, so existing behavior is unchanged.
function tokenize(cmd) {
  const out = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(cmd)) !== null) {
    if (m[1] !== undefined) out.push(m[1].replace(/\\(.)/g, '$1'));
    else if (m[2] !== undefined) out.push(m[2]);
    else out.push(m[3]);
  }
  return out;
}

const scopeOfSession = (s) => ({ project: s.project, feature: s.feature, session: s.id });

// Default session label: "<feature> · S<n>", n = 1-based count in that project+feature.
function nextSessionLabel(projName, feat) {
  const n = [...sessions.values()].filter((s) => s.project === projName && s.feature === feat).length;
  return `${feat} · S${n + 1}`;
}

function broadcast(session, msg) {
  const payload = JSON.stringify(msg);
  for (const ws of session.clients) {
    if (ws.readyState === ws.OPEN) ws.send(payload);
  }
}

// Broadcast to EVERY connected socket regardless of which session it attached to.
// Used for artifact announcements: the Artifacts tab may be open (showing a session's
// manifest) without that session's PTY being attached to this socket, so addressing
// only `session.clients` would miss it. Sockets register here on connect.
const allSockets = new Set();
function broadcastAll(msg) {
  const payload = JSON.stringify(msg);
  for (const ws of allSockets) {
    if (ws.readyState === ws.OPEN) ws.send(payload);
  }
}

// Single source of truth for a session status change: mutate, persist meta, broadcast.
function setStatus(session, next) {
  session.status = next;
  session.meta.status = next;
  writeMeta(scopeOfSession(session), session.meta);
  broadcast(session, { type: 'status', sessionId: session.id, status: next });
}

// Backgrounded sweep: an 'active' (ready) session with no PTY activity for
// FLEET_IDLE_MS becomes 'idle'. working/needs-you/exited are never demoted.
// FLEET_IDLE_TICK_MS controls the sweep interval (default 30 s); set it low in
// tests so FLEET_IDLE_MS=100 can be exercised without a 30 s wait.
const IDLE_MS = Number(process.env.FLEET_IDLE_MS || 5 * 60 * 1000);
const IDLE_TICK_MS = Number(process.env.FLEET_IDLE_TICK_MS || 30_000);
setInterval(() => {
  const now = Date.now();
  for (const s of sessions.values()) {
    if (s.status === 'active' && s.lastActivity && now - s.lastActivity > IDLE_MS) {
      setStatus(s, 'idle');
    }
  }
}, IDLE_TICK_MS).unref();

// Plan 2 (Vault, memory & event bus): mount the memory bus, sibling read route, and
// the vault file API. Thin routers over the live registry + broadcast (mounted here,
// after both are declared, so the factory captures the real Map/function).
app.use(memoryRouter({ sessions, broadcast }));
app.use(sessionBusRouter({ sessions }));
app.use(filesRouter());
// Plan 3 (Artifacts): GET /api/artifacts (list) + GET /api/artifacts/file/<scope>/<entry>
// (raw bytes with the right Content-Type so an <iframe src> renders the artifact — the
// scope + entry are in the PATH, not a query string, so a multi-file artifact's relative
// sub-resources resolve). POST /api/artifacts is defined below (after broadcast helpers);
// Express dispatches the same path by method.
app.use(artifactsRouter());

// Best-effort: read a project's .claude/settings.json for already-added dirs and
// auto-track them as projects; watch the file so future add-dirs are picked up even
// without a hook (§9). Fully defensive — never throws into the spawn path.
function autoTrackFromSettings(projectPath, session) {
  const file = path.join(projectPath, '.claude', 'settings.json');
  const apply = () => {
    try {
      const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
      const found = [];
      for (const [k, v] of Object.entries(cfg || {})) {
        if (/dir/i.test(k) && Array.isArray(v)) found.push(...v.filter((x) => typeof x === 'string'));
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          for (const [k2, v2] of Object.entries(v)) {
            if (/dir/i.test(k2) && Array.isArray(v2)) found.push(...v2.filter((x) => typeof x === 'string'));
          }
        }
      }
      for (const dir of found) {
        if (session && !session.meta.added_dirs.includes(dir)) session.meta.added_dirs.push(dir);
        try { trackProject(dir); } catch { /* ignore */ }
      }
      if (session) writeMeta(scopeOfSession(session), session.meta);
    } catch { /* no settings / unreadable — ignore */ }
  };
  apply();
  try {
    const w = fs.watch(file, { persistent: false }, () => apply());
    if (session) session._settingsWatcher = w;
  } catch { /* file may not exist yet — ignore */ }
}

// project: { path, name?, cmd?, feature?, project?, env?, id?, meta? }
// Fleet's hooks + MCP live in the repo's .claude/settings.json + .mcp.json. A
// spawned session runs in an arbitrary project cwd, so it wouldn't load them on its
// own — point claude at them explicitly (additive: the user's own settings/global
// still apply). Only for `claude`; other commands don't understand these flags.
const FLEET_SETTINGS = path.join(__dirname, '.claude', 'settings.json');
const FLEET_MCP = path.join(__dirname, '.mcp.json');
function withFleetConfig(file, args) {
  if (path.basename(file) !== 'claude') return args;
  const extra = [];
  if (fs.existsSync(FLEET_SETTINGS)) extra.push('--settings', FLEET_SETTINGS);
  if (fs.existsSync(FLEET_MCP)) extra.push('--mcp-config', FLEET_MCP);
  return [...args, ...extra];
}

function spawnSession(project) {
  const [file, ...rawArgs] = tokenize(project.cmd || DEFAULT_CMD);
  const args = withFleetConfig(file, rawArgs);

  const projName = sanitizeSeg(project.project || project.name || path.basename(project.path) || 'project');
  const feat = sanitizeSeg(project.feature || 'Unfiled');
  const id = project.id || crypto.randomUUID();
  const scope = { project: projName, feature: feat, session: id };
  const artifactsDir = path.join(scopePath(scope), 'artifacts');

  const env = {
    ...process.env,
    // Part of the `clauded` alias; harmless for other commands.
    ENABLE_TOOL_SEARCH: process.env.ENABLE_TOOL_SEARCH || 'true',
  };
  // Keep Claude in its DEFAULT input mode (plain "\r" = submit, ESC+CR = newline)
  // regardless of what terminal launched this server — the browser's xterm.js is
  // the real terminal and doesn't speak the kitty keyboard protocol. See
  // public/app.js (ported to web/) for the Shift+Enter contract this enables.
  delete env.TERM_PROGRAM;
  Object.assign(env, {
    FLEET_PROJECT: projName,
    FLEET_FEATURE: feat,
    FLEET_SESSION: id,                 // === registry key
    FLEET_ARTIFACTS_DIR: artifactsDir, // server derives the identical path later
    FLEET_NOTIFY_URL: `http://127.0.0.1:${PORT}`,
    ...(project.env || {}),            // caller-injected overrides (FLEET_OP_*, etc.)
  });

  const term = pty.spawn(file, args, {
    name: 'xterm-256color',
    cols: 80,
    rows: 30,
    cwd: project.path,
    env,
  });

  // Reuse meta on restart; otherwise create the default §4 meta with a default name.
  const meta = project.meta
    ? { ...project.meta, status: 'active' }
    : defaultMeta({ id, name: nextSessionLabel(projName, feat), cwd: project.path, project: projName, feature: feat });
  writeMeta(scope, meta);

  const session = {
    id,
    projectPath: project.path,
    projectName: project.name || projName,
    label: meta.name,
    pty: term,
    buffer: '',
    clients: new Set(),
    project: projName,
    feature: feat,
    session: id,
    cwd: project.path,
    status: 'active',
    cost: meta.cost || null,
    meta,
    transcriptId: meta.transcriptId || null,
    cmd: project.cmd || DEFAULT_CMD,
    // Ops/internal sessions appear in the registry but are hidden from the normal
    // picker + session listing; the ops surface shows them. Flagged by cwd.
    reserved: isInternalPath(project.path),
    lastActivity: Date.now(),
  };
  sessions.set(id, session);
  if (session.transcriptId) transcripts.set(session.transcriptId, id);
  autoTrackFromSettings(project.path, session);

  // PTY output -> retained buffer + every attached browser.
  term.onData((data) => {
    session.buffer += data;
    if (session.buffer.length > BUFFER_LIMIT) {
      session.buffer = session.buffer.slice(-BUFFER_LIMIT);
    }
    session.lastActivity = Date.now();
    broadcast(session, { type: 'output', sessionId: id, data });
  });

  term.onExit(() => {
    // On restart we mark the old session replaced so its exit doesn't delete the
    // freshly-respawned session (same id) or emit a spurious 'exit' to clients.
    if (session._replaced) return;
    broadcast(session, { type: 'exit', sessionId: id });
    if (sessions.get(id) === session) {
      if (session.transcriptId) transcripts.delete(session.transcriptId);
      sessions.delete(id);
    }
    try { session._settingsWatcher && session._settingsWatcher.close(); } catch { /* ignore */ }
  });

  return session;
}

const summarize = (s) => ({
  id: s.id,
  projectPath: s.projectPath,
  projectName: s.projectName,
  label: s.label,
  project: s.project,
  feature: s.feature,
  session: s.id,
  name: s.meta ? s.meta.name : s.label,
  name_source: s.meta ? s.meta.name_source : 'default',
  status: s.status,
  cost: s.cost,
  cwd: s.cwd,
  transcriptId: s.transcriptId,
  cmd: s.cmd,
  tags: s.meta ? s.meta.tags : [],
  reserved: !!s.reserved,
});

// --- Ops orchestrator (Module 4) --------------------------------------------
// Op-agnostic engine: a registry of named handlers, one-per-scope-path locks, a
// FIFO queue, a global concurrency cap, and retry-with-backoff. Mechanical ops run
// as server code (instant, on-disk); semantic ops spawn a pooled session in the
// `internal` reserved project that runs a /fleet-* skill and curls the completion
// callback. Module 5 registers `rebuild-graph` (scope:'global') with zero engine
// edits via orchestrator.registerOp(name, handler).
const OPS_CAP = Number(process.env.FLEET_OPS_CAP || 3); // spec §8 `internal` cap
const NOTIFY_URL = `http://127.0.0.1:${PORT}`;
const orchestrator = new Orchestrator({ cap: OPS_CAP });

// Ops-pool sessions load the four fleet-* skills from the REPO-LOCAL plugin (so the
// user's global ~/.claude is never polluted) via --plugin-dir. Other commands (the
// deterministic `cat` in tests) ignore the flag; only `claude` understands it.
const OPS_PLUGIN_DIR = path.join(__dirname, 'skills', 'fleet-ops');
const OPS_CMD = (() => {
  const base = process.env.FLEET_OPS_CMD || process.env.CMD || DEFAULT_CMD;
  const [file] = tokenize(base);
  if (path.basename(file) === 'claude' && fs.existsSync(OPS_PLUGIN_DIR)) {
    return `${base} --plugin-dir ${OPS_PLUGIN_DIR}`;
  }
  return base;
})();

// Mechanical handlers (server code, run instantly).
orchestrator.registerOp('move', makeMoveHandler({
  vaultRoot: VAULT_ROOT, reindexScope, enqueue: (o) => orchestrator.enqueue(o),
}));
orchestrator.registerOp('archive', makeArchiveHandler({ reindexScope }));
orchestrator.registerOp('rebuild-indexes', makeRebuildIndexesHandler({ rebuildManifest, writeManifest }));
orchestrator.registerOp('merge', makeMergeHandler({
  reindexScope, enqueue: (o) => orchestrator.enqueue(o),
}));
// Semantic handlers (agent in the pool; settled by the localhost completion bus).
for (const opName of ['rehome-memory', 'consolidate', 'summarize', 'reconcile']) {
  orchestrator.registerOp(opName, makeSemanticHandler({
    opName, spawnSession, notifyUrl: NOTIFY_URL, cmd: OPS_CMD,
  }));
}

// Module 5: the single global graph build. "Idle" = the global graph lock is ours
// (the orchestrator guarantees exclusivity for scope:'global') AND the vault is
// quiescent — no session is actively running and the newest vault write is older
// than IDLE_MS. Not idle => the handler defers (re-enqueues + releases the lock).
const GRAPH_IDLE_MS = Number(process.env.FLEET_GRAPH_IDLE_MS || 60_000);
function newestVaultMtime() {
  const m = getManifest();
  let newest = graph.newestNoteMtime(m);
  for (const f of Object.values((m && m.files) || {})) {
    if (f && typeof f.mtime === 'number' && f.mtime > newest) newest = f.mtime;
  }
  return newest;
}
function isVaultIdle(now = Date.now) {
  const noneRunning = [...sessions.values()].every((s) => s.status !== 'active' && s.status !== 'working');
  if (!noneRunning) return false;
  const newest = newestVaultMtime();
  if (!newest) return true; // empty vault — nothing to wait on
  return now() - newest >= GRAPH_IDLE_MS;
}
orchestrator.registerOp('rebuild-graph', makeRebuildGraphHandler({
  spawnSession,
  notifyUrl: NOTIFY_URL,
  isVaultIdle,
  enqueue: (o) => orchestrator.enqueue(o),
  cmd: OPS_CMD,
}));
// Every op state change rides the multiplexed socket as one more frame type.
orchestrator.on('op', (op) => broadcastAll({ type: 'op', op }));

// --- REST control API -------------------------------------------------------

app.get('/api/projects', (_req, res) => {
  // Hide the `internal` reserved project from the normal picker (ops surface only).
  res.json(listProjects().filter((p) => !isInternalPath(p.path)));
});

app.get('/api/sessions', (_req, res) => {
  // Hide reserved (ops/internal) sessions from the normal listing.
  res.json([...sessions.values()].filter((s) => !s.reserved).map(summarize));
});

app.post('/api/sessions', (req, res) => {
  const { path: projectPath, name, cmd, project, feature } = req.body || {};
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
      ...(project ? { project } : {}),
      ...(feature ? { feature } : {}),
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
  if (session.transcriptId) transcripts.delete(session.transcriptId);
  sessions.delete(session.id);
  res.status(204).end();
});

app.post('/api/sessions/:id/rename', (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'no such session' });
  const { name } = req.body || {};
  if (!name || typeof name !== 'string') return res.status(400).json({ error: 'name is required' });
  session.meta.name = name;
  session.meta.name_source = 'manual';
  session.label = name;
  writeMeta(scopeOfSession(session), session.meta);
  broadcast(session, { type: 'renamed', sessionId: session.id, name, name_source: 'manual' });
  res.json({ ok: true, name });
});

app.post('/api/sessions/:id/move', (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'no such session' });
  const { project, feature } = req.body || {};
  const oldDir = scopePath(scopeOfSession(session));
  if (project) session.project = sanitizeSeg(project);
  if (feature) session.feature = sanitizeSeg(feature);
  const newDir = scopePath(scopeOfSession(session));
  try {
    if (fs.existsSync(oldDir) && oldDir !== newDir) {
      fs.mkdirSync(path.dirname(newDir), { recursive: true });
      fs.renameSync(oldDir, newDir); // atomic on one filesystem
    }
  } catch (e) {
    return res.status(500).json({ error: `move failed: ${e.message}` });
  }
  writeMeta(scopeOfSession(session), session.meta);
  reindexScope(newDir);
  broadcast(session, { type: 'tree', sessionId: session.id });
  res.json({ ok: true, project: session.project, feature: session.feature });
});

app.post('/api/sessions/:id/duplicate', (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'no such session' });
  try {
    const dup = spawnSession({
      path: session.cwd, name: session.projectName,
      project: session.project, feature: session.feature, cmd: session.cmd,
    });
    res.status(201).json(summarize(dup));
  } catch (e) {
    res.status(500).json({ error: `duplicate failed: ${e.message}` });
  }
});

app.post('/api/sessions/:id/restart', (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'no such session' });
  const { id, cwd, project, feature, meta, cmd } = session;
  session._replaced = true;          // suppress the old PTY's exit delete/broadcast
  try { session.pty.kill(); } catch { /* ignore */ }
  sessions.delete(id);
  try {
    const fresh = spawnSession({ path: cwd, project, feature, cmd, id, meta });
    res.json(summarize(fresh));
  } catch (e) {
    res.status(500).json({ error: `restart failed: ${e.message}` });
  }
});

app.post('/api/sessions/:id/add-dir', (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'no such session' });
  const { dir } = req.body || {};
  if (!dir || typeof dir !== 'string') return res.status(400).json({ error: 'dir is required' });
  if (!session.meta.added_dirs.includes(dir)) session.meta.added_dirs.push(dir);
  writeMeta(scopeOfSession(session), session.meta);
  try { trackProject(dir); } catch { /* ignore */ }
  broadcast(session, { type: 'tree', sessionId: session.id });
  res.json({ ok: true, added_dirs: session.meta.added_dirs });
});

app.post('/api/sessions/:id/resume', (req, res) => {
  const { transcriptId } = req.body || {};
  if (!transcriptId) return res.status(400).json({ error: 'transcriptId is required' });
  // Focus an existing live session mapped to this transcript, if any (§9).
  const liveId = transcripts.get(transcriptId);
  if (liveId && sessions.has(liveId)) {
    return res.json({ ...summarize(sessions.get(liveId)), resumed: 'focus' });
  }
  // Otherwise spawn a new session that resumes the transcript.
  const base = sessions.get(req.params.id);
  try {
    const fresh = spawnSession({
      path: base ? base.cwd : process.cwd(),
      project: base ? base.project : undefined,
      feature: base ? base.feature : undefined,
      cmd: `${RESUME_BASE} ${transcriptId}`,
    });
    res.status(201).json({ ...summarize(fresh), resumed: 'spawn' });
  } catch (e) {
    res.status(500).json({ error: `resume failed: ${e.message}` });
  }
});

app.get('/api/features', (req, res) => {
  res.json(listFeatures(req.query.project));
});

app.post('/api/features', (req, res) => {
  const { project, name } = req.body || {};
  if (!project || !name) return res.status(400).json({ error: 'project and name are required' });
  const seg = projectSegment(project);
  const dir = scopePath({ project: seg, feature: sanitizeSeg(name) });
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {
    return res.status(500).json({ error: `create feature failed: ${e.message}` });
  }
  reindexScope(scopePath({ project: seg }));
  res.status(201).json({ ok: true, project: seg, feature: sanitizeSeg(name), features: listFeatures(project) });
});

// POST /api/artifacts (Plan 3, local bus, 127.0.0.1 only): the skill's curl notify
// and the PostToolUse backup hook both hit this. The artifact files are ALREADY on
// disk under FLEET_ARTIFACTS_DIR/<slug>/; this re-derives the manifest subtree
// atomically (registerArtifact → reindexScope), regenerates the four roll-up
// index.html files (session→feature→project→root), then broadcasts {type:'artifact'}.
// Idempotent: re-posting the same slug re-indexes + re-broadcasts without dupes
// (the manifest is keyed by <session>/<slug>).
app.post('/api/artifacts', (req, res) => {
  const body = req.body || {};
  const result = registerArtifact(body);
  if (!result.ok) {
    // Diagnostic: a rejected artifact notify is otherwise invisible (the html-over-md
    // skill's `curl -f` just reports a non-2xx). Log the code, reason, and the exact
    // body so a failing notify is debuggable. 127.0.0.1-only; the body carries no
    // secrets (project/feature/session/slug/title only).
    console.warn(`[artifacts] reject ${result.code || 400}: ${result.error} :: ${JSON.stringify(body)}`);
    return res.status(result.code || 400).json({ error: result.error });
  }

  const { project, feature, session, slug, title, entry } = result.record;
  const msg = { type: 'artifact', sessionId: session, project, feature, slug, title, entry };
  // Address the live session's clients if present; otherwise (tab open without an
  // attached PTY) fall back to every connected socket.
  const live = sessions.get(session);
  if (live) broadcast(live, msg);
  else broadcastAll(msg);

  res.json({ ok: true, slug, scope: result.scope });
});

// --- Ops + conflicts routes (Module 4) --------------------------------------

// GET /api/ops -> { running, queue, recent } (the orchestrator's grouped view).
app.get('/api/ops', (_req, res) => {
  res.json(orchestrator.list());
});

// POST /api/ops { name, scope, args?, triggeredBy? } -> enqueue. 400 on unknown op.
app.post('/api/ops', (req, res) => {
  const { name, scope, args, triggeredBy } = req.body || {};
  if (!name) return res.status(400).json({ error: 'name is required' });
  try {
    const op = orchestrator.enqueue({ name, scope, args: args || {}, triggeredBy });
    res.status(201).json(orchestrator._public(op));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// POST /api/ops/:id/retry -> re-run a needs-you/failed op.
app.post('/api/ops/:id/retry', (req, res) => {
  const op = orchestrator.retry(req.params.id);
  if (!op) return res.status(404).json({ error: 'no such op (or not retryable)' });
  res.json(orchestrator._public(op));
});

// POST /api/ops/:id/complete (local-bus callback the /fleet-* skills curl when done).
// { ok, error?, digest?, scopeDir? }. When ok + a digest is posted, the SERVER writes
// it under the op's still-held scope lock (the server is the sole digest writer).
app.post('/api/ops/:id/complete', (req, res) => {
  const { ok, error, digest, scopeDir } = req.body || {};
  const op = orchestrator.get(req.params.id);
  if (!op) return res.status(404).json({ error: 'no such op' });
  if (ok && digest && scopeDir) {
    try { writeDigest(scopeDir, digest); } catch { /* derived; non-fatal */ }
  }
  if (ok === false) orchestrator.fail(req.params.id, error || 'op failed');
  else orchestrator.complete(req.params.id);
  res.status(204).end();
});

// POST /api/ops/:id/log { line } -> append a log line (the skill can stream progress).
app.post('/api/ops/:id/log', (req, res) => {
  const op = orchestrator.get(req.params.id);
  if (!op) return res.status(404).json({ error: 'no such op' });
  const { line } = req.body || {};
  if (line) orchestrator.appendLog(req.params.id, line);
  res.status(204).end();
});

// GET /api/conflicts -> the conflict list (each { id, scope, winner, loser, ... }).
app.get('/api/conflicts', (_req, res) => {
  res.json(listConflicts(VAULT_ROOT));
});

// POST /api/conflicts/:id/resolve { choice, text?, title? }.
// keep-winner/keep-loser/write-your-own do the mechanical superseded-by annotation
// (never deletes — invariant 9); reconcile enqueues an agent op. After a mechanical
// annotation the affected memory subtree is reindexed and the SESSION digest rebuilt
// (it excludes superseded notes), so the digest measurably changes.
app.post('/api/conflicts/:id/resolve', (req, res) => {
  const { choice, text, title } = req.body || {};
  let result;
  try {
    result = resolveConflict(VAULT_ROOT, req.params.id, { choice, text, title });
  } catch (e) {
    return res.status(e.code || 400).json({ error: e.message });
  }
  if (result.spawnReconcile) {
    const op = orchestrator.enqueue({
      name: 'reconcile', scope: result.scope,
      args: { conflictId: result.conflictId, winner: result.winner, loser: result.loser },
      triggeredBy: 'you:reconcile',
    });
    return res.status(202).json({ reconcile: orchestrator._public(op) });
  }
  // Mechanical annotation happened: refresh the manifest slice. Only rebuild the
  // digest for SESSION-scope conflicts — the session digest is mechanical, but
  // feature/project digests are owned by the semantic `fleet-summarize` generator
  // (rebuilding them here would clobber the synthesized prose with a bullet list).
  const annotatedAbs = result.annotatedAbs || result.newNoteAbs;
  try {
    if (annotatedAbs) {
      // dir holding memory/ = grandparent of the note (notes live in <dir>/memory/).
      const scopeDir = path.dirname(path.dirname(annotatedAbs));
      reindexScope(path.join(scopeDir, 'memory'));
      // A session-scope note lives under a `sessions/<id>/memory/` segment.
      const isSessionScope = scopeDir.split(path.sep).includes('sessions');
      if (isSessionScope) {
        rebuildSessionDigest(scopeDir); // excludes superseded notes; stamps a new digest
      } else {
        // Feature/project: let the semantic generator re-derive the digest.
        orchestrator.enqueue({
          name: 'summarize', scope: result.scope,
          args: { scopeDir, scope: result.scope, level: 'feature' },
          triggeredBy: 'system:resolve',
        });
      }
    }
  } catch { /* derived/digest — non-fatal */ }
  res.json({ ok: true, ...result });
});

// --- Module 5: graph, diff, cost, inbox -------------------------------------

// GET /api/graph -> { nodes, edges, source } (+ cost, asOf, stale). Serves
// graphify-out/graph.json when present & fresh; else the live manifest fallback;
// else an empty graph. An insight surface degrades, never 500s. Labels are RAW
// (the UI escapes at render — see lib/graph.js).
app.get('/api/graph', (_req, res) => {
  try {
    const m = getManifest();
    const g = graph.readGraphJson(VAULT_ROOT);
    if (g && !graph.isStale(g._mtimeMs, m)) {
      return res.json({
        source: 'graphify',
        ...graph.normalize(g),
        cost: g._cost || null,
        asOf: g._mtimeMs || null,
        stale: false,
      });
    }
    const hasNotes = m && m.notes && Object.keys(m.notes).length > 0;
    if (hasNotes) {
      return res.json({
        source: 'live',
        ...graph.liveFallbackGraph(m),
        cost: null,
        asOf: null,
        stale: true,
      });
    }
    return res.json({ source: 'empty', nodes: [], edges: [], cost: null, asOf: null, stale: true });
  } catch {
    return res.json({ source: 'empty', nodes: [], edges: [], cost: null, asOf: null, stale: true });
  }
});

// Resolve a session's working directory for the git routes.
function sessionCwd(session) { return (session && (session.cwd || session.projectPath)) || null; }

// GET /api/sessions/:id/diff -> { isRepo, branch, files, staged, unstaged } | { isRepo:false }.
app.get('/api/sessions/:id/diff', async (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'no such session' });
  try {
    res.json(await diffLib.diffSnapshot(sessionCwd(session)));
  } catch (e) {
    res.status(500).json({ error: `diff failed: ${e.message}` });
  }
});

// POST /api/sessions/:id/stage { path?|paths?, unstage? } -> stage/unstage path(s).
app.post('/api/sessions/:id/stage', async (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'no such session' });
  const body = req.body || {};
  const paths = body.paths != null ? body.paths : (body.path != null ? [body.path] : []);
  const cwd = sessionCwd(session);
  if (!(await diffLib.isRepo(cwd))) return res.status(400).json({ error: 'not a git repo' });
  const result = body.unstage ? await diffLib.unstage(cwd, paths) : await diffLib.stage(cwd, paths);
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
});

// POST /api/sessions/:id/unstage { path?|paths? } -> convenience alias for unstaging.
app.post('/api/sessions/:id/unstage', async (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'no such session' });
  const body = req.body || {};
  const paths = body.paths != null ? body.paths : (body.path != null ? [body.path] : []);
  const cwd = sessionCwd(session);
  if (!(await diffLib.isRepo(cwd))) return res.status(400).json({ error: 'not a git repo' });
  const result = await diffLib.unstage(cwd, paths);
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
});

// POST /api/sessions/:id/commit { message } -> commit staged changes.
app.post('/api/sessions/:id/commit', async (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'no such session' });
  const { message } = req.body || {};
  const cwd = sessionCwd(session);
  if (!(await diffLib.isRepo(cwd))) return res.status(400).json({ error: 'not a git repo' });
  const result = await diffLib.commit(cwd, message);
  if (!result.ok) return res.status(result.code || 400).json(result);
  res.json(result);
});

// GET /api/sessions/:id/cost -> { available, model?, usage?, costUsd? } | { available:false, reason }.
app.get('/api/sessions/:id/cost', async (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'no such session' });
  try {
    res.json(await costForSession(session));
  } catch (e) {
    res.json({ available: false, reason: `cost failed: ${e.message}` });
  }
});

// GET /api/inbox -> { items, count } — the cross-project needs-you queue.
app.get('/api/inbox', (_req, res) => {
  let proposed = [];
  try {
    const dir = path.join(VAULT_ROOT, 'preferences', 'proposed');
    proposed = fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.md'))
      .map((e) => {
        const abs = path.join(dir, e.name);
        let body = '', created = null;
        try {
          const text = fs.readFileSync(abs, 'utf8');
          const fm = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
          if (fm) {
            body = fm[2].trim();
            const cm = /\bcreated:\s*(.+)$/m.exec(fm[1]);
            if (cm) created = cm[1].trim().replace(/^["']|["']$/g, '');
          } else { body = text.trim(); }
        } catch { /* ignore */ }
        return { id: path.basename(e.name, '.md'), text: body, created };
      });
  } catch { /* no proposed dir yet */ }
  let conflicts = [];
  try { conflicts = listConflicts(VAULT_ROOT); } catch { /* none */ }
  res.json(buildInbox({
    sessions: [...sessions.values()],
    ops: orchestrator.list(),
    conflicts,
    proposed,
  }));
});

// --- Session cwd file browser (read-only, path-traversal-safe) --------------

app.get('/api/sessions/:id/files', (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'no such session' });
  const entries = sessionFiles.listDir(session.cwd, req.query.path || '');
  if (entries == null) return res.status(400).json({ error: 'bad path' });
  res.json({ path: req.query.path || '', entries });
});

app.get('/api/sessions/:id/file', (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'no such session' });
  if (!req.query.path) return res.status(400).json({ error: 'path required' });
  const out = sessionFiles.readFileSafe(session.cwd, req.query.path);
  if (out == null) return res.status(400).json({ error: 'bad path' });
  res.json({ path: req.query.path, ...out });
});

// --- Local bus (127.0.0.1 only): hook ingestion ----------------------------

app.post('/api/sessions/:id/status', (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'no such session' });
  const { status, source } = req.body || {};

  // First Stop runs the auto-naming heuristic ONCE, never over a manual name.
  // Keyed on source === 'stop' (not on the resulting status) so Stop→active still triggers it.
  // Runs BEFORE setStatus so the single writeMeta in setStatus also persists the new name.
  if (source === 'stop' && session.meta.name_source !== 'manual' && !session._autoNamed) {
    session._autoNamed = true;
    const label = nameFromTranscript(session.transcriptId);
    if (label) {
      session.meta.name = label;
      session.meta.name_source = 'auto';
      session.label = label;
      broadcast(session, { type: 'renamed', sessionId: session.id, name: label, name_source: 'auto' });
    }
  }
  // setStatus does the single writeMeta + broadcast, capturing any name change above.
  if (status) setStatus(session, status);
  res.json({ ok: true, status: session.status });
});

app.post('/api/sessions/:id/transcript', (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'no such session' });
  const { transcriptId, source } = req.body || {};
  if (transcriptId) {
    // startup|clear|resume|compact all keep the SAME Fleet session id under a
    // possibly-new transcript id (invariant 2) — never spawn or kill here.
    if (session.transcriptId) transcripts.delete(session.transcriptId);
    session.transcriptId = transcriptId;
    session.meta.transcriptId = transcriptId;
    transcripts.set(transcriptId, session.id);
    writeMeta(scopeOfSession(session), session.meta);
  }
  const out = { ok: true, sessionId: session.id, transcriptId: session.transcriptId, source };
  // SessionStart context seam (Plan 2): attach the assembled context block if built.
  const mem = optionalRequire('./lib/memory');
  if (mem && typeof mem.buildSessionStartContext === 'function') {
    try { out.context = mem.buildSessionStartContext(session); } catch { /* ignore */ }
  }
  res.json(out);
});

// --- WebSocket: attach / input / resize / detach / resume -------------------

wss.on('connection', (ws) => {
  const attached = new Set(); // session ids this socket joined, for cleanup
  allSockets.add(ws);         // for broadcastAll (artifact announcements, §Module 3)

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
    } else if (msg.type === 'resume') {
      // Reconnection: re-subscribe to live output with NO buffer replay — the
      // client already holds scrollback in its live Terminal instance. This is the
      // only behavioral difference from attach (avoids the double-replay).
      session.clients.add(ws);
      attached.add(session.id);
    } else if (msg.type === 'input') {
      session.lastActivity = Date.now();
      if (session.status === 'idle') {
        setStatus(session, 'active');
      }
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
    allSockets.delete(ws);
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
rebuildManifest(); // derive the manifest from disk before serving (invariant 12)
try { ensureGraphifyignore(require('./lib/vault/paths').VAULT_ROOT); } catch { /* non-fatal backstop */ }
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Claude web terminal:  http://127.0.0.1:${PORT}`);
  console.log(`Default command:  ${DEFAULT_CMD}`);
});

module.exports = { app, server, sessions, spawnSession, broadcast, tokenize };
