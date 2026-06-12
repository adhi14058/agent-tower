import express from 'express';
import type { Deps } from '../types';

const diffLib = require('../../lib/diff');

function sessionCwd(session: any) { return (session && (session.cwd || session.projectPath)) || null; }

export function makeDiffRouter(deps: Deps): express.Router {
  const r = express.Router();

  // GET /api/sessions/:id/diff -> { isRepo, branch, files, staged, unstaged } | { isRepo:false }.
  r.get('/api/sessions/:id/diff', async (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    try {
      res.json(await diffLib.diffSnapshot(sessionCwd(session)));
    } catch (e) {
      res.status(500).json({ error: `diff failed: ${(e as any).message}` });
    }
  });

  // POST /api/sessions/:id/stage { path?|paths?, unstage? } -> stage/unstage path(s).
  r.post('/api/sessions/:id/stage', async (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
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
  r.post('/api/sessions/:id/unstage', async (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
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
  r.post('/api/sessions/:id/commit', async (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    const { message } = req.body || {};
    const cwd = sessionCwd(session);
    if (!(await diffLib.isRepo(cwd))) return res.status(400).json({ error: 'not a git repo' });
    const result = await diffLib.commit(cwd, message);
    if (!result.ok) return res.status(result.code || 400).json(result);
    res.json(result);
  });

  return r;
}
