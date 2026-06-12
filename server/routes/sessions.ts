import express from 'express';
import fs from 'fs';
import path from 'path';
import type { Deps } from '../types';
import { scopeOfSession } from '../registry';
import { RESUME_BASE, REPO_ROOT, optionalRequire } from '../config';

// lib (CommonJS, allowJs → any)
const { writeMeta } = require('../../lib/vault/meta');
const { scopePath, sanitizeSeg } = require('../../lib/vault/paths');
const { reindexScope } = require('../../lib/vault/manifest');
const { trackProject } = require('../../lib/projects');
const { nameFromTranscript } = require('../../lib/vault/naming');

export function makeSessionsRouter(deps: Deps): express.Router {
  const r = express.Router();

  // GET /api/sessions
  r.get('/api/sessions', (_req: express.Request, res: express.Response) => {
    // Hide reserved (ops/internal) sessions from the normal listing.
    res.json([...deps.sessions.values()].filter((s) => !s.reserved).map(deps.summarize));
  });

  // POST /api/sessions
  r.post('/api/sessions', (req: express.Request, res: express.Response) => {
    const { path: projectPath, name, cmd, project, feature } = (req.body || {}) as any;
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
      const session = deps.spawnSession({
        path: projectPath,
        name: name || path.basename(projectPath) || projectPath,
        ...(project ? { project } : {}),
        ...(feature ? { feature } : {}),
        ...(cmd ? { cmd } : {}),
      });
      res.status(201).json(deps.summarize(session));
    } catch (err) {
      // e.g. the project directory no longer exists, or the command isn't found.
      res.status(500).json({ error: `failed to start session: ${(err as any).message}` });
    }
  });

  // DELETE /api/sessions/:id
  r.delete('/api/sessions/:id', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    session.pty.kill();
    if (session.transcriptId) deps.transcripts.delete(session.transcriptId);
    deps.sessions.delete(session.id);
    res.status(204).end();
  });

  // POST /api/sessions/:id/rename
  r.post('/api/sessions/:id/rename', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    const { name } = (req.body || {}) as any;
    if (!name || typeof name !== 'string') return res.status(400).json({ error: 'name is required' });
    session.meta.name = name;
    session.meta.name_source = 'manual';
    session.label = name;
    writeMeta(scopeOfSession(session), session.meta);
    deps.broadcast(session, { type: 'renamed', sessionId: session.id, name, name_source: 'manual' });
    res.json({ ok: true, name });
  });

  // POST /api/sessions/:id/move
  r.post('/api/sessions/:id/move', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    const { project, feature } = (req.body || {}) as any;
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
      return res.status(500).json({ error: `move failed: ${(e as any).message}` });
    }
    writeMeta(scopeOfSession(session), session.meta);
    reindexScope(newDir);
    deps.broadcast(session, { type: 'tree', sessionId: session.id });
    res.json({ ok: true, project: session.project, feature: session.feature });
  });

  // POST /api/sessions/:id/duplicate
  r.post('/api/sessions/:id/duplicate', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    try {
      const dup = deps.spawnSession({
        path: session.cwd, name: session.projectName,
        project: session.project, feature: session.feature, cmd: session.cmd,
      });
      res.status(201).json(deps.summarize(dup));
    } catch (e) {
      res.status(500).json({ error: `duplicate failed: ${(e as any).message}` });
    }
  });

  // POST /api/sessions/:id/restart
  r.post('/api/sessions/:id/restart', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    const { id, cwd, project, feature, meta, cmd } = session;
    session._replaced = true;          // suppress the old PTY's exit delete/broadcast
    try { session.pty.kill(); } catch { /* ignore */ }
    deps.sessions.delete(id);
    try {
      const fresh = deps.spawnSession({ path: cwd, project, feature, cmd, id, meta });
      res.json(deps.summarize(fresh));
    } catch (e) {
      res.status(500).json({ error: `restart failed: ${(e as any).message}` });
    }
  });

  // POST /api/sessions/:id/add-dir
  r.post('/api/sessions/:id/add-dir', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    const { dir } = (req.body || {}) as any;
    if (!dir || typeof dir !== 'string') return res.status(400).json({ error: 'dir is required' });
    if (!session.meta.added_dirs.includes(dir)) session.meta.added_dirs.push(dir);
    writeMeta(scopeOfSession(session), session.meta);
    try { trackProject(dir); } catch { /* ignore */ }
    deps.broadcast(session, { type: 'tree', sessionId: session.id });
    res.json({ ok: true, added_dirs: session.meta.added_dirs });
  });

  // POST /api/sessions/:id/resume
  r.post('/api/sessions/:id/resume', (req: express.Request, res: express.Response) => {
    const { transcriptId } = (req.body || {}) as any;
    if (!transcriptId) return res.status(400).json({ error: 'transcriptId is required' });
    // Focus an existing live session mapped to this transcript, if any (§9).
    const liveId = deps.transcripts.get(transcriptId);
    if (liveId && deps.sessions.has(liveId)) {
      return res.json({ ...deps.summarize(deps.sessions.get(liveId)!), resumed: 'focus' });
    }
    // Otherwise spawn a new session that resumes the transcript.
    const base = deps.sessions.get(req.params.id);
    try {
      const fresh = deps.spawnSession({
        path: base ? base.cwd : process.cwd(),
        project: base ? base.project : undefined,
        feature: base ? base.feature : undefined,
        cmd: `${RESUME_BASE} ${transcriptId}`,
      });
      res.status(201).json({ ...deps.summarize(fresh), resumed: 'spawn' });
    } catch (e) {
      res.status(500).json({ error: `resume failed: ${(e as any).message}` });
    }
  });

  // POST /api/sessions/:id/status  (local bus — hook ingestion)
  r.post('/api/sessions/:id/status', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    const { status, source } = (req.body || {}) as any;

    // First Stop runs the auto-naming heuristic ONCE, never over a manual name.
    // Keyed on source === 'stop' (not on the resulting status) so Stop→active still triggers it.
    // Runs BEFORE setStatus so the single writeMeta in setStatus also persists the new name.
    if (source === 'stop' && session.meta.name_source !== 'manual' && !(session as any)._autoNamed) {
      (session as any)._autoNamed = true;
      const label = nameFromTranscript(session.transcriptId);
      if (label) {
        session.meta.name = label;
        session.meta.name_source = 'auto';
        session.label = label;
        deps.broadcast(session, { type: 'renamed', sessionId: session.id, name: label, name_source: 'auto' });
      }
    }
    // setStatus does the single writeMeta + broadcast, capturing any name change above.
    if (status) deps.setStatus(session, status);
    res.json({ ok: true, status: session.status });
  });

  // POST /api/sessions/:id/transcript
  r.post('/api/sessions/:id/transcript', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    const { transcriptId, source } = (req.body || {}) as any;
    if (transcriptId) {
      // startup|clear|resume|compact all keep the SAME Fleet session id under a
      // possibly-new transcript id (invariant 2) — never spawn or kill here.
      if (session.transcriptId) deps.transcripts.delete(session.transcriptId);
      session.transcriptId = transcriptId;
      session.meta.transcriptId = transcriptId;
      deps.transcripts.set(transcriptId, session.id);
      writeMeta(scopeOfSession(session), session.meta);
    }
    const out: any = { ok: true, sessionId: session.id, transcriptId: session.transcriptId, source };
    // SessionStart context seam (Plan 2): attach the assembled context block if built.
    const mem = optionalRequire(path.join(REPO_ROOT, 'lib', 'memory'));
    if (mem && typeof mem.buildSessionStartContext === 'function') {
      try { out.context = mem.buildSessionStartContext(session); } catch { /* ignore */ }
    }
    res.json(out);
  });

  return r;
}
