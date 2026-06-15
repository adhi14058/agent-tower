import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Deps } from '../types';

// Server-side directory browser for the "Link a project" folder chooser (spec §6). The server
// is the only thing that can see the machine's filesystem (the browser can't hand it a real
// path), so it lists folders here. Security posture is unchanged: the server is bound to
// 127.0.0.1, and this endpoint returns directory NAMES only — never file contents.
export function makeFsRouter(_deps: Deps): express.Router {
  const r = express.Router();

  // GET /api/fs/list?path=<abs|~>&hidden=0|1 → the immediate sub-DIRECTORIES of `path`:
  //   { path, parent, home, entries: [{ name, path, isGit }] }
  // Defaults to the home dir; expands a leading `~`. `hidden=1` includes dotfolders.
  r.get('/api/fs/list', (req: express.Request, res: express.Response) => {
    const home = os.homedir();
    const raw = typeof req.query.path === 'string' && req.query.path.trim() ? req.query.path.trim() : home;
    const showHidden = req.query.hidden === '1' || req.query.hidden === 'true';
    const expanded = raw === '~' ? home : raw.startsWith('~/') ? path.join(home, raw.slice(2)) : raw;
    const dir = path.resolve(expanded);

    let stat;
    try { stat = fs.statSync(dir); } catch { return res.status(400).json({ error: `path not found: ${dir}` }); }
    if (!stat.isDirectory()) return res.status(400).json({ error: `not a directory: ${dir}` });

    let dirents: fs.Dirent[];
    try { dirents = fs.readdirSync(dir, { withFileTypes: true }); }
    catch (e: any) { return res.status(400).json({ error: `cannot read directory: ${e.message}` }); }

    const entries = dirents
      .filter((d) => showHidden || !d.name.startsWith('.'))
      .map((d) => {
        const full = path.join(dir, d.name);
        // Follow symlinks-to-dirs; skip anything that isn't (or that we can't stat).
        let isDir = d.isDirectory();
        if (d.isSymbolicLink()) { try { isDir = fs.statSync(full).isDirectory(); } catch { isDir = false; } }
        if (!isDir) return null;
        let isGit = false;
        try { isGit = fs.existsSync(path.join(full, '.git')); } catch { /* ignore */ }
        return { name: d.name, path: full, isGit };
      })
      .filter(Boolean)
      .sort((a, b) => (a as any).name.localeCompare((b as any).name));

    const parent = path.dirname(dir);
    res.json({ path: dir, parent: parent === dir ? null : parent, home, entries });
  });

  return r;
}
