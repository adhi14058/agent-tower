// v6 §5d — GET /api/search?q= → the fuzzy index (lib/search.js). Ranked, type-tagged
// results across features · sessions · projects · artifacts · note bodies. The ⌘K palette
// and the top-bar search pill both query this one endpoint. 127.0.0.1-only like the rest of
// the bus; results carry only vault-derived titles/snippets (no secrets).
import express from 'express';
import type { Deps } from '../types';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { search } = require('../../lib/search');

export function makeSearchRouter(_deps: Deps): express.Router {
  const r = express.Router();

  r.get('/api/search', (req: express.Request, res: express.Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const limit = Math.min(Number(req.query.limit) || 30, 100);
    let results: unknown[] = [];
    try { results = search(q, { limit }); } catch { results = []; }
    res.json({ q, results });
  });

  return r;
}
