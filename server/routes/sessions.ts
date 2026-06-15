import express from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { Deps, SessionStatus } from '../types';
import { RESUME_BASE, DEFAULT_CMD, REPO_ROOT, optionalRequire } from '../config';
import { listPersisted } from '../persisted';

// lib (CommonJS, allowJs → any)
const { writeSessionMeta, readSessionMeta, defaultSessionMeta, readFeatureMeta, ensureFeature, bumpNextIndex } = require('../../lib/vault/meta');
const { slugify } = require('../../lib/vault/paths');
const { reindexSession, getWebIndex, rebuildWebIndex } = require('../../lib/vault/webindex');
const { sessionDir } = require('../../lib/vault/layout');
const { trackProject, claudeProjectsDir, encodeProjectDir, scanAllProjectTranscripts, transcriptsForDir } = require('../../lib/projects');
const { psegFor, vaultRoot } = require('../../lib/vault/paths');
const { nameFromTranscript } = require('../../lib/vault/naming');
const { readAndClearPending } = require('../../lib/vault/pending');

// The state-gated manual override map (§2e): for the CURRENT status, the soft intent
// states a user may move TO. `working` (absent) is locked; `new` may be marked seen
// (idle) or flagged (needs-you); needs-you ↔ idle is the freely-toggled intent pair.
const SOFT_MOVES: Record<string, SessionStatus[]> = {
  new: ['idle', 'needs-you'],
  'needs-you': ['idle'],
  idle: ['needs-you'],
};

// The six valid states (§2a) — guards the /status hook bus against stamping a bad value.
const VALID_STATUSES = new Set<SessionStatus>(['error', 'inactive', 'new', 'working', 'needs-you', 'idle']);

