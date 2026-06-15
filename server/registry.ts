import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import * as pty from 'node-pty';

import { REPO_ROOT, DEFAULT_CMD, PORT, BUFFER_LIMIT, tokenize, withTowerConfig } from './config';
import { broadcast, broadcastAll } from './broadcast';
import type { Session, SpawnInput, SessionStatus } from './types';

// lib (CommonJS, allowJs → typed `any` across this boundary).
const { sanitizeSeg, slugify, psegFor } = require('../lib/vault/paths');
const { sessionDir, artifactsDir } = require('../lib/vault/layout');
const { writeSessionMeta, defaultSessionMeta, ensureFeature, bumpNextIndex, readFeatureMeta, writeFeatureMeta } = require('../lib/vault/meta');
const { reindexSession, getWebIndex } = require('../lib/vault/webindex');
const { isInternalPath } = require('../lib/ops/internalProject');
const { trackProject, listProjects } = require('../lib/projects');
const { ensureTrusted } = require('../lib/claudeTrust');

// The session registry. PTYs live here independent of any WebSocket; killed only on
// explicit DELETE or their own exit — that's what lets sessions survive a refresh.
const sessions = new Map<string, Session>();
const transcripts = new Map<string, string>();

// Sniff localhost servers a session starts (vite/next/etc print `http://localhost:PORT`).
// Module-scoped but stateless across calls — `lastIndex` is reset before every exec scan.
// 0.0.0.0 is included (dev servers commonly bind it) and rendered back as localhost.
const LOCALHOST_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{2,5})/g;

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

