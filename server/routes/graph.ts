import express from 'express';
import type { Deps } from '../types';

const { getManifest } = require('../../lib/vault/manifest');
const graph = require('../../lib/graph');
const { VAULT_ROOT } = require('../../lib/vault/paths');

export function makeGraphRouter(_deps: Deps): express.Router {
  const r = express.Router();

  r.get('/api/graph', (_req: express.Request, res: express.Response) => {
    try {
      const m = getManifest();
      const g = graph.readGraphJson(VAULT_ROOT);
      if (g && !graph.isStale(g._mtimeMs, m)) {
        return res.json({
          source: 'graphify',
          ...graph.normalize(g),
          cost: g._cost || null,
          asOf: g._mtimeMs || null,
          stale: false,
        });
      }
      const hasNotes = m && m.notes && Object.keys(m.notes).length > 0;
      if (hasNotes) {
        return res.json({
          source: 'live',
          ...graph.liveFallbackGraph(m),
          cost: null,
          asOf: null,
          stale: true,
        });
      }
      return res.json({ source: 'empty', nodes: [], edges: [], cost: null, asOf: null, stale: true });
    } catch {
      return res.json({ source: 'empty', nodes: [], edges: [], cost: null, asOf: null, stale: true });
    }
  });

  return r;
}
