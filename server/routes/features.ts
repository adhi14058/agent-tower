import express from 'express';
import fs from 'fs';
import type { Deps } from '../types';

const { listFeatures } = require('../../lib/projects');
const { scopePath, sanitizeSeg, projectSegment } = require('../../lib/vault/paths');
const { reindexScope } = require('../../lib/vault/manifest');

export function makeFeaturesRouter(_deps: Deps): express.Router {
  const r = express.Router();

  r.get('/api/features', (req: express.Request, res: express.Response) => {
    res.json(listFeatures(req.query.project));
  });

  r.post('/api/features', (req: express.Request, res: express.Response) => {
    const { project, name } = req.body || {};
    if (!project || !name) return res.status(400).json({ error: 'project and name are required' });
    const seg = projectSegment(project);
    const dir = scopePath({ project: seg, feature: sanitizeSeg(name) });
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {
      return res.status(500).json({ error: `create feature failed: ${(e as any).message}` });
    }
    reindexScope(scopePath({ project: seg }));
    res.status(201).json({ ok: true, project: seg, feature: sanitizeSeg(name), features: listFeatures(project) });
  });

  return r;
}
