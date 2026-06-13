import express from 'express';
import type { Deps } from '../types';

const sessionFiles = require('../../lib/sessionFiles');
const { memoryRouter } = require('../../lib/vault/memory-router');
const { sessionBusRouter } = require('../../lib/vault/session-bus-router');
const { filesRouter } = require('../../lib/vault/files-router');

export function makeFilesRouter(deps: Deps): express.Router {
  const r = express.Router();

  r.get('/api/sessions/:id/files', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    const entries = sessionFiles.listDir(session.cwd, (req.query.path as string) || '');
    if (entries == null) return res.status(400).json({ error: 'bad path' });
    res.json({ path: (req.query.path as string) || '', entries });
  });

  r.get('/api/sessions/:id/file', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    if (!req.query.path) return res.status(400).json({ error: 'path required' });
    const out = sessionFiles.readFileSafe(session.cwd, req.query.path as string);
    if (out == null) return res.status(400).json({ error: 'bad path' });
    res.json({ path: req.query.path as string, ...out });
  });

  r.use(memoryRouter({ sessions: deps.sessions, broadcast: deps.broadcast, orchestrator: deps.orchestrator }));
  r.use(sessionBusRouter({ sessions: deps.sessions }));
  r.use(filesRouter());

  return r;
}
