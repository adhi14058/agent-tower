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
const { VAULT_ROOT, projectSegment } = require('./paths');
const { proposedDir, memoryDir, archiveDir } = require('./layout');
const { writeNote, frontmatterFromText, noteId, renderNote, readNote } = require('./notes');
const { atomicWrite } = require('./atomic');
const { reindexScope, getWebIndex } = require('./webindex');
const { rebuildScopeDigest, liveNoteFiles } = require('./digest');
const { recall } = require('./recall');
const { appendDelta, advanceCursor, cursorFor, scopeKeyStr } = require('./pending');
const { CONSOLIDATE_THRESHOLD_N, ARCHIVE_DIRNAME } = require('./policy');
// §5d — keep the fuzzy search index's note slice current after a note write. Best-effort,
// one-line: a refresh failure never affects the note write (the index is derived).
const { refresh: refreshSearch } = require('../search');

const WRITE_SCOPES = new Set(['feature', 'project']);          // remember writes
const RECALL_SCOPES = new Set(['feature', 'project', 'preferences']);
const toRel = (abs) => path.relative(VAULT_ROOT, abs).split(path.sep).join('/');

// The scope KEY for a session: feature→fid, project→pseg, preferences→''.
function keyFor(session, scope) {
  if (scope === 'feature') return session.feature;
  if (scope === 'project') return session.project;
  return '';
}

// Running, non-reserved sessions whose memory scope matches {scope,key}, excluding the
// writer (spec §7 + §1.1): feature peers; project peers; added_dirs+shareMemory peers.
function eligiblePeers(sessions, { scope, key }, writerId) {
  const out = [];
  for (const s of sessions.values()) {
    if (s.id === writerId || s.reserved) continue;
    if (s.status === 'stopped' || s.status === 'exited') continue;
    let ok = false;
    if (scope === 'feature') ok = s.feature === key;
    else if (scope === 'project') {
      ok = s.project === key
        || (s.meta && s.meta.shareMemory === true && Array.isArray(s.meta.added_dirs)
            && s.meta.added_dirs.some((d) => projectSegment(d) === key));
    }
    if (ok) out.push(s);
  }
  return out;
}

// True iff a consolidate op for {scope,key} is already queued/running (avoid piling up).
function consolidatePending(orchestrator, scope, key) {
  if (!orchestrator || typeof orchestrator.list !== 'function') return false;
  const { running = [], queue = [] } = orchestrator.list() || {};
  return [...running, ...queue].some((op) => op.name === 'consolidate'
    && op.args && op.args.scope === scope && op.args.key === key);
}

function memoryRouter({ sessions, broadcast, orchestrator }) {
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
    // A RESERVED ops session (e.g. tower-consolidate) writes a merged note into the op's
    // TARGET scope, so it may pass an explicit `key`. The server still owns the resolution
    // (memoryDir sanitizes the segment) — inv 5 holds (no client-supplied path). A normal
    // session derives its key from its own scope.
    const key = (session.reserved && req.body.key) ? String(req.body.key) : keyFor(session, scope);
    if (!key) return res.status(400).json({ error: `session has no ${scope}` });

    const scopeKey = { scope, key };
    const fm = frontmatterFromText(text, { title, tags, supersedes, createdBy, session: session.id, scopeKey });
    let notePath; let writtenId;
    try {
      const r = writeNote(scopeKey, fm, text);
      notePath = toRel(r.notePath);
      writtenId = r.id;
    } catch (e) {
      return res.status(500).json({ error: `note write failed: ${e.message}` });
    }

    // Re-derive the index slice for this scope + rebuild its digest (mechanical, free).
    try { reindexScope(scopeKey); } catch { /* derived/rebuildable — non-fatal */ }
    try { rebuildScopeDigest(scope, key); } catch { /* ignore */ }
    // §5d — refresh the search index's note slice (post-reindex so web.json.notes is current).
    try { refreshSearch('note'); } catch { /* derived — non-fatal */ }

    // Enqueue a delta to every OTHER running peer in this scope (skip the writer).
    // memCursor makes this idempotent against a double-POST/replay (spec §1.1).
    const sk = scopeKeyStr(scopeKey);
    const block = `- **[${scope} memory · ${key}]** ${fm.title} — ${fm.summary}   <!-- noteId:${writtenId} -->`;
    let delivered = 0;
    for (const peer of eligiblePeers(sessions, scopeKey, session.id)) {
      if (writtenId <= cursorFor(peer.meta, sk)) continue; // already enqueued
      try {
        appendDelta(peer.id, block);
        peer.meta.memCursor = peer.meta.memCursor || {};
        peer.meta.memCursor[sk] = writtenId;   // keep in-memory cursor consistent this run
        advanceCursor(peer.id, sk, writtenId); // persist
        broadcast(peer, { type: 'memory', sessionId: peer.id, scope, pending: true });
        delivered++;
      } catch { /* a peer's pending write failing must not fail the note */ }
    }

    // Retention: enqueue tower-consolidate when the live note set exceeds N (spec §7).
    try {
      const live = liveNoteFiles(memoryDir(scope, key)).filter((abs) => {
        const p = readNote(abs); return !(p && p.fm && p.fm['superseded-by']);
      }).length;
      if (live > CONSOLIDATE_THRESHOLD_N && orchestrator && !consolidatePending(orchestrator, scope, key)) {
        orchestrator.enqueue({
          name: 'consolidate',
          scope: `consolidate:${scope}:${key}`, // string lock scope — same scope serializes
          args: { scope, key, notesDir: memoryDir(scope, key), archiveDir: archiveDir(scope, key) },
          triggeredBy: 'system:retention',
        });
      }
    } catch { /* non-fatal */ }

    broadcast(session, { type: 'memory', sessionId: session.id, scope, notePath });
    res.json({ ok: true, notePath, scope, key, digestRebuilt: true, deltasDelivered: delivered });
  });

  // GET /api/memory/:scope/log?key=<fid|pseg> — chronological running-log feed
  // (newest-first, no sessionId, no scoring — distinct from recall). Spec §4/Plan-2 §4.
  router.get('/api/memory/:scope/log', (req, res) => {
    const scope = req.params.scope;
    if (scope !== 'feature' && scope !== 'project' && scope !== 'preferences') {
      return res.status(400).json({ error: 'bad scope' });
    }
    const key = scope === 'preferences' ? '' : (req.query.key || '');
    const dir = memoryDir(scope, key);
    const notes = liveNoteFiles(dir).map((abs) => {
      const p = readNote(abs) || { fm: {} };
      return {
        id: path.basename(abs, '.md'),
        title: p.fm.title || path.basename(abs, '.md'),
        summary: p.fm.summary || '',
        createdBy: p.fm['created-by'] || null,
        created: p.fm.created || null,
        sessionId: p.fm.session || null,
        superseded: !!p.fm['superseded-by'],
      };
    }).sort((a, b) => String(b.created || '').localeCompare(String(a.created || '')));
    let archivedCount = 0;
    try { archivedCount = fs.readdirSync(path.join(dir, ARCHIVE_DIRNAME)).filter((f) => f.endsWith('.md')).length; } catch { /* none */ }
    res.json({ scope, key, notes, archivedCount });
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
