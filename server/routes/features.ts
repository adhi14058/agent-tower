import express from 'express';
import type { Deps } from '../types';
// psegForPath wraps lib/vault/paths#psegFor with the web-index taken-map (registry is in lane;
// no cycle — registry imports neither routes nor index).
import { psegForPath } from '../registry';

const { listFeatures, trackProject } = require('../../lib/projects');
const {
  allocateFid, ensureFeature,
  readFeatureMeta, writeFeatureMeta, readSessionMeta, writeSessionMeta,
} = require('../../lib/vault/meta');
const { rebuildWebIndex, getWebIndex } = require('../../lib/vault/webindex');
const { archiveFeature, unarchiveFeature } = require('../../lib/vault/archive');

export function makeFeaturesRouter(deps: Deps): express.Router {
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

  // POST /api/features/:fid/repos { path | pseg } — pin a repo to a feature (#9/#10).
  // Writes feature.pinnedProjects (web.json derives feature.projects), AND appends the abs
  // path to every member session's meta.added_dirs (dormant/new pick it up at next spawn),
  // AND live-injects `/add-dir` into running idle member PTYs (skip mid-turn 'working').
  r.post('/api/features/:fid/repos', (req: express.Request, res: express.Response) => {
    const { fid } = req.params;
    const { path: repoPath, pseg: psegIn } = (req.body || {}) as any;
    const fmeta = readFeatureMeta(fid);
    if (!fmeta) return res.status(404).json({ error: 'no such feature' });
    // Resolve an absolute repo path + its pseg.
    let abs: string | null = repoPath || null;
    if (!abs && psegIn) { const p = getWebIndex().projects[psegIn]; abs = (p && p.path) || null; }
    if (!abs) return res.status(400).json({ error: 'path or a known pseg is required' });
    const pseg = psegForPath(abs);
    fmeta.pinnedProjects = Array.isArray(fmeta.pinnedProjects) ? fmeta.pinnedProjects : [];
    if (!fmeta.pinnedProjects.includes(pseg)) fmeta.pinnedProjects.push(pseg);
    writeFeatureMeta(fid, fmeta);
    try { trackProject(abs); } catch { /* projects.json best-effort */ }
    rebuildWebIndex();
    // Propagate to member sessions: meta.added_dirs (+ live /add-dir for running idle PTYs).
    for (const sess of Object.values(getWebIndex().sessions) as any[]) {
      if (!sess || sess.feature !== fid) continue;
      const sm = readSessionMeta(sess.id) || {};
      sm.added_dirs = Array.isArray(sm.added_dirs) ? sm.added_dirs : [];
      if (!sm.added_dirs.includes(abs)) { sm.added_dirs.push(abs); writeSessionMeta(sess.id, sm); }
      const live = deps.sessions.get(sess.id);
      if (live) {
        live.meta.added_dirs = sm.added_dirs; // keep in-memory meta in sync (survives restart)
        if (live.status !== 'working') { try { live.pty.write(`/add-dir ${abs}\r`); } catch { /* ignore */ } }
      }
    }
    deps.broadcastAll({ type: 'tree', sessionId: fid } as any);
    res.json({ ok: true, pseg });
  });

  // DELETE /api/features/:fid/repos/:pseg — un-pin a repo AND propagate the removal to
  // member sessions' meta.added_dirs (§2d). pinnedProjects stores PSEGS; added_dirs stores
  // the ABSOLUTE path, so resolve the pseg → abs (via web.json) before stripping it. A live
  // PTY keeps the dir until its next spawn (claude has no /remove-dir — accepted asymmetry);
  // a dormant session re-derives the current set from the feature on next open.
  r.delete('/api/features/:fid/repos/:pseg', (req: express.Request, res: express.Response) => {
    const { fid, pseg } = req.params;
    const fmeta = readFeatureMeta(fid);
    if (!fmeta) return res.status(404).json({ error: 'no such feature' });
    fmeta.pinnedProjects = (fmeta.pinnedProjects || []).filter((p: string) => p !== pseg);
    writeFeatureMeta(fid, fmeta);
    rebuildWebIndex();
    // Strip the abs path from each member session's added_dirs (idempotent).
    const proj = getWebIndex().projects[pseg];
    const abs: string | null = (proj && proj.path) || null;
    if (abs) {
      for (const sess of Object.values(getWebIndex().sessions) as any[]) {
        if (!sess || sess.feature !== fid) continue;
        const sm = readSessionMeta(sess.id);
        if (!sm || !Array.isArray(sm.added_dirs) || !sm.added_dirs.includes(abs)) continue;
        sm.added_dirs = sm.added_dirs.filter((d: string) => d !== abs);
        writeSessionMeta(sess.id, sm);
        const live = deps.sessions.get(sess.id);
        if (live) live.meta.added_dirs = sm.added_dirs;
      }
    }
    deps.broadcastAll({ type: 'tree', sessionId: fid } as any);
    res.json({ ok: true });
  });

  // POST /api/features/:fid/rename { name } — rename a feature (#8). The slug is left
  // untouched so existing links survive (web.json derives display name from meta.name).
  r.post('/api/features/:fid/rename', (req: express.Request, res: express.Response) => {
    const { fid } = req.params;
    const name = String((req.body || {}).name || '').trim();
    if (!name) return res.status(400).json({ error: 'name is required' });
    const fmeta = readFeatureMeta(fid);
    if (!fmeta) return res.status(404).json({ error: 'no such feature' });
    fmeta.name = name;
    writeFeatureMeta(fid, fmeta);
    rebuildWebIndex();
    deps.broadcastAll({ type: 'tree', sessionId: fid } as any);
    res.json({ ok: true, name });
  });

  // POST /api/features/:fid/archive — archive a feature non-destructively (§9b). Moves the
  // feature dir (meta.json + digest.md) + its memory notes into the flat `archived/<fid>/`
  // bundle, stamps `archived:true` + `archivedAt`, and re-derives web.json (so active views
  // filter it out and the Archived view lists it). Sessions' `feature` field is UNTOUCHED —
  // they stay attached; artifacts are NOT moved (first-class, id-keyed, possibly shared).
  r.post('/api/features/:fid/archive', (req: express.Request, res: express.Response) => {
    const { fid } = req.params;
    if (!readFeatureMeta(fid)) return res.status(404).json({ error: 'no such feature' });
    try { archiveFeature(fid); } catch (e) {
      return res.status(500).json({ error: `archive failed: ${(e as any).message}` });
    }
    try { rebuildWebIndex(); } catch { /* derived — non-fatal */ }
    deps.broadcastAll({ type: 'tree', sessionId: fid } as any);
    res.json({ ok: true, archived: true });
  });

  // POST /api/features/:fid/unarchive — reverse the archive: move the `archived/<fid>/`
  // bundle back to features/<fid>/ + memory/feature/<fid>/, clear the flags, re-derive. The
  // feature returns to the active rail. (readFeatureMeta would 404 here since the live dir is
  // gone, so we DON'T pre-check it — unarchiveFeature validates the bundle exists itself.)
  r.post('/api/features/:fid/unarchive', (req: express.Request, res: express.Response) => {
    const { fid } = req.params;
    try { unarchiveFeature(fid); } catch (e) {
      // 409 when the fid is already taken by an active feature (don't clobber); else 404.
      const status = (e as any)?.conflict ? 409 : 404;
      return res.status(status).json({ error: `unarchive failed: ${(e as any).message}` });
    }
    try { rebuildWebIndex(); } catch { /* derived — non-fatal */ }
    deps.broadcastAll({ type: 'tree', sessionId: fid } as any);
    res.json({ ok: true, archived: false });
  });

  return r;
}
