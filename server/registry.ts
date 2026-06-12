import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import * as pty from 'node-pty';

import { DEFAULT_CMD, PORT, BUFFER_LIMIT, tokenize, withFleetConfig } from './config';
import { broadcast, broadcastAll } from './broadcast';
import type { Session, SpawnInput, SessionStatus } from './types';

// lib (CommonJS, allowJs → typed `any` across this boundary).
const { scopePath, sanitizeSeg } = require('../lib/vault/paths');
const { writeMeta, defaultMeta } = require('../lib/vault/meta');
const { reindexScope } = require('../lib/vault/manifest');
const { isInternalPath } = require('../lib/ops/internalProject');
const { trackProject } = require('../lib/projects');

// The session registry. PTYs live here independent of any WebSocket; they are
// killed only on explicit DELETE or their own exit — that's what lets sessions
// run in the background and survive a browser refresh.
/** id -> { id, projectPath, projectName, label, pty, buffer, clients:Set<ws>,
 *          project, feature, session, cwd, status, cost, meta, transcriptId, cmd } */
const sessions = new Map<string, Session>();
// session<->transcript map: current Claude transcript id -> Fleet session id.
const transcripts = new Map<string, string>();

const scopeOfSession = (s: Session) => ({ project: s.project, feature: s.feature, session: s.id });

// Default session label: "<feature> · S<n>", n = 1-based count in that project+feature.
function nextSessionLabel(projName: string, feat: string): string {
  const n = [...sessions.values()].filter((s) => s.project === projName && s.feature === feat).length;
  return `${feat} · S${n + 1}`;
}

// Single source of truth for a session status change: mutate, persist meta, broadcast.
function setStatus(session: Session, next: SessionStatus): void {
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
function startIdleReaper(): void {
  setInterval(() => {
    const now = Date.now();
    for (const s of sessions.values()) {
      if (s.status === 'active' && s.lastActivity && now - s.lastActivity > IDLE_MS) {
        setStatus(s, 'idle');
      }
    }
  }, IDLE_TICK_MS).unref();
}

// Best-effort: read a project's .claude/settings.json for already-added dirs and
// auto-track them as projects; watch the file so future add-dirs are picked up even
// without a hook (§9). Fully defensive — never throws into the spawn path.
function autoTrackFromSettings(projectPath: string, session: Session): void {
  const file = path.join(projectPath, '.claude', 'settings.json');
  const apply = () => {
    try {
      const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
      const found: string[] = [];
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

function spawnSession(project: SpawnInput): Session {
  const [file, ...rawArgs] = tokenize(project.cmd || DEFAULT_CMD);
  const args = withFleetConfig(file, rawArgs);

  const projName = sanitizeSeg(project.project || project.name || path.basename(project.path) || 'project');
  const feat = sanitizeSeg(project.feature || 'Unfiled');
  const id = project.id || crypto.randomUUID();
  const scope = { project: projName, feature: feat, session: id };
  const artifactsDir = path.join(scopePath(scope), 'artifacts');

  const env: Record<string, string> = {
    ...process.env,
    // Part of the `clauded` alias; harmless for other commands.
    ENABLE_TOOL_SEARCH: process.env.ENABLE_TOOL_SEARCH || 'true',
  } as Record<string, string>;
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

  const session: Session = {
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
    // Distinguish a natural PTY exit (still in the registry here) from an explicit
    // DELETE (the route already ran sessions.delete() before pty.kill(), so we're
    // already gone). Only a natural exit should resurface as a 'stopped' row; a
    // DELETE must stay gone.
    const naturalExit = sessions.get(id) === session;
    broadcast(session, { type: 'exit', sessionId: id });
    if (naturalExit) {
      if (session.transcriptId) transcripts.delete(session.transcriptId);
      sessions.delete(id);
    }
    try { session._settingsWatcher && session._settingsWatcher.close(); } catch { /* ignore */ }
    // On a natural exit the PTY is gone but meta.json remains on disk — reindex so it
    // surfaces as a 'stopped' (resumable) row, and tell clients the tree changed. Skip
    // this on DELETE so a deliberately-removed session doesn't reappear.
    if (naturalExit) {
      try { reindexScope(scopePath({ project: session.project, feature: session.feature, session: id })); } catch { /* ignore */ }
      broadcastAll({ type: 'tree', sessionId: id });
    }
  });

  return session;
}

const summarize = (s: Session) => ({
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
  running: true,
  reserved: !!s.reserved,
});

export { sessions, transcripts, spawnSession, summarize, setStatus, nextSessionLabel, autoTrackFromSettings, startIdleReaper, scopeOfSession };
