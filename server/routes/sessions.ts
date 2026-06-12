import express from 'express';
import fs from 'fs';
import path from 'path';
import type { Deps } from '../types';
import { scopeOfSession } from '../registry';
import { RESUME_BASE, REPO_ROOT, optionalRequire } from '../config';
import { listPersisted } from '../persisted';

// lib (CommonJS, allowJs → any)
const { writeMeta, readMeta } = require('../../lib/vault/meta');
const { scopePath, sanitizeSeg } = require('../../lib/vault/paths');
const { reindexScope, getManifest } = require('../../lib/vault/manifest');
const { trackProject } = require('../../lib/projects');
const { nameFromTranscript } = require('../../lib/vault/naming');

export function makeSessionsRouter(deps: Deps): express.Router {
  const r = express.Router();

  // GET /api/sessions — live sessions merged with persisted (stopped) ones from disk.
  // Reserved (ops/internal) sessions are hidden; persisted rows are deduped against live
  // ones by BOTH registry id and transcriptId so a resumable session never double-lists.
  r.get('/api/sessions', (_req: express.Request, res: express.Response) => {
    const live = [...deps.sessions.values()].filter((s: any) => !s.reserved).map(deps.summarize);
    const liveIds = new Set(live.map((s: any) => s.id));
    const liveTranscripts = new Set(live.map((s: any) => s.transcriptId).filter(Boolean));
    // Drop a persisted row when it shares the SAME registry id as a live session (a live
    // session's meta.json is on disk; a no-transcript session can't be deduped by transcript),
    // OR when its transcript is already live under a different id (resume re-keys the id).
    const persisted = listPersisted().filter((p) =>
      !liveIds.has(p.id) && (!p.transcriptId || !liveTranscripts.has(p.transcriptId)));
    res.json([...live, ...persisted]);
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
    // Closing ARCHIVES (invariant 9: never hard-delete) so the session does not resurface as a
    // 'stopped'/resumable row — now or after a restart (rebuildManifest re-scans meta.json on boot).
    // A natural PTY exit, by contrast, leaves the session resumable (handled in registry onExit).
    try {
      const scope = scopeOfSession(session);
      writeMeta(scope, { ...session.meta, archived: true });
      reindexScope(scopePath(scope));
    } catch { /* best-effort archival */ }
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

  // Soft-archive a persisted (on-disk) session by id so it stops appearing in the tree
  // (invariant 9: never hard-delete). Best-effort. Used by resume (kill the cascade) + the
  // archive route. Scope resolved from the manifest, falling back to caller-provided hints.
  function archivePersisted(id: string, projectHint?: string, featureHint?: string): void {
    try {
      const rec = (getManifest() as any).sessions?.[id];
      const project = rec?.project ?? projectHint;
      const feature = rec?.feature ?? featureHint;
      if (!project || !feature) return;
      const scope = { project, feature, session: id };
      const meta = readMeta(scope);
      if (!meta || meta.archived) return;
      writeMeta(scope, { ...meta, archived: true });
      reindexScope(scopePath(scope));
    } catch { /* best-effort */ }
  }

  // POST /api/sessions/:id/resume
  r.post('/api/sessions/:id/resume', (req: express.Request, res: express.Response) => {
    const { transcriptId, path: cwd, project, feature } = (req.body || {}) as any;
    if (!transcriptId) return res.status(400).json({ error: 'transcriptId is required' });
    const liveId = deps.transcripts.get(transcriptId);
    if (liveId && deps.sessions.has(liveId)) {
      return res.json({ ...deps.summarize(deps.sessions.get(liveId)!), resumed: 'focus' });
    }
    const base = deps.sessions.get(req.params.id);
    const scope = base
      ? { path: base.cwd, project: base.project, feature: base.feature }
      : { path: cwd || process.cwd(), project, feature };
    // `claude --resume` expects the session UUID, but transcriptId is stored as an absolute
    // <uuid>.jsonl path. Pass the basename UUID so it actually resumes the conversation instead
    // of silently starting a fresh one.
    const resumeArg = (typeof transcriptId === 'string' && transcriptId.endsWith('.jsonl'))
      ? path.basename(transcriptId, '.jsonl')
      : transcriptId;
    try {
      const fresh = deps.spawnSession({ ...scope, cmd: `${RESUME_BASE} ${resumeArg}` });
      // Resuming a NOT-live (persisted) row: archive the source so the stopped row doesn't
      // linger and re-spawn on the next click (the cascade that made clicks pile up sessions).
      if (!base) archivePersisted(req.params.id, project, feature);
      deps.broadcastAll({ type: 'tree', sessionId: fresh.id });
      res.status(201).json({ ...deps.summarize(fresh), resumed: 'spawn' });
    } catch (e: any) {
      res.status(500).json({ error: `resume failed: ${e.message}` });
    }
  });

  // POST /api/sessions/:id/archive — soft-archive a persisted session (never deletes,
  // invariant 9): flag archived:true in meta, reindex, tell clients the tree changed.
  r.post('/api/sessions/:id/archive', (req: express.Request, res: express.Response) => {
    const id = req.params.id;
    const rec = (getManifest() as any).sessions?.[id];
    const project = rec?.project ?? (req.body || {}).project;
    const feature = rec?.feature ?? (req.body || {}).feature;
    if (!project || !feature) return res.status(404).json({ error: 'session not found on disk' });
    const scope = { project, feature, session: id };
    const meta = readMeta(scope);
    if (!meta) return res.status(404).json({ error: 'meta not found' });
    writeMeta(scope, { ...meta, archived: true }); // atomic temp+rename; never deletes (invariant 9)
    reindexScope(scopePath(scope));
    deps.broadcastAll({ type: 'tree', sessionId: id });
    res.json({ ok: true });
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
