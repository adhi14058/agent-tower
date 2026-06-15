import express from 'express';
import fs from 'fs';
import path from 'path';
import type { Deps } from '../types';
import { psegForPath } from '../registry';

const { listProjects, trackProject } = require('../../lib/projects');
const { isInternalPath } = require('../../lib/ops/internalProject');
const { ensureProjectTrusted } = require('../../lib/claudeTrust');

export function makeProjectsRouter(_deps: Deps): express.Router {
  const r = express.Router();

  r.get('/api/projects', (_req: express.Request, res: express.Response) => {
    // Hide the `internal` reserved project from the normal picker (ops surface only). Resolve
    // each project's PSEG server-side (honors collision suffixing) so the projects modal can
    // match a project against a feature's active set without re-deriving psegs client-side.
    res.json(listProjects()
      .filter((p: any) => !isInternalPath(p.path))
      .map((p: any) => ({ ...p, pseg: psegForPath(p.path) })));
  });

  // POST /api/projects { path } — register an existing LOCAL repo path as a first-class,
  // reusable Project (spec §9a). Local-path registration ONLY: no git clone / remote / creds.
  // Validate the path is an existing directory, trackProject() it into projects.json, and
  // return the new ProjectSummary so the Projects page can show + attach it immediately.
  r.post('/api/projects', (req: express.Request, res: express.Response) => {
    const raw = (req.body || {}).path;
    if (!raw || typeof raw !== 'string' || !raw.trim()) {
      return res.status(400).json({ error: 'path is required' });
    }
    // Resolve to an absolute, normalized path (path-keyed in projects.json must be stable).
    const abs = path.resolve(raw.trim());
    let stat;
    try { stat = fs.statSync(abs); } catch {
      return res.status(400).json({ error: `path does not exist: ${abs}` });
    }
    if (!stat.isDirectory()) {
      return res.status(400).json({ error: `not a directory: ${abs}` });
    }
    // Best-effort git check — informational only; a non-git directory is still registerable
    // (the user may point at any local folder). We surface `isGit` so the UI can hint, but we
    // never reject on it.
    const isGit = fs.existsSync(path.join(abs, '.git'));
    try { trackProject(abs); } catch (e) {
      return res.status(500).json({ error: `register failed: ${(e as any).message}` });
    }
    // Pre-accept Claude's folder-trust dialog now, so the first session spawned here opens clean
    // (no "Do you trust the files in this folder?" prompt blocking the headless PTY).
    ensureProjectTrusted(abs);
    const name = path.basename(abs) || abs;
    return res.status(201).json({ name, path: abs, isGit, pseg: psegForPath(abs) });
  });

  return r;
}
