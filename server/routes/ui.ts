import express from 'express';
import type { Deps } from '../types';

const KINDS = new Set(['artifact', 'gallery', 'vault']);

export function makeUiRouter(deps: Deps): express.Router {
  const r = express.Router();
  r.post('/api/ui/open-picker', (req, res) => {
    const { sessionId, kind } = req.body || {};
    if (!KINDS.has(kind)) return res.status(400).json({ error: 'unknown picker kind' });
    deps.broadcastAll({ type: 'open_picker', kind, sessionId: sessionId || null } as any);
    res.json({ ok: true });
  });
  return r;
}
