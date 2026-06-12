import express from 'express';
import type { Deps } from '../types';

const { listFeatures } = require('../../lib/projects');
const { allocateFid, ensureFeature } = require('../../lib/vault/meta');
const { rebuildWebIndex } = require('../../lib/vault/webindex');

export function makeFeaturesRouter(_deps: Deps): express.Router {
  const r = express.Router();

  // GET /api/features?project=<path> — features touching that project (always incl. Unfiled).
  // Returns full Feature objects from web.json (id/name/slug/projects/sessionIds/status).
  r.get('/api/features', (req: express.Request, res: express.Response) => {
    res.json(listFeatures(req.query.project));
  });

  // POST /api/features { name } — allocate a stable fid + write feature meta.
  r.post('/api/features', (req: express.Request, res: express.Response) => {
    const { name } = req.body || {};
    if (!name || typeof name !== 'string') return res.status(400).json({ error: 'name is required' });
    const fid = allocateFid(name);
    let meta;
    try { meta = ensureFeature(name, fid); } catch (e) {
      return res.status(500).json({ error: `create feature failed: ${(e as any).message}` });
    }
    // register the new (session-less) feature in web.json so the rail lists it immediately.
    try { rebuildWebIndex(); } catch { /* derived — non-fatal */ }
    res.status(201).json({ ok: true, fid, name: meta.name, slug: meta.slug });
  });

  return r;
}
