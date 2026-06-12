// The local memory bus (127.0.0.1 only): POST /api/memory (capture), GET
// /api/memory/:scope (recall), and the preferences-proposal family. A factory so
// the server can inject the live { sessions, broadcast } registry without a cycle.
//
// Flat, scope-as-data (spec v4 §7): memory scopes are feature / project /
// preferences (NO session — C4). The server derives the scope KEY from the session
// (feature→fid, project→pseg); it never trusts a client-supplied path (invariant 5).
const express = require('express');
const fs = require('fs');
const path = require('path');
const { VAULT_ROOT } = require('./paths');
const { proposedDir, memoryDir } = require('./layout');
const { writeNote, frontmatterFromText, noteId, renderNote, readNote } = require('./notes');
const { atomicWrite } = require('./atomic');
const { reindexScope, getWebIndex } = require('./webindex');
const { rebuildScopeDigest } = require('./digest');
const { recall } = require('./recall');

const WRITE_SCOPES = new Set(['feature', 'project']);          // remember writes
const RECALL_SCOPES = new Set(['feature', 'project', 'preferences']);
const toRel = (abs) => path.relative(VAULT_ROOT, abs).split(path.sep).join('/');

// The scope KEY for a session: feature→fid, project→pseg, preferences→''.
function keyFor(session, scope) {
  if (scope === 'feature') return session.feature;
  if (scope === 'project') return session.project;
  return '';
}

function memoryRouter({ sessions, broadcast }) {
  const router = express.Router();

  // POST /api/memory — write a NEW atomic note, rebuild the scope digest, reindex.
  router.post('/api/memory', (req, res) => {
    const { sessionId, scope, text, title, tags, supersedes, createdBy } = req.body || {};
    const session = sessionId && sessions.get(sessionId);
    if (!session) return res.status(404).json({ error: 'no such session' });
    if (!WRITE_SCOPES.has(scope)) return res.status(400).json({ error: 'bad scope' });
    if (!text || typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({ error: 'text is required' });
    }
    const key = keyFor(session, scope);
    if (!key) return res.status(400).json({ error: `session has no ${scope}` });

    const scopeKey = { scope, key };
    const fm = frontmatterFromText(text, { title, tags, supersedes, createdBy, session: session.id, scopeKey });
    let notePath;
    try {
      const r = writeNote(scopeKey, fm, text);
      notePath = toRel(r.notePath);
    } catch (e) {
      return res.status(500).json({ error: `note write failed: ${e.message}` });
    }

    // Re-derive the index slice for this scope + rebuild its digest (mechanical, free).
    try { reindexScope(scopeKey); } catch { /* derived/rebuildable — non-fatal */ }
    try { rebuildScopeDigest(scope, key); } catch { /* ignore */ }

    broadcast(session, { type: 'memory', sessionId: session.id, scope, notePath });
    res.json({ ok: true, notePath, scope, key, digestRebuilt: true });
  });

  // GET /api/memory/:scope?sessionId=&query=&depth=&limit= — recall (scored, bounded).
  router.get('/api/memory/:scope', (req, res) => {
    const scope = req.params.scope;
    if (!RECALL_SCOPES.has(scope)) return res.status(400).json({ error: 'bad scope' });
    const session = req.query.sessionId && sessions.get(req.query.sessionId);
    if (!session) return res.status(404).json({ error: 'no such session' });
    const key = keyFor(session, scope);
    const query = req.query.query || '';
    const depth = req.query.depth != null ? Number(req.query.depth) : 1;
    const limit = req.query.limit != null ? Number(req.query.limit) : 20;
    const out = recall(scope, key, query, { depth, limit });
    res.json({ scope, key, notes: out.notes, truncated: out.truncated });
  });

  // --- Preferences proposals -------------------------------------------------

  router.post('/api/preferences/proposed', (req, res) => {
    const { sessionId, text } = req.body || {};
    const session = sessionId && sessions.get(sessionId);
    if (!session) return res.status(404).json({ error: 'no such session' });
    if (!text || typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({ error: 'text is required' });
    }
    const id = noteId();
    const filePath = path.join(proposedDir(), `${id}.md`);
    const fm = frontmatterFromText(text, { createdBy: 'agent', session: session.id, scopeKey: { scope: 'preferences', key: '' } });
    try { atomicWrite(filePath, renderNote(fm, text, id)); }
    catch (e) { return res.status(500).json({ error: `propose failed: ${e.message}` }); }
    res.json({ ok: true, id, path: toRel(filePath) });
  });

  router.get('/api/preferences/proposed', (_req, res) => {
    let entries = [];
    try {
      entries = fs.readdirSync(proposedDir(), { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.md'))
        .map((e) => {
          const abs = path.join(proposedDir(), e.name);
          const parsed = readNote(abs) || { fm: {}, body: '' };
          return { id: path.basename(e.name, '.md'), path: toRel(abs), text: (parsed.body || '').trim(), created: parsed.fm.created || null };
        });
    } catch { /* no proposed dir yet */ }
    res.json({ proposed: entries });
  });

  router.post('/api/preferences/proposed/:id/approve', (req, res) => {
    const id = req.params.id;
    const src = path.join(proposedDir(), `${id}.md`);
    if (!fs.existsSync(src)) return res.status(404).json({ error: 'no such proposal' });
    const dest = path.join(VAULT_ROOT, 'preferences', `${id}.md`);
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.renameSync(src, dest);
    } catch (e) { return res.status(500).json({ error: `approve failed: ${e.message}` }); }
    try { reindexScope({ scope: 'preferences', key: '' }); } catch { /* derived — non-fatal */ }
    res.json({ ok: true, id, path: toRel(dest) });
  });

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

module.exports = { memoryRouter, keyFor };
