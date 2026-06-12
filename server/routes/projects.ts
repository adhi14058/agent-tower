import express from 'express';
import type { Deps } from '../types';

const { listProjects } = require('../../lib/projects');
const { isInternalPath } = require('../../lib/ops/internalProject');

export function makeProjectsRouter(_deps: Deps): express.Router {
  const r = express.Router();

  r.get('/api/projects', (_req: express.Request, res: express.Response) => {
    // Hide the `internal` reserved project from the normal picker (ops surface only).
    res.json(listProjects().filter((p: any) => !isInternalPath(p.path)));
  });

  return r;
}
