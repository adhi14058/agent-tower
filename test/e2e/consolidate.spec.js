// Phase 2 — retention: the consolidate threshold trigger enqueues a `consolidate` op
// with the LEAF notesDir (not a doubled …/memory/memory/ path), and the mechanical
// `archive` op moves originals to _archive/ (never deletes) so recall stays bounded.
// Semantic op settled via POST /complete (no live skill). (plan 2026-06-13-2 §5 test 10.)
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server');

const CWD = process.cwd();
async function api(b, m, p, body) {
  const res = await fetch(`${b}${p}`, { method: m, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const post = (b, p, body) => api(b, 'POST', p, body || {});
const get = (b, p) => api(b, 'GET', p);
async function newSession(b, extra) {
  const r = await post(b, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) });
  expect(r.status).toBe(201);
  return r.json;
}

test('10: threshold enqueues consolidate (leaf notesDir); archive moves originals to _archive flat', async () => {
  const srv = await startServer({ env: { TOWER_CONSOLIDATE_N: '2' } });
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const notes = []; // filenames WITH .md (what the consolidate skill passes to archive)
    for (let i = 0; i < 3; i++) {
      const r = await post(srv.baseURL, '/api/memory', { sessionId: s.id, scope: 'feature', text: `fact ${i}` });
      notes.push(path.basename(r.json.notePath));
    }
    const notesDirAbs = path.join(srv.vaultDir, 'memory', 'feature', 'auth');
    expect(fs.readdirSync(notesDirAbs).filter((f) => f.endsWith('.md')).length).toBe(3);

    // a consolidate op was enqueued, with the LEAF notesDir (the flat path-math fix)
    const ops = (await get(srv.baseURL, '/api/ops')).json;
    const consolidate = [...ops.running, ...ops.queue].find((o) => o.name === 'consolidate');
    expect(consolidate).toBeTruthy();
    expect(consolidate.args.scope).toBe('feature');
    expect(consolidate.args.key).toBe('auth');
    expect(consolidate.args.notesDir).toBe(notesDirAbs);          // NOT …/memory/feature/auth/memory
    expect(consolidate.args.notesDir.endsWith('/memory')).toBe(false);

    // drive the mechanical archive op (what the skill would request) for 2 redundant notes.
    // It shares the consolidate op's lock scope, so settle consolidate FIRST to release it.
    const archiveBody = { name: 'archive', scope: 'consolidate:feature:auth', args: { scope: 'feature', key: 'auth', notesDir: notesDirAbs, notes: [notes[0], notes[1]] } };
    const ar = await post(srv.baseURL, '/api/ops', archiveBody);
    expect(ar.status).toBe(201);
    const done = await post(srv.baseURL, `/api/ops/${consolidate.id}/complete`, { ok: true });
    expect([200, 204]).toContain(done.status);

    // poll until archived (mechanical op runs once the lock frees)
    const archiveDir = path.join(notesDirAbs, '_archive');
    for (let i = 0; i < 50 && (!fs.existsSync(archiveDir) || fs.readdirSync(archiveDir).filter((f) => f.endsWith('.md')).length < 2); i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    // originals MOVED to _archive (never deleted — inv 9); live set shrank
    expect(fs.readdirSync(archiveDir).filter((f) => f.endsWith('.md')).sort()).toEqual([notes[0], notes[1]].sort());
    expect(fs.readdirSync(notesDirAbs).filter((f) => f.endsWith('.md')).length).toBe(1);
    // recall no longer returns the archived notes (it skips _archive/)
    const recalled = (await get(srv.baseURL, `/api/memory/feature?sessionId=${s.id}`)).json;
    expect(recalled.notes.length).toBe(1);
  } finally { await srv.stop(); }
});

test('10b: consolidate MERGE writes to the op target scope via key override (reserved session)', async () => {
  const srv = await startServer({ env: { TOWER_CONSOLIDATE_N: '2' } });
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    for (let i = 0; i < 3; i++) await post(srv.baseURL, '/api/memory', { sessionId: s.id, scope: 'feature', text: `fact ${i}` });
    // wait for the semantic consolidate op to spawn its internal reserved session
    let opSession = null;
    for (let i = 0; i < 50 && !opSession; i++) {
      const ops = (await get(srv.baseURL, '/api/ops')).json;
      const c = [...ops.running, ...ops.queue].find((o) => o.name === 'consolidate');
      opSession = c && c.sessionId;
      if (!opSession) await new Promise((r) => setTimeout(r, 100));
    }
    expect(opSession).toBeTruthy();
    // the reserved ops session writes the merged note into the TARGET scope (key override),
    // NOT its own home (which is feature 'unfiled'). Server validates the segment (inv 5).
    const merged = await post(srv.baseURL, '/api/memory', { sessionId: opSession, scope: 'feature', key: 'auth', text: 'merged: chose JWT, settled' });
    expect(merged.status).toBe(200);
    expect(merged.json.key).toBe('auth');
    expect(fs.existsSync(path.join(srv.vaultDir, 'memory', 'feature', 'auth', path.basename(merged.json.notePath)))).toBe(true);
    expect(fs.existsSync(path.join(srv.vaultDir, 'memory', 'feature', 'unfiled', path.basename(merged.json.notePath)))).toBe(false);
  } finally { await srv.stop(); }
});