// Best-effort first user prompt from a transcript .jsonl (chunked head read).
function firstPromptOf(jsonlPath: string): string {
  try {
    const fd = fs.openSync(jsonlPath, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    for (const line of buf.slice(0, n).toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      let rec: any; try { rec = JSON.parse(line); } catch { continue; }
      const msg = rec.message || rec;
      const role = msg.role || rec.type;
      if (role === 'user') {
        const c = msg.content;
        const text = typeof c === 'string' ? c : Array.isArray(c) ? c.map((b: any) => b?.text || '').join(' ') : '';
        if (text && text.trim()) return text.trim().slice(0, 120);
      }
    }
  } catch { /* ignore */ }
  return '';
}

// Tear down EVERY live session: kill its PTY + drop the transcript mapping + remove it
// from the registry. This intentionally includes RESERVED ops/internal-project sessions
// (filtered from the API views but still live) — a deliberate "fresh start" tears those
// down too, interrupting any in-flight semantic op. Mirrors the single-DELETE dance: the
// pty.kill() fires onExit ASYNCHRONOUSLY, while the synchronous transcripts/sessions
// delete here run first — so onExit's naturalExit guard (sessions.get(id) === session)
// is already false and it skips the crash-stamp. We do NOT set `_replaced` (that would
// make onExit bail early, leak the settings fs.watch, and suppress the exit broadcast
// that tears down client terminals). Returns the count of live sessions torn down.
// Shared by the danger-zone DELETE /api/sessions and POST /api/vault/clear.
export function killAllLiveSessions(deps: Deps): number {
  const live = [...deps.sessions.values()];
  for (const session of live) {
    try { session.pty.kill(); } catch { /* best-effort */ }
    if (session.transcriptId) deps.transcripts.delete(session.transcriptId);
    deps.sessions.delete(session.id);
  }
  return live.length;
}

export function makeSessionsRouter(deps: Deps): express.Router {
  const r = express.Router();

  // GET /api/sessions — live ∪ dormant (persisted). Reserved hidden; deduped by id + transcriptId.
  r.get('/api/sessions', (_req: express.Request, res: express.Response) => {
    const live = [...deps.sessions.values()].filter((s: any) => !s.reserved).map(deps.summarize);
    const liveIds = new Set(live.map((s: any) => s.id));
    const liveTranscripts = new Set(live.map((s: any) => s.transcriptId).filter(Boolean));
    const persisted = listPersisted().filter((p) =>
      !liveIds.has(p.id) && (!p.transcriptId || !liveTranscripts.has(p.transcriptId)));
    res.json([...live, ...persisted]);
  });

  // POST /api/sessions — spawn. `feature` is a FEATURE ID (fid), not a name. An unknown fid is
  // rejected (never silently minted — that caused the rename→duplicate-feature bug); omit it (or
  // pass 'untracked') to land in the always-present Untracked catch-all.
  r.post('/api/sessions', (req: express.Request, res: express.Response) => {
    const { path: projectPath, name, cmd, project, feature } = (req.body || {}) as any;
    if (!projectPath || typeof projectPath !== 'string') return res.status(400).json({ error: 'path is required' });
    try { if (!fs.statSync(projectPath).isDirectory()) return res.status(400).json({ error: `not a directory: ${projectPath}` }); }
    catch { return res.status(400).json({ error: `directory not found: ${projectPath}` }); }
    if (feature && typeof feature === 'string' && feature !== 'untracked' && !readFeatureMeta(feature)) {
      return res.status(400).json({ error: `no such feature: ${feature} (spawn takes a feature id, not a name)` });
    }
    try {
      const session = deps.spawnSession({
        path: projectPath,
        name: name || path.basename(projectPath) || projectPath,
        ...(project ? { project } : {}),
        ...(feature ? { feature } : {}),
        ...(cmd ? { cmd } : {}),
      });
      res.status(201).json(deps.summarize(session));
    } catch (err) {
      res.status(500).json({ error: `failed to start session: ${(err as any).message}` });
    }
  });

  // POST /api/sessions/adopt — §20(b): adopt a raw (never-Tower) transcript into a feature.
  // Creates a NEW dormant session (no PTY); first open runs `claude --resume <transcriptId>`.
  r.post('/api/sessions/adopt', (req: express.Request, res: express.Response) => {
    const { feature, project, transcriptId, cwd } = (req.body || {}) as any;
    if (!transcriptId || typeof transcriptId !== 'string') return res.status(400).json({ error: 'transcriptId is required' });
    if (!feature || typeof feature !== 'string') return res.status(400).json({ error: 'feature (fid) is required' });
    // `feature` is a FEATURE ID (the client creates a new feature first if needed). Use it as-is;
    // only the 'untracked' catch-all is auto-ensured. An unknown fid is rejected (no ghost minting).
    let fmeta = readFeatureMeta(feature);
    if (!fmeta) {
      if (feature === 'untracked') fmeta = ensureFeature('Untracked', 'untracked');
      else return res.status(400).json({ error: `no such feature: ${feature} (adopt takes a feature id, not a name)` });
    }
    const fid = feature;
    const n = bumpNextIndex(fid);
    const id = crypto.randomUUID();
    const pseg = project || 'adopted';
    const meta = defaultSessionMeta({
      id, name: `${fmeta.slug || slugify(fmeta.name)}-${n}`, feature: fid, project: pseg,
      cwd: cwd || '', transcriptId, status: 'inactive',
    });
    writeSessionMeta(id, meta);
    try { reindexSession(id); } catch { /* derived — non-fatal */ }
    deps.broadcastAll({ type: 'tree', sessionId: id });
    res.status(201).json({
      id, name: meta.name, name_source: 'default', project: pseg, feature: fid, session: id,
      cwd: meta.cwd, transcriptId, status: 'inactive', running: false, cost: null, tags: [], cmd: '',
      projectPath: meta.cwd, projectName: pseg, label: meta.name,
    });
  });

  // GET /api/projects/:pseg/transcripts — §20(b): list a project's raw .jsonl conversations.
  r.get('/api/projects/:pseg/transcripts', (req: express.Request, res: express.Response) => {
    const pseg = req.params.pseg;
    const proj = (getWebIndex().projects || {})[pseg];
    if (!proj || !proj.path) return res.json({ transcripts: [] });
    const dir = path.join(claudeProjectsDir(), encodeProjectDir(proj.path));
    // known transcriptIds across all sessions (abs path OR basename uuid)
    const known = new Set<string>();
    for (const m of Object.values(getWebIndex().sessions || {}) as any[]) {
      if (m && m.transcriptId) { known.add(m.transcriptId); known.add(path.basename(m.transcriptId, '.jsonl')); }
    }
    let files: string[] = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch { /* none */ }
    const out = files.map((f) => {
      const abs = path.join(dir, f);
      let mtime = 0; try { mtime = fs.statSync(abs).mtimeMs; } catch { /* ignore */ }
      return { transcriptId: abs, firstPrompt: firstPromptOf(abs), mtime, alreadyTower: known.has(abs) || known.has(path.basename(f, '.jsonl')) };
    }).sort((a, b) => b.mtime - a.mtime);
    res.json({ transcripts: out });
  });

  // The set of transcriptIds already owned by a Tower session (abs path OR basename uuid), used
  // to mark/exclude raw transcripts that were already imported.
  function knownTranscriptSet(): Set<string> {
    const known = new Set<string>();
    for (const m of Object.values(getWebIndex().sessions || {}) as any[]) {
      if (m && m.transcriptId) { known.add(m.transcriptId); known.add(path.basename(m.transcriptId, '.jsonl')); }
    }
    return known;
  }

  // GET /api/transcripts/groups — the import inbox accordion (cheap headers, NO firstPrompt reads).
  // Every ~/.claude/projects folder with at least one not-yet-imported transcript, newest-first.
  // The reserved internal/vault project (cwd = vault root) is excluded — users never import ops.
  r.get('/api/transcripts/groups', (_req: express.Request, res: express.Response) => {
    const known = knownTranscriptSet();
    let internalRoot = ''; try { internalRoot = vaultRoot(); } catch { /* none */ }
    const groups = scanAllProjectTranscripts()
      .filter((g: any) => g.projectPath !== internalRoot)
      .map((g: any) => {
        const unimported = g.transcripts.filter((t: any) => !(known.has(t.id) || known.has(t.basename))).length;
        return { dir: g.dir, projectPath: g.projectPath, projectName: g.projectName, count: g.transcripts.length, unimported, latestMtime: g.latestMtime };
      })
      .filter((g: any) => g.unimported > 0)
      .sort((a: any, b: any) => b.latestMtime - a.latestMtime);
    res.json({ groups });
  });

  // GET /api/transcripts?dir=<encoded> — lazily list ONE project's un-imported rows (fired when a
  // group expands). Keyed by the encoded folder name so it works for untracked projects too; the
  // dir is sanitized to a single segment in transcriptsForDir (no traversal). 400 on a bad dir.
  r.get('/api/transcripts', (req: express.Request, res: express.Response) => {
    const rows = transcriptsForDir(req.query.dir);
    if (rows === null) return res.status(400).json({ error: 'a valid dir is required' });
    const known = knownTranscriptSet();
    const transcripts = rows
      .filter((t: any) => !(known.has(t.transcriptId) || known.has(t.basename)))
      .map((t: any) => ({ transcriptId: t.transcriptId, firstPrompt: firstPromptOf(t.transcriptId), mtime: t.mtime }));
    res.json({ transcripts });
  });

  // POST /api/sessions/adopt-bulk — import N raw transcripts into ONE feature (§20b, batched).
  // Body: { feature: <fid>, items: [{ transcriptId, cwd }] }. Owns cwd→pseg server-side (the
  // folder encoding is lossy + collision-suffixed, so the client can't be trusted to guess it):
  // each item's pseg is derived via psegFor against a taken-map that accumulates across the batch,
  // so two same-basename projects in one batch still get distinct segments. ONE rebuild + ONE
  // broadcast for the whole batch. Cross-project selections are intended (feature.projects widens).
  r.post('/api/sessions/adopt-bulk', (req: express.Request, res: express.Response) => {
    const { feature, items } = (req.body || {}) as any;
    if (!feature || typeof feature !== 'string') return res.status(400).json({ error: 'feature (fid) is required' });
    if (!Array.isArray(items) || items.length === 0) return res.status(400).json({ error: 'items[] is required' });
    let fmeta = readFeatureMeta(feature);
    if (!fmeta) {
      if (feature === 'untracked') fmeta = ensureFeature('Untracked', 'untracked');
      else return res.status(400).json({ error: `no such feature: ${feature} (adopt takes a feature id, not a name)` });
    }
    const fid = feature;
    const slug = fmeta.slug || slugify(fmeta.name);
    // Seed the collision taken-map from the live web index, then claim each project as we go.
    const taken: Record<string, string> = {};
    for (const [pseg, p] of Object.entries((getWebIndex().projects || {}) as Record<string, any>)) {
      if (p && p.path) taken[pseg] = p.path;
    }
    const created: any[] = [];
    for (const it of items) {
      const transcriptId = it && typeof it.transcriptId === 'string' ? it.transcriptId : '';
      const cwd = it && typeof it.cwd === 'string' ? it.cwd : '';
      if (!transcriptId) continue;
      if (cwd) { try { trackProject(cwd); } catch { /* projects.json best-effort */ } }
      const pseg = cwd ? psegFor(cwd, taken) : 'adopted';
      if (cwd) taken[pseg] = cwd; // claim so a later same-basename cwd in this batch disambiguates
      const n = bumpNextIndex(fid);
      const id = crypto.randomUUID();
      const meta = defaultSessionMeta({
        id, name: `${slug}-${n}`, feature: fid, project: pseg,
        cwd, transcriptId, status: 'inactive',
      });
      writeSessionMeta(id, meta);
      created.push({
        id, name: meta.name, name_source: 'default', project: pseg, feature: fid, session: id,
        cwd, transcriptId, status: 'inactive', running: false, cost: null, tags: [], cmd: '',
        projectPath: cwd, projectName: pseg, label: meta.name,
      });
    }
    rebuildWebIndex();
    deps.broadcastAll({ type: 'tree', sessionId: '*' } as any);
    res.status(201).json({ created });
  });

  // DELETE /api/sessions — DANGER ZONE bulk action (spec §8c). HARD-deletes EVERY session:
  // kill all live PTYs + clear the registry, then remove every sessions/<id>/ dir on disk
  // (live AND dormant). This is the explicit inv-9 EXCEPTION — a deliberate user reset, NOT
  // the automated lifecycle (the per-:id route above stays archival). Session dirs are
  // resolved via layout.js#sessionDir (never a raw string-join); the rm target is always a
  // single id-keyed dir under the vault, never an unbounded path.
  r.delete('/api/sessions', (_req: express.Request, res: express.Response) => {
    const deleted = killAllLiveSessions(deps);
    // Remove every on-disk session dir (the dormant rows too). Enumerate ids from the
    // sessions/ listing; each rm target is resolver-built (sessionDir(id)).
    const sessionsParent = path.dirname(sessionDir('_'));
    let ids: string[] = [];
    try { ids = fs.readdirSync(sessionsParent, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); }
    catch { ids = []; }
    for (const id of ids) {
      try { fs.rmSync(sessionDir(id), { recursive: true, force: true }); } catch { /* best-effort */ }
    }
    rebuildWebIndex();
    deps.broadcastAll({ type: 'tree', sessionId: '*' } as any);
    res.json({ ok: true, deleted: ids.length || deleted });
  });

  // DELETE /api/sessions/:id — archive (invariant 9) + kill; does NOT resurface as dormant.
  r.delete('/api/sessions/:id', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    try {
      writeSessionMeta(session.id, { ...session.meta, archived: true });
      reindexSession(session.id);
    } catch { /* best-effort archival */ }
    // pty.kill() fires onExit ASYNCHRONOUSLY; the synchronous sessions.delete below runs
    // first, so onExit's naturalExit (sessions.get(id) === session) is already false → it
    // skips the crash-stamp. We do NOT set _replaced here: that would make onExit bail at
    // its first line and leak the settings fs.watch + suppress the exit broadcast.
    session.pty.kill();
    if (session.transcriptId) deps.transcripts.delete(session.transcriptId);
    deps.sessions.delete(session.id);
    res.status(204).end();
  });

  // POST /api/sessions/:id/rename
  r.post('/api/sessions/:id/rename', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    const persisted = session ? session.meta : readSessionMeta(req.params.id);
    if (!persisted) return res.status(404).json({ error: 'no such session' });
    const source = (req.body || {}).source === 'agent' ? 'agent' : 'manual';
    let name = String((req.body || {}).name || '').trim();
    if (!name) return res.status(400).json({ error: 'name is required' });
    const words = name.split(/\s+/);
    if (words.length > 5) name = words.slice(0, 5).join(' ');  // ≤5 words (#16)
    // Agent renames never clobber a manual name.
    if (source === 'agent' && persisted.name_source === 'manual') return res.json({ ok: true, name: persisted.name, skipped: true });
    persisted.name = name;
    persisted.name_source = source === 'agent' ? 'auto' : 'manual';
    writeSessionMeta(req.params.id, persisted);
    try { reindexSession(req.params.id); } catch { /* derived web.json — non-fatal */ }
    if (session) {
      session.label = name;
      deps.broadcast(session, { type: 'renamed', sessionId: session.id, name, name_source: persisted.name_source } as any);
    } else {
      deps.broadcastAll({ type: 'renamed', sessionId: req.params.id, name, name_source: persisted.name_source } as any);
    }
    res.json({ ok: true, name });
  });

  // POST /api/sessions/:id/rename-with-ai — unlock name_source to 'auto' and inject the
  // /tower-rename slash command (the tower-user plugin skill that's actually loaded; the
  // un-namespaced /rename is not on a Claude command path).
  r.post('/api/sessions/:id/rename-with-ai', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    const persisted = session ? session.meta : readSessionMeta(req.params.id);
    if (!persisted) return res.status(404).json({ error: 'no such session' });
    persisted.name_source = 'auto';                     // unlock so the agent rename applies
    writeSessionMeta(req.params.id, persisted);
    if (session) { try { session.pty.write('/tower-rename\r'); } catch { /* ignore */ } }
    res.json({ ok: true });
  });

  // POST /api/sessions/:id/move — FIELD REWRITE (flat id-keyed folders; no folder move).
  // body.feature is an EXISTING fid; reject unknown (404). Recomputes both features' rollups.
  r.post('/api/sessions/:id/move', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    const { feature } = (req.body || {}) as any;
    if (!feature || typeof feature !== 'string') return res.status(400).json({ error: 'feature (fid) is required' });
    if (!readFeatureMeta(feature)) return res.status(404).json({ error: `no such feature: ${feature}` });
    // live session OR dormant meta on disk
    const meta = session ? session.meta : readSessionMeta(req.params.id);
    if (!meta) return res.status(404).json({ error: 'no such session' });
    meta.feature = feature;
    if (session) session.feature = feature;
    writeSessionMeta(req.params.id, meta);
    rebuildWebIndex(); // recompute both features' sessionIds/projects + the session slice
    deps.broadcastAll({ type: 'tree', sessionId: req.params.id });
    res.json({ ok: true, feature });
  });

  // POST /api/sessions/:id/duplicate
  r.post('/api/sessions/:id/duplicate', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    try {
      const dup = deps.spawnSession({ path: session.cwd, name: session.projectName, feature: session.feature, cmd: session.cmd });
      res.status(201).json(deps.summarize(dup));
    } catch (e) { res.status(500).json({ error: `duplicate failed: ${(e as any).message}` }); }
  });

  // POST /api/sessions/:id/restart
  r.post('/api/sessions/:id/restart', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    const { id, cwd, meta, cmd } = session;
    session._replaced = true;
    try { session.pty.kill(); } catch { /* ignore */ }
    deps.sessions.delete(id);
    try {
      const fresh = deps.spawnSession({ path: cwd, cmd, id, meta });
      res.json(deps.summarize(fresh));
    } catch (e) { res.status(500).json({ error: `restart failed: ${(e as any).message}` }); }
  });

  // POST /api/sessions/:id/add-dir
  r.post('/api/sessions/:id/add-dir', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    const { dir } = (req.body || {}) as any;
    if (!dir || typeof dir !== 'string') return res.status(400).json({ error: 'dir is required' });
    if (!session.meta.added_dirs.includes(dir)) session.meta.added_dirs.push(dir);
    writeSessionMeta(session.id, session.meta);
    try { trackProject(dir); } catch { /* ignore */ }
    // Live-inject into the running PTY so the dir takes effect now (skip mid-turn 'working').
    if (session.status !== 'working') { try { session.pty.write(`/add-dir ${dir}\r`); } catch { /* ignore */ } }
    deps.broadcast(session, { type: 'tree', sessionId: session.id });
    res.json({ ok: true, added_dirs: session.meta.added_dirs });
  });

  // POST /api/sessions/:id/share-memory { value } — per-session cross-project memory
  // sharing toggle (spec §12, default OFF). Drives cross-project delta + SessionStart digest.
  r.post('/api/sessions/:id/share-memory', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    session.meta.shareMemory = !!(req.body || {}).value;
    writeSessionMeta(session.id, session.meta);
    res.json({ ok: true, shareMemory: session.meta.shareMemory });
  });

  // POST /api/sessions/:id/resume — focus-or-spawn (no cascade).
  r.post('/api/sessions/:id/resume', (req: express.Request, res: express.Response) => {
    const { transcriptId, path: cwd } = (req.body || {}) as any;
    const persistedMeta = readSessionMeta(req.params.id);
    const tid = transcriptId || (persistedMeta && persistedMeta.transcriptId);
    const liveId = tid && deps.transcripts.get(tid);
    if (liveId && deps.sessions.has(liveId)) {
      return res.json({ ...deps.summarize(deps.sessions.get(liveId)!), resumed: 'focus' });
    }
    const base = deps.sessions.get(req.params.id);
    const scope = base
      ? { path: base.cwd, feature: base.feature }
      : { path: (persistedMeta && persistedMeta.cwd) || cwd || process.cwd(), feature: persistedMeta && persistedMeta.feature };
    // No transcript → open a FRESH PTY in the same home (resumable only if a transcript exists).
    let resumeArg = (typeof tid === 'string' && tid.endsWith('.jsonl')) ? path.basename(tid, '.jsonl') : tid;
    // A transcript that's GONE from disk must also open fresh — `claude --resume <missing-id>`
    // errors on startup (that's the "absent transcript → fresh PTY" invariant). transcriptId is a
    // full .jsonl path for Tower-spawned sessions, so we can verify it directly.
    if (typeof tid === 'string' && tid.endsWith('.jsonl') && !fs.existsSync(tid)) resumeArg = null;
    const spawnInput: any = { ...scope };
    // Resume base (§2b): an explicit TOWER_RESUME_CMD wins (tests substitute a deterministic
    // command). Otherwise DERIVE `<session-base> --resume` so resume argv == fresh-spawn argv
    // plus `--resume <tid>` — never a hardcoded flag list. Prefer the session's OWN base cmd
    // (a live session's `base.cmd`, or a persisted `meta.cmd` if present) so reopen mirrors how
    // that specific session was originally spawned; fall back to DEFAULT_CMD. (meta.cmd is not
    // persisted today, so a dormant resume uses DEFAULT_CMD as base — same as the spawn cmd.)
    const baseResume = process.env.TOWER_RESUME_CMD
      ? RESUME_BASE
      : `${(persistedMeta && persistedMeta.cmd) || (base && base.cmd) || DEFAULT_CMD} --resume`;
    if (resumeArg) spawnInput.cmd = `${baseResume} ${resumeArg}`;
    // reuse the dormant meta so the same scope/name persist
    if (persistedMeta) {
      spawnInput.meta = { ...persistedMeta };
      // DORMANT (not in the live registry) → reuse the SAME id (#1), so the artifact
      // store and every id-keyed ref survive a restart. LIVE → mint a fresh uuid (a
      // parallel spawn), since reusing a live id would clobber its registry entry + PTY.
      if (!base) spawnInput.id = req.params.id;
    }
    try {
      const fresh = deps.spawnSession(spawnInput);
      // No archivePersisted — a dormant resume reuses the id, so there is no orphan row.
      deps.broadcastAll({ type: 'tree', sessionId: fresh.id });
      res.status(201).json({ ...deps.summarize(fresh), resumed: 'spawn' });
    } catch (e: any) { res.status(500).json({ error: `resume failed: ${e.message}` }); }
  });

  // POST /api/sessions/:id/archive — soft-archive a persisted session (invariant 9).
  r.post('/api/sessions/:id/archive', (req: express.Request, res: express.Response) => {
    const id = req.params.id;
    const meta = readSessionMeta(id);
    if (!meta) return res.status(404).json({ error: 'session not found on disk' });
    writeSessionMeta(id, { ...meta, archived: true });
    reindexSession(id);
    deps.broadcastAll({ type: 'tree', sessionId: id });
    res.json({ ok: true });
  });

  // POST /api/sessions/:id/status — local bus (hook ingestion). Map the hook SOURCE to a
  // state (§2a): Stop/Notification → needs-you (your turn); session-start leaves the
  // session in `new` (no change). A needs-you transition clears any sticky manual override
  // (a real signal supersedes intent). `working` is never settable here — it is entered
  // ONLY by /prompt (the transition-map invariant); we drop it defensively.
  r.post('/api/sessions/:id/status', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    const { status, source } = (req.body || {}) as any;
    const bySource: Record<string, SessionStatus | undefined> = {
      stop: 'needs-you', notification: 'needs-you', 'session-start': undefined,
    };
    let next = source in bySource ? bySource[source] : (status as SessionStatus | undefined);
    if (next === 'working') next = undefined; // working is /prompt-only — never via this bus
    // Never stamp an off-enum value (a raw body status that isn't one of the six states).
    if (next && !VALID_STATUSES.has(next)) next = undefined;
    if (next) {
      session.meta.statusOverride = null;
      deps.setStatus(session, next);
    }
    res.json({ ok: true, status: session.status });
  });

  // POST /api/sessions/:id/status-override — manual, state-gated status intent (§2e).
  // Only the soft intent pair (needs-you ↔ idle, + new → those) is settable, and ONLY
  // when live & not working. The server enforces the lock: any change while `working`
  // is rejected with 409 (Claude is mid-response — status is locked). The chosen value
  // is a sticky meta.statusOverride that wins over the soft derivation but is cleared by
  // the next UserPromptSubmit (→working) or PTY exit (→inactive/error).
  r.post('/api/sessions/:id/status-override', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    if (session.status === 'working') return res.status(409).json({ error: 'locked while working' });
    const want = String((req.body || {}).status || '');
    const allowed = SOFT_MOVES[session.status] || [];
    if (!allowed.includes(want as SessionStatus)) {
      return res.status(400).json({ error: `cannot move ${session.status} → ${want}` });
    }
    session.meta.statusOverride = want;
    deps.setStatus(session, want as SessionStatus);
    res.json({ ok: true, status: want });
  });

  // POST /api/sessions/:id/star { value } — toggle the §5c star (float to ★ cluster).
  // Persisted to meta.starred + surfaced in web.json (via {...meta}) + summarize(). Works
  // for a live OR a dormant (on-disk) session. (The star UI lands in P11.)
  r.post('/api/sessions/:id/star', (req: express.Request, res: express.Response) => {
    const id = req.params.id;
    const session = deps.sessions.get(id);
    const meta = session ? session.meta : readSessionMeta(id);
    if (!meta) return res.status(404).json({ error: 'no such session' });
    meta.starred = !!(req.body || {}).value;
    writeSessionMeta(id, meta);
    try { reindexSession(id); } catch { /* derived — non-fatal */ }
    deps.broadcastAll({ type: 'tree', sessionId: id });
    res.json({ ok: true, starred: meta.starred });
  });

  // POST /api/sessions/:id/dismiss — acknowledge a crash: error → inactive (§2e). Operates
  // on the DORMANT on-disk row (a crashed session has no live PTY). No-op (still ok) if the
  // row isn't in `error`. Reopen→new and Restart→new already exist via /resume and /restart
  // (both now spawn `new`).
  r.post('/api/sessions/:id/dismiss', (req: express.Request, res: express.Response) => {
    const id = req.params.id;
    const meta = readSessionMeta(id);
    if (!meta) return res.status(404).json({ error: 'no such session' });
    if (meta.status === 'error') {
      meta.status = 'inactive';
      writeSessionMeta(id, meta);
      try { reindexSession(id); } catch { /* derived — non-fatal */ }
      deps.broadcastAll({ type: 'tree', sessionId: id });
    }
    res.json({ ok: true, status: meta.status });
  });

  // POST /api/sessions/:id/prompt — UserPromptSubmit seam (spec §7/§11/§2a/§2c-a). This
  // is the SOLE entry into `working` (the transition-map invariant). Read + CLEAR the
  // session's pending memory deltas and return them as additionalContext for the agent's
  // next turn; clear any sticky manual override; mark the session working; and (first
  // prompt only) run the immediate first-name heuristic moved here from /status (§2c-a) —
  // a useful label appears right away, never overwriting a `manual` name. Never 500s the
  // hook (returns empty context).
  r.post('/api/sessions/:id/prompt', (req: express.Request, res: express.Response) => {
    const id = req.params.id;
    let text = '';
    try { text = readAndClearPending(id); } catch { text = ''; }
    const session = deps.sessions.get(id);
    if (session) {
      if (!(session as any)._autoNamed && session.meta.name_source !== 'manual') {
        const label = nameFromTranscript(session.transcriptId);
        if (label) {
          // Only LOCK once we actually produced a name — at the very first prompt the
          // transcript may not be flushed yet (null), so we must retry on later prompts
          // instead of permanently disabling auto-naming.
          (session as any)._autoNamed = true;
          session.meta.name = label;
          session.meta.name_source = 'auto';
          session.label = label;
          writeSessionMeta(session.id, session.meta);          // persist → survives restart
          try { reindexSession(session.id); } catch { /* derived web.json — non-fatal */ }
          deps.broadcast(session, { type: 'renamed', sessionId: session.id, name: label, name_source: 'auto' });
        }
      }
      session.meta.statusOverride = null;
      try { deps.setStatus(session, 'working'); } catch { /* ignore */ }
    }
    res.json({ additionalContext: text || '', status: 'working' });
  });

  // POST /api/sessions/:id/transcript
  r.post('/api/sessions/:id/transcript', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    const { transcriptId, source } = (req.body || {}) as any;
    if (transcriptId) {
      if (session.transcriptId) deps.transcripts.delete(session.transcriptId);
      session.transcriptId = transcriptId;
      session.meta.transcriptId = transcriptId;
      deps.transcripts.set(transcriptId, session.id);
      writeSessionMeta(session.id, session.meta);
    }
    const out: any = { ok: true, sessionId: session.id, transcriptId: session.transcriptId, source };
    const mem = optionalRequire(path.join(REPO_ROOT, 'lib', 'memory'));
    if (mem && typeof mem.buildSessionStartContext === 'function') {
      try { out.context = mem.buildSessionStartContext(session, { source }); } catch { /* ignore */ }
    }
    res.json(out);
  });

  return r;
}
