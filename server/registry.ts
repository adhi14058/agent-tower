import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import * as pty from 'node-pty';

import { DEFAULT_CMD, PORT, BUFFER_LIMIT, tokenize, withFleetConfig } from './config';
import { broadcast, broadcastAll } from './broadcast';
import type { Session, SpawnInput, SessionStatus } from './types';

// lib (CommonJS, allowJs → typed `any` across this boundary).
const { sanitizeSeg, slugify, psegFor } = require('../lib/vault/paths');
const { sessionDir, artifactsDir } = require('../lib/vault/layout');
const { writeSessionMeta, defaultSessionMeta, ensureFeature, allocateFid, bumpNextIndex } = require('../lib/vault/meta');
const { reindexSession, getWebIndex } = require('../lib/vault/webindex');
const { isInternalPath } = require('../lib/ops/internalProject');
const { trackProject } = require('../lib/projects');

// The session registry. PTYs live here independent of any WebSocket; killed only on
// explicit DELETE or their own exit — that's what lets sessions survive a refresh.
const sessions = new Map<string, Session>();
const transcripts = new Map<string, string>();

// Sniff localhost servers a session starts (vite/next/etc print `http://localhost:PORT`).
// Module-scoped but stateless across calls — `lastIndex` is reset before every exec scan.
const LOCALHOST_RE = /https?:\/\/(?:localhost|127\.0\.0\.1):(\d{2,5})/g;

// Scope as DATA now: feature(fid) + project(pseg) are fields, not path ancestors.
const scopeOfSession = (s: Session) => ({ project: s.project, feature: s.feature, session: s.id });

// Resolve a project path to a stable pseg, reusing the web.json registry mapping.
function psegForPath(absPath: string): string {
  const taken: Record<string, string> = {};
  const projects = (getWebIndex().projects || {}) as Record<string, { path: string }>;
  for (const [pseg, p] of Object.entries(projects)) if (p && p.path) taken[pseg] = p.path;
  return psegFor(absPath, taken);
}

function setStatus(session: Session, next: SessionStatus): void {
  session.status = next;
  session.meta.status = next;
  writeSessionMeta(session.id, session.meta);
  broadcast(session, { type: 'status', sessionId: session.id, status: next });
}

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
      if (session) writeSessionMeta(session.id, session.meta);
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

  const id = project.id || crypto.randomUUID();
  const reusing = !!project.meta;

  // Resolve scope as data. On restart we reuse the persisted meta verbatim.
  let fid: string; let pseg: string; let meta: any;
  if (reusing) {
    // reuse the persisted meta (name/scope/transcript preserved) but bind it to THIS id
    // (restart keeps the same id; a DORMANT resume reuses the same id — no archive — so
    // id-keyed refs survive, while a LIVE resume mints a fresh id to spawn in parallel).
    meta = { ...project.meta, status: 'active', id };
    fid = meta.feature;
    pseg = meta.project;
  } else {
    const featureName = project.feature || 'Unfiled';
    fid = allocateFid(featureName);
    ensureFeature(featureName, fid);
    pseg = psegForPath(project.path);
    const n = bumpNextIndex(fid);
    const name = `${slugify(featureName)}-${n}`;
    meta = defaultSessionMeta({
      id, name, feature: fid, project: pseg, cwd: project.path,
      transcriptId: null, status: 'active',
    });
  }
  // Persist the reserved flag so an ops/internal session rehydrates HIDDEN, not as a
  // dormant user row (persisted.ts filters meta.reserved). Plan 2 spawns these.
  if (isInternalPath(project.path)) meta.reserved = true;
  writeSessionMeta(id, meta);

  // A feature's repos + a session's per-session added dirs reach Claude as --add-dir
  // (gated on the `claude` binary). Excludes the session cwd (already the spawn cwd).
  // This is the fix for the underlying bug that --add-dir never reached the PTY today.
  if (path.basename(file) === 'claude' && Array.isArray(meta.added_dirs)) {
    for (const d of [...new Set(meta.added_dirs)] as string[]) {
      if (d && d !== project.path) args.push('--add-dir', d);
    }
  }

  const aDir = artifactsDir(id);
  const env: Record<string, string> = {
    ...process.env,
    ENABLE_TOOL_SEARCH: process.env.ENABLE_TOOL_SEARCH || 'true',
  } as Record<string, string>;
  // Keep Claude in its DEFAULT input mode (plain "\r" = submit, ESC+CR = newline).
  delete env.TERM_PROGRAM;
  Object.assign(env, {
    FLEET_PROJECT: pseg,
    FLEET_FEATURE: fid,
    FLEET_SESSION: id,                 // === registry key
    FLEET_ARTIFACTS_DIR: aDir,
    FLEET_NOTIFY_URL: `http://127.0.0.1:${PORT}`,
    ...(project.env || {}),
  });

  const term = pty.spawn(file, args, { name: 'xterm-256color', cols: 80, rows: 30, cwd: project.path, env });

  const session: Session = {
    id,
    projectPath: project.path,
    projectName: project.name || pseg,
    label: meta.name,
    pty: term,
    buffer: '',
    clients: new Set(),
    project: pseg,
    feature: fid,
    session: id,
    cwd: project.path,
    status: 'active',
    cost: meta.cost || null,
    meta,
    transcriptId: meta.transcriptId || null,
    cmd: project.cmd || DEFAULT_CMD,
    reserved: isInternalPath(project.path),
    lastActivity: Date.now(),
  };
  sessions.set(id, session);
  if (session.transcriptId) transcripts.set(session.transcriptId, id);
  // register the new session + its feature/project rollups in the derived web.json
  try { reindexSession(id); } catch { /* derived — non-fatal */ }
  autoTrackFromSettings(project.path, session);

  session._seenPorts = new Set<number>();
  const tower = Number(PORT);
  term.onData((data) => {
    session.buffer += data;
    if (session.buffer.length > BUFFER_LIMIT) session.buffer = session.buffer.slice(-BUFFER_LIMIT);
    session.lastActivity = Date.now();
    broadcast(session, { type: 'output', sessionId: id, data });
    // Sniff localhost servers (one detect per port per session) → a live port-detected
    // frame the client turns into an "open as artifact?" chip. NOT replayed on attach.
    LOCALHOST_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = LOCALHOST_RE.exec(data)) !== null) {
      const port = Number(m[1]);
      if (port < 1 || port > 65535 || port === tower || session._seenPorts!.has(port)) continue;
      session._seenPorts!.add(port);
      broadcast(session, { type: 'port-detected', sessionId: id, port, url: `http://localhost:${port}` } as any);
    }
  });

  term.onExit(() => {
    if (session._replaced) return;
    const naturalExit = sessions.get(id) === session;
    broadcast(session, { type: 'exit', sessionId: id });
    if (naturalExit) {
      if (session.transcriptId) transcripts.delete(session.transcriptId);
      sessions.delete(id);
    }
    try { session._settingsWatcher && session._settingsWatcher.close(); } catch { /* ignore */ }
    if (naturalExit) {
      try { reindexSession(id); } catch { /* ignore */ }
      broadcastAll({ type: 'tree', sessionId: id });
    }
  });

  return session;
}

