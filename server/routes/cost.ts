import express from 'express';
import type { Deps } from '../types';

const { costForSession } = require('../../lib/cost');

export function makeCostRouter(deps: Deps): express.Router {
  const r = express.Router();

  // GET /api/sessions/:id/cost -> { available, model?, usage?, costUsd? } | { available:false, reason }.
  r.get('/api/sessions/:id/cost', async (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'no such session' });
    try {
      res.json(await costForSession(session));
    } catch (e) {
      res.json({ available: false, reason: `cost failed: ${(e as any).message}` });
    }
  });

  return r;
}
