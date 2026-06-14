import express from 'express';
import type { Deps } from '../types';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { getAllSettings, patchSettings } = require('../../lib/vault/settings');

// GET/PATCH /api/settings — the persisted-over-env settings store (Theme 4a, #13).
// GET returns the merged view (defaults ⊕ vault/settings.json); PATCH writes the
// partial atomically and returns the new merged view. Deps is unused today but kept
// for signature parity with the other routers (and future consumer wiring).
export function makeSettingsRouter(_deps: Deps): express.Router {
  const r = express.Router();
  r.get('/api/settings', (_req, res) => res.json(getAllSettings()));
  r.patch('/api/settings', (req, res) => {
    if (!req.body || typeof req.body !== 'object') return res.status(400).json({ error: 'object body required' });
    res.json(patchSettings(req.body));
  });
  return r;
}