const IDLE_MS = Number(process.env.TOWER_IDLE_MS || 5 * 60 * 1000);
const IDLE_TICK_MS = Number(process.env.TOWER_IDLE_TICK_MS || 30_000);
function startIdleReaper(): void {
  setInterval(() => {
    const now = Date.now();
    for (const s of sessions.values()) {
      // Only a turn-in-flight (`working`) decays to idle when it goes quiet (a hung /
      // non-Claude CLI never reaches a clean Stop). `new` and `needs-you` are sticky —
      // they never time-decay (spec §2a transition map).
      if (s.status === 'working' && s.lastActivity && now - s.lastActivity > IDLE_MS) {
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
  const args = withTowerConfig(file, rawArgs);

  const id = project.id || crypto.randomUUID();
  const reusing = !!project.meta;

  // Resolve scope as data. On restart we reuse the persisted meta verbatim.
  let fid: string; let pseg: string; let meta: any;
  if (reusing) {
    // reuse the persisted meta (name/scope/transcript preserved) but bind it to THIS id
    // (restart keeps the same id; a DORMANT resume reuses the same id — no archive — so
    // id-keyed refs survive, while a LIVE resume mints a fresh id to spawn in parallel).
    // A reopened session enters `new` (live PTY, never-submitted-since-reopen) with no
    // stale override (cleared by reopen; the first UserPromptSubmit moves it to working).
    meta = { ...project.meta, status: 'new', statusOverride: null, id };
    fid = meta.feature;
    pseg = meta.project;
  } else {
    // `project.feature` is a FEATURE ID (fid) — never a display name. Keying spawn by name
    // (allocateFid(name)) was the root of the rename→duplicate-feature bug: a renamed feature's
    // fid no longer matches slugify(name), so a fresh fid was minted. We resolve the fid as-is;
    // a missing fid (or none) falls back to the always-present 'untracked' catch-all — the ONLY
    // feature spawn auto-creates (no ghost features minted from arbitrary names).
    fid = project.feature || 'untracked';
    let feat = readFeatureMeta(fid);
    if (!feat) {
      fid = 'untracked';
      feat = ensureFeature('Untracked', 'untracked');
    }
    pseg = psegForPath(project.path);
    // Keep the feature's ACTIVE project set in sync: spawning into a project makes it active
    // (pinned). Disabling a project is only ever an explicit modal removal — never a spawn
    // side-effect. (Untracked has no pinned set — every project it touches is active.)
    if (fid !== 'untracked') {
      feat.pinnedProjects = Array.isArray(feat.pinnedProjects) ? feat.pinnedProjects : [];
      if (!feat.pinnedProjects.includes(pseg)) { feat.pinnedProjects.push(pseg); writeFeatureMeta(fid, feat); }
    }
    const n = bumpNextIndex(fid);
    const name = `${feat.slug || slugify(feat.name)}-${n}`;
    meta = defaultSessionMeta({
      id, name, feature: fid, project: pseg, cwd: project.path,
      transcriptId: null, status: 'new',
    });
    meta.statusOverride = null;
  }
  // Persist the reserved flag so an ops/internal session rehydrates HIDDEN, not as a
  // dormant user row (persisted.ts filters meta.reserved). Plan 2 spawns these.
  if (isInternalPath(project.path)) meta.reserved = true;

  // Feature add-dir propagation (§2d): every repo pinned to the feature is wired into
  // THIS session via --add-dir, so any session can read/edit any of the feature's repos
  // (cwd = the project it was spawned under; the rest = add-dirs). pinnedProjects are
  // PSEGS — resolve each to an absolute path (added_dirs is absolute, like the route's).
  try {
    const feat = readFeatureMeta(fid);
    const projIdx = (getWebIndex().projects || {}) as Record<string, { path?: string }>;
    // Resolve a pinned pseg → ABSOLUTE path: web.json.projects (session-bearing) first, then
    // projects.json (empty/just-linked). NEVER fall back to the pseg itself — a pseg passed to
    // `--add-dir` is a bogus relative path that makes Claude error on startup (the bug that left
    // a session unloadable).
    const resolvePseg = (pseg: string): string | null => {
      if (projIdx[pseg] && projIdx[pseg].path) return projIdx[pseg].path as string;
      const tracked = listProjects().find((p: any) => psegForPath(p.path) === pseg);
      return (tracked && tracked.path) || null;
    };
    const repoPaths: string[] = ((feat && feat.pinnedProjects) || [])
      .map(resolvePseg)
      .filter(Boolean) as string[];
    // added_dirs MUST be absolute, existing paths (≠ the cwd). Sanitize the union so any legacy
    // pseg/garbage that crept in (pre-fix) is dropped here and re-persisted clean below.
    meta.added_dirs = [...new Set([...(meta.added_dirs || []), ...repoPaths])]
      .filter((d: string) => d && d !== project.path && path.isAbsolute(d) && fs.existsSync(d));
  } catch { /* feature may not exist yet (first spawn allocates it) — ignore */ }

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
    TOWER_PROJECT: pseg,
    TOWER_FEATURE: fid,
    TOWER_SESSION: id,                 // === registry key
    TOWER_ARTIFACTS_DIR: aDir,
    TOWER_NOTIFY_URL: `http://127.0.0.1:${PORT}`,
    // Absolute path to THIS repo, so the committed `.mcp.json` can reference the
    // tower MCP server portably as `${TOWER_REPO}/mcp/tower-mcp.js` instead of a
    // machine-specific hardcoded path. (CLAUDE_PROJECT_DIR can't be used here — it
    // resolves to the user's session cwd, not this repo.)
    TOWER_REPO: REPO_ROOT,
    ...(project.env || {}),
  });

  // Pre-accept Claude's folder-trust dialog for the cwd + every --add-dir target, so the headless
  // browser PTY never blocks on a "Do you trust the files in this folder?" keypress nobody can
  // press (trust is NOT covered by --dangerously-skip-permissions). Only meaningful for `claude`.
  if (path.basename(file) === 'claude') ensureTrusted([project.path, ...((meta.added_dirs as string[]) || [])]);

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
    status: 'new',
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

  // Seed from persisted ports so a reopened session doesn't re-broadcast known ports as
  // "new" — but they ARE durable (summarize() surfaces meta.livePorts so the chip / live
  // pane re-appears on reload/attach for ANY session, not just the active one — §4e).
  session._seenPorts = new Set<number>(session.meta.livePorts || []);
  const tower = Number(PORT);
  term.onData((data) => {
    session.buffer += data;
    if (session.buffer.length > BUFFER_LIMIT) session.buffer = session.buffer.slice(-BUFFER_LIMIT);
    session.lastActivity = Date.now();
    broadcast(session, { type: 'output', sessionId: id, data });
    // Sniff localhost servers (one detect per port per session). Scan an ANSI-stripped
    // sliding TAIL of the buffer (not the raw chunk) so a URL split across two PTY reads
    // — or wrapped in color escapes — is still caught. New ports persist to meta.livePorts
    // (durable) AND emit a live port-detected frame the client turns into a chip.
    const tail = session.buffer.length > 4096 ? session.buffer.slice(-4096) : session.buffer;
    const clean = tail.replace(ANSI_RE, '');
    LOCALHOST_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = LOCALHOST_RE.exec(clean)) !== null) {
      const port = Number(m[1]);
      if (port < 1 || port > 65535 || port === tower || session._seenPorts!.has(port)) continue;
      session._seenPorts!.add(port);
      session.meta.livePorts = [...new Set([...(session.meta.livePorts || []), port])];
      try { writeSessionMeta(id, session.meta); } catch { /* ignore */ }
      broadcast(session, { type: 'port-detected', sessionId: id, port, url: `http://localhost:${port}` } as any);
    }
  });

  term.onExit(({ exitCode, signal }) => {
    if (session._replaced) return;
    const naturalExit = sessions.get(id) === session;
    // A non-clean exit (non-zero code OR killed by a signal) is a CRASH → `error`
    // (sticky until reopened); a clean exit (code 0, no signal) is `inactive` (§2a).
    // Persisted to meta.status BEFORE reindexSession so web.json's {...meta} dormant row
    // carries the right state. A hard server kill never runs onExit — persisted.ts
    // normalizes a stale live status to `inactive` on rehydrate (the restart→inactive path).
    const clean = exitCode === 0 && !signal;
    if (naturalExit) {
      try {
        session.meta.status = clean ? 'inactive' : 'error';
        session.status = session.meta.status;
        writeSessionMeta(id, session.meta);
      } catch { /* ignore */ }
    }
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
    // v6 §2e/§5c/§4e — the manual override, star, and durable live ports.
    statusOverride: s.meta?.statusOverride ?? null,
    starred: !!s.meta?.starred,
    livePorts: s.meta?.livePorts || [],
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