// Strip ANSI (CSI + OSC + standalone Fe escapes) + control bytes so a buffer
// snippet reads as plain text. Built via fromCharCode to keep the source ASCII-clean
// (no literal ESC/BEL/NUL bytes in the file).
const ESC = String.fromCharCode(27);
const ANSI_RE = new RegExp(
  ESC + '(?:\\][\\s\\S]*?(?:' + String.fromCharCode(7) + '|' + ESC + '\\\\)'
      + '|\\[[0-9;?]*[ -/]*[@-~]|[@-_])',
  'g',
);
const CTRL_RE = new RegExp(
  '[' + String.fromCharCode(0) + '-' + String.fromCharCode(31) + String.fromCharCode(127) + ']',
  'g',
);

// The last non-empty line of a session's ring buffer, control-stripped + length-capped —
// a one-line "what's on screen now" hint for the feature board cards (spec §7.1).
function lastLineSnippet(buffer: string): string {
  if (!buffer) return '';
  // Only the tail can hold the last line; avoid stripping the whole ~1.5 MB ring buffer
  // on every summarize() (fires per session on each /api/sessions poll + tree broadcast).
  const tail = buffer.length > 8192 ? buffer.slice(-8192) : buffer;
  const cleaned = tail.replace(ANSI_RE, '').replace(/\r/g, '\n');
  const lines = cleaned
    .split('\n')
    .map((l) => l.replace(CTRL_RE, '').trim())
    .filter(Boolean);
  const last = lines.length ? lines[lines.length - 1] : '';
  return last.length > 120 ? last.slice(0, 119) + '…' : last;
}

const summarize = (s: Session) => {
  let pendingCount = 0;
  try {
    const { pendingPath } = require('../lib/vault/layout');
    const txt = fs.readFileSync(pendingPath(s.id), 'utf8');
    pendingCount = (txt.match(/^- /gm) || []).length;
  } catch { /* no pending file */ }
  return {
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
    pendingMemory: pendingCount > 0,
    pendingCount,
    lastActive: s.lastActivity ?? null,
    snippet: lastLineSnippet(s.buffer),
  };
};

// Live sessions whose memory scope matches {scope,key} (Plan 2 delta-enqueue eligibility).
function runningSessionsInScope({ scope, key }: { scope: string; key: string }): Session[] {
  const out: Session[] = [];
  for (const s of sessions.values()) {
    if (s.reserved) continue;
    if (scope === 'feature' && s.feature === key) out.push(s);
    else if (scope === 'project' && s.project === key) out.push(s);
  }
  return out;
}

export {
  sessions, transcripts, spawnSession, summarize, setStatus,
  autoTrackFromSettings, startIdleReaper, scopeOfSession, runningSessionsInScope, psegForPath,
};
