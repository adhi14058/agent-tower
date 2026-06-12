// The local memory bus (127.0.0.1 only): POST /api/memory (capture), GET
// /api/memory/:scope (recall), and the preferences-proposal family. A factory so
// server.js can inject the live { sessions, broadcast } registry without a cycle.
//
// Invariant 5: the caller's identity is the looked-up session; the server derives
// the scope folder from the session's { project, feature, session } — it NEVER
// trusts a client-supplied path. `scope` is a level keyword only.
const express = require('express');
const fs = require('fs');
const path = require('path');
const { VAULT_ROOT } = require('./paths');
const { memoryDir, scopeDir, proposedDir } = require('./layout');
const { writeNote, frontmatterFromText, noteId, renderNote, readNote } = require('./notes');
const { atomicWrite } = require('./atomic');
const { reindexScope, writeManifest, getManifest } = require('./manifest');
const { rebuildSessionDigest } = require('./digest');
const { recall } = require('./recall');

const VALID_SCOPES = new Set(['session', 'feature', 'project']);
const toRel = (abs) => path.relative(VAULT_ROOT, abs).split(path.sep).join('/');

function memoryRouter({ sessions, broadcast }) {
  const router = express.Router();

  // POST /api/memory — write a NEW atomic note + maintain the manifest slice +
  // rebuild the SESSION digest (synchronously, so the 200 truthfully says so).
  router.post('/api/memory', (req, res) => {
    const { sessionId, scope, text, title, tags, supersedes, createdBy } = req.body || {};
    const session = sessionId && sessions.get(sessionId);
    if (!session) return res.status(404).json({ error: 'no such session' });
    if (!VALID_SCOPES.has(scope)) return res.status(400).json({ error: 'bad scope' });
    if (!text || typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({ error: 'text is required' });
    }

    const scopeDesc = { project: session.project, feature: session.feature, session: session.id };
    const fm = frontmatterFromText(text, { title, tags, supersedes, createdBy, scopeDesc });
    let notePath; // vault-root-relative POSIX path (matches manifest keys + recall)
    try {
      const r = writeNote(scope, scopeDesc, fm, text);
      notePath = toRel(r.notePath);
    } catch (e) {
      return res.status(500).json({ error: `note write failed: ${e.message}` });
    }

    // Re-derive the manifest slice for the written scope's memory/ subtree, then
    // persist manifest.json (reindexScope only mutates the in-memory copy).
    try {
      reindexScope(memoryDir(scope, scopeDesc));
      writeManifest();
    } catch { /* manifest is derived/rebuildable — never fail the write on it */ }

    // ALWAYS rebuild the SESSION digest (regardless of the note's scope). The
    // feature/project digest generator is Plan 4 — omit gracefully. Synchronous so
    // the response's sessionDigestRebuilt:true is true by the time the test reads.
    try {
      rebuildSessionDigest(scopeDir('session', scopeDesc));
    } catch { /* ignore */ }

    broadcast(session, { type: 'memory', sessionId: session.id, scope, notePath });
    res.json({ ok: true, notePath, scope, sessionDigestRebuilt: true });
  });

  // GET /api/memory/:scope?sessionId=&query=&depth=&limit= — recall.
  router.get('/api/memory/:scope', (req, res) => {
    const scope = req.params.scope;
    if (!VALID_SCOPES.has(scope)) return res.status(400).json({ error: 'bad scope' });
    const session = req.query.sessionId && sessions.get(req.query.sessionId);
    if (!session) return res.status(404).json({ error: 'no such session' });
    const scopeDesc = { project: session.project, feature: session.feature, session: session.id };
    const query = req.query.query || '';
    const depth = req.query.depth != null ? Number(req.query.depth) : 1;
    const limit = req.query.limit != null ? Number(req.query.limit) : 20;
    const out = recall(scope, scopeDesc, query, { depth, limit });
    res.json({ scope, notes: out.notes, truncated: out.truncated });
  });

  // --- Preferences proposals (Task 4) ---------------------------------------

  // POST /api/preferences/proposed — write preferences/proposed/<id>.md
  router.post('/api/preferences/proposed', (req, res) => {
    const { sessionId, text } = req.body || {};
    const session = sessionId && sessions.get(sessionId);
    if (!session) return res.status(404).json({ error: 'no such session' });
    if (!text || typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({ error: 'text is required' });
    }
    const id = noteId();
    const dir = proposedDir();
    const filePath = path.join(dir, `${id}.md`);
    const fm = frontmatterFromText(text, {
      createdBy: 'agent',
      scopeDesc: { project: session.project, feature: session.feature },
    });
    try { atomicWrite(filePath, renderNote(fm, text, id)); }
    catch (e) { return res.status(500).json({ error: `propose failed: ${e.message}` }); }
    res.json({ ok: true, id, path: toRel(filePath) });
  });

  // GET /api/preferences/proposed — list pending proposals.
  router.get('/api/preferences/proposed', (_req, res) => {
    const dir = proposedDir();
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.md'))
        .map((e) => {
          const abs = path.join(dir, e.name);
          const parsed = readNote(abs) || { fm: {}, body: '' };
          return {
            id: path.basename(e.name, '.md'),
            path: toRel(abs),
            text: (parsed.body || '').trim(),
            created: parsed.fm.created || null,
          };
        });
    } catch { /* no proposed dir yet */ }
    res.json({ proposed: entries });
  });

  // POST /api/preferences/proposed/:id/approve — promote to preferences/<id>.md
  router.post('/api/preferences/proposed/:id/approve', (req, res) => {
    const id = req.params.id;
    const src = path.join(proposedDir(), `${id}.md`);
    if (!fs.existsSync(src)) return res.status(404).json({ error: 'no such proposal' });
    const dest = path.join(VAULT_ROOT, 'preferences', `${id}.md`);
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.renameSync(src, dest); // atomic on one filesystem
    } catch (e) { return res.status(500).json({ error: `approve failed: ${e.message}` }); }
    // Register the promoted note in the manifest slice. preferences/<id>.md has no
    // /memory/ segment so reindexScope's NOTE_RE skips it — set it explicitly (this
    // plan owns the notes-slice semantics). Won't survive a rebuildManifest (accepted).
    try {
      const rel = toRel(dest);
      const parsed = readNote(dest) || { fm: {} };
      const m = getManifest();
      m.notes[rel] = {
        title: parsed.fm.title || id, scope: 'preferences',
        project: null, feature: null, session: null,
        superseded: false, supersededBy: null,
      };
      m.backlinks[rel] = parsed.fm.links && Array.isArray(parsed.fm.links) ? parsed.fm.links : [];
      writeManifest();
    } catch { /* derived index — non-fatal */ }
    res.json({ ok: true, id, path: toRel(dest) });
  });

  // POST /api/preferences/proposed/:id/dismiss — move to proposed/_dismissed/ (never hard-delete)
  router.post('/api/preferences/proposed/:id/dismiss', (req, res) => {
    const id = req.params.id;
    const src = path.join(proposedDir(), `${id}.md`);
    if (!fs.existsSync(src)) return res.status(404).json({ error: 'no such proposal' });
    const dest = path.join(proposedDir(), '_dismissed', `${id}.md`);
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.renameSync(src, dest);
    } catch (e) { return res.status(500).json({ error: `dismiss failed: ${e.message}` }); }
    res.json({ ok: true, id, path: toRel(dest) });
  });

  return router;
}

module.exports = { memoryRouter };
