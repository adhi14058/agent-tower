// Module 4 ops at the SERVER/route boundary (real server.js, CMD='cat' standing in for
// the semantic agent), rewritten for the FLAT scope-as-data vault (spec v4). Mechanical
// ops assert the real on-disk + web.json result; semantic ops are settled by the
// localhost completion bus. move/merge are now FLAT: move reassigns a session's `feature`
// FIELD (no folder relocation — sessions are id-keyed); merge folds a source feature into
// a target (sessions reassigned, memory merged, source feature ARCHIVED not deleted).
//
// IMPORTANT (flat move/merge divergence): the move/merge OPS mutate disk meta + web.json,
// NOT the live registry object, so post-conditions are asserted by reading the vault files
// directly (sessions/<id>/meta.json, web.json) — never GET /api/sessions, which reports
// the still-live registry feature. The live-session reassignment path is the move ROUTE.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server');

const CWD = process.cwd();

async function post(baseURL, p, body) {
  const res = await fetch(`${baseURL}${p}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function get(baseURL, p) {
  const res = await fetch(`${baseURL}${p}`);
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function newSession(baseURL, extra) {
  const r = await post(baseURL, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) });
  expect(r.status).toBe(201);
  return r.json;
}
// Poll GET /api/ops until predicate(op) for the op id (in any bucket).
async function waitOp(baseURL, id, pred, timeout = 8000) {
  const start = Date.now();
  for (;;) {
    const { json } = await get(baseURL, '/api/ops');
    const all = [...(json.running || []), ...(json.queue || []), ...(json.recent || [])];
    const op = all.find((o) => o.id === id);
    if (op && pred(op)) return op;
    if (Date.now() - start > timeout) throw new Error(`waitOp timeout for ${id}; last=${JSON.stringify(op)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
const readJson = (abs) => JSON.parse(fs.readFileSync(abs, 'utf8'));

test('mechanical archive (flat): enqueue → notes moved to _archive/ on disk, originals gone, sibling untouched', async () => {
  const srv = await startServer();
  try {
    // Flat memory dir: memory/feature/<key>/ (scope-as-data; no nested project/feature path).
    const mem = path.join(srv.vaultDir, 'memory', 'feature', 'Auth');
    fs.mkdirSync(mem, { recursive: true });
    fs.writeFileSync(path.join(mem, 'a.md'), '---\ntitle: A\n---\nA');
    fs.writeFileSync(path.join(mem, 'b.md'), '---\ntitle: B\n---\nB');

    const enq = await post(srv.baseURL, '/api/ops', {
      name: 'archive', scope: 'feature/Auth',
      args: { scope: 'feature', key: 'Auth', notesDir: mem, notes: ['a.md'] },
    });
    expect(enq.status).toBe(201);
    await waitOp(srv.baseURL, enq.json.id, (o) => o.state === 'done');

    expect(fs.existsSync(path.join(mem, 'a.md'))).toBe(false);             // moved out
    expect(fs.existsSync(path.join(mem, '_archive', 'a.md'))).toBe(true);  // into _archive/
    expect(fs.existsSync(path.join(mem, 'b.md'))).toBe(true);              // sibling untouched
  } finally { await srv.stop(); }
});

test('mechanical move (flat): enqueue → session feature FIELD reassigned on disk; both feature rollups updated in web.json', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const target = await newSession(srv.baseURL, { feature: 'Refactor' }); // also creates the target feature
    const fromFid = s.feature;
    const toFid = target.feature;
    expect(fromFid).not.toBe(toFid);

    const enq = await post(srv.baseURL, '/api/ops', {
      name: 'move', scope: [`feature/${fromFid}`, `feature/${toFid}`],
      args: { sessionId: s.id, toFeature: toFid },
    });
    expect(enq.status).toBe(201);
    await waitOp(srv.baseURL, enq.json.id, (o) => o.state === 'done');

    // Disk truth: the session's meta `feature` field flipped (no folder relocation).
    const meta = readJson(path.join(srv.vaultDir, 'sessions', s.id, 'meta.json'));
    expect(meta.feature).toBe(toFid);

    // web.json re-derived: both feature rollups consistent.
    const web = readJson(path.join(srv.vaultDir, 'web.json'));
    expect(web.sessions[s.id].feature).toBe(toFid);
    expect(web.features[toFid].sessionIds).toContain(s.id);
    expect(web.features[fromFid].sessionIds).not.toContain(s.id);
  } finally { await srv.stop(); }
});

test('mechanical merge (flat): enqueue → source sessions reassigned, memory merged (collision renamed), source feature archived, summarize enqueued', async () => {
  const srv = await startServer();
  try {
    const a = await newSession(srv.baseURL, { feature: 'Old' });
    const b = await newSession(srv.baseURL, { feature: 'Old' });
    const c = await newSession(srv.baseURL, { feature: 'New' });
    const oldFid = a.feature;
    const newFid = c.feature;
    expect(b.feature).toBe(oldFid);
    expect(oldFid).not.toBe(newFid);

    // Seed a memory note in the source feature (via the bus) + force a collision: write a
    // same-named note into BOTH the source and target feature memory dirs.
    await post(srv.baseURL, '/api/memory', { sessionId: a.id, scope: 'feature', text: 'Old feature fact.' });
    const oldMem = path.join(srv.vaultDir, 'memory', 'feature', oldFid);
    const newMem = path.join(srv.vaultDir, 'memory', 'feature', newFid);
    fs.mkdirSync(oldMem, { recursive: true });
    fs.mkdirSync(newMem, { recursive: true });
    fs.writeFileSync(path.join(oldMem, 'dup.md'), '---\ntitle: Dup Old\n---\nold');
    fs.writeFileSync(path.join(newMem, 'dup.md'), '---\ntitle: Dup New\n---\nnew');

    const enq = await post(srv.baseURL, '/api/ops', {
      name: 'merge', scope: [`feature/${oldFid}`, `feature/${newFid}`], // mutates both → lock both
      args: { source: oldFid, target: newFid },
    });
    expect(enq.status).toBe(201);
    await waitOp(srv.baseURL, enq.json.id, (o) => o.state === 'done');

    // Sessions reassigned (disk truth).
    expect(readJson(path.join(srv.vaultDir, 'sessions', a.id, 'meta.json')).feature).toBe(newFid);
    expect(readJson(path.join(srv.vaultDir, 'sessions', b.id, 'meta.json')).feature).toBe(newFid);

    // Memory merged; the colliding source note was RENAMED (both survive — invariant 9).
    const targetNotes = fs.readdirSync(newMem).filter((n) => n.endsWith('.md'));
    expect(targetNotes).toContain('dup.md');
    expect(targetNotes.some((n) => n !== 'dup.md' && n.startsWith('dup-'))).toBe(true);

    // Source feature ARCHIVED, not hard-deleted (invariant 9).
    expect(fs.existsSync(path.join(srv.vaultDir, 'features', oldFid))).toBe(false);
    expect(fs.existsSync(path.join(srv.vaultDir, 'features', '_archive', oldFid, 'meta.json'))).toBe(true);

    // web.json: source feature dropped from the active list; all sessions roll up to target.
    const web = readJson(path.join(srv.vaultDir, 'web.json'));
    expect(web.features[oldFid]).toBeUndefined();
    expect(web.features[newFid].sessionIds).toEqual(expect.arrayContaining([a.id, b.id, c.id]));

    // The semantic summarize follow-up was enqueued for the merged target scope.
    const { json: ops } = await get(srv.baseURL, '/api/ops');
    const all = [...ops.running, ...ops.queue, ...ops.recent];
    expect(all.find((o) => o.name === 'summarize' && o.scopeKeys[0] === `feature/${newFid}`)).toBeTruthy();
  } finally { await srv.stop(); }
});

test('mechanical rebuild-indexes (flat): enqueue (scope global) → web.json rebuilt on disk, lists the seeded flat note', async () => {
  const srv = await startServer();
  try {
    const mem = path.join(srv.vaultDir, 'memory', 'feature', 'F');
    fs.mkdirSync(mem, { recursive: true });
    fs.writeFileSync(path.join(mem, 'seed.md'), '---\ntitle: Seed Note\n---\nbody');

    const enq = await post(srv.baseURL, '/api/ops', { name: 'rebuild-indexes', scope: 'global' });
    expect(enq.status).toBe(201);
    await waitOp(srv.baseURL, enq.json.id, (o) => o.state === 'done');

    const web = readJson(path.join(srv.vaultDir, 'web.json'));   // web.json, NOT manifest.json
    expect(web.schemaVersion).toBe(2);
    const key = 'memory/feature/F/seed.md';
    expect(web.notes[key]).toBeTruthy();
    expect(web.notes[key].title).toBe('Seed Note');
  } finally { await srv.stop(); }
});

test('endpoint lock serialization: two overlapping-scope semantic ops → one running, one queued; a different scope runs too', async () => {
  // FLEET_OPS_CAP high so the lock (not the cap) is what serializes the overlap.
  const srv = await startServer({ env: { FLEET_OPS_CAP: '5' } });
  try {
    // Semantic ops spawn CMD=cat pool sessions and stay running (no auto-complete),
    // which is exactly what we want to observe the running/queued split.
    const a = await post(srv.baseURL, '/api/ops', { name: 'summarize', scope: 'feature/Auth', args: {} });
    const b = await post(srv.baseURL, '/api/ops', { name: 'summarize', scope: 'feature/Auth/S1', args: {} }); // overlaps a
    const d = await post(srv.baseURL, '/api/ops', { name: 'summarize', scope: 'feature/Home', args: {} });    // different
    expect(a.status).toBe(201); expect(b.status).toBe(201); expect(d.status).toBe(201);

    await waitOp(srv.baseURL, a.json.id, (o) => o.state === 'running');
    await waitOp(srv.baseURL, b.json.id, (o) => o.state === 'queued');   // serialized behind a
    await waitOp(srv.baseURL, d.json.id, (o) => o.state === 'running');  // different scope, concurrent

    // Complete a → b is promoted.
    const done = await post(srv.baseURL, `/api/ops/${a.json.id}/complete`, { ok: true });
    expect(done.status).toBe(204);
    await waitOp(srv.baseURL, a.json.id, (o) => o.state === 'done');
    await waitOp(srv.baseURL, b.json.id, (o) => o.state === 'running');  // promoted after a released
  } finally { await srv.stop(); }
});

test('semantic completion callback (flat): summarize → running with a sessionId; POST /complete {scope,key,digest} → done + feature digest written', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const fid = s.feature;

    const enq = await post(srv.baseURL, '/api/ops', {
      name: 'summarize', scope: `feature/${fid}`, args: { scope: 'feature', key: fid, level: 'feature' },
    });
    expect(enq.status).toBe(201);
    const running = await waitOp(srv.baseURL, enq.json.id, (o) => o.state === 'running');
    expect(running.sessionId).toBeTruthy();   // an internal PTY was spawned for the watch-terminal

    // Simulate the skill's completion callback (no real claude run). The SERVER writes the
    // digest, addressed by scope-as-data {scope,key} (not a client path).
    const cb = await post(srv.baseURL, `/api/ops/${enq.json.id}/complete`, {
      ok: true, digest: 'merged decisions for Auth', scope: 'feature', key: fid,
    });
    expect(cb.status).toBe(204);

    await waitOp(srv.baseURL, enq.json.id, (o) => o.state === 'done');
    const digest = fs.readFileSync(path.join(srv.vaultDir, 'features', fid, 'digest.md'), 'utf8'); // server wrote it
    expect(digest).toContain('merged decisions for Auth');

    // The reserved ops session is hidden from the normal session listing.
    const { json: sess } = await get(srv.baseURL, '/api/sessions');
    expect(sess.find((x) => x.id === running.sessionId)).toBeFalsy();
  } finally { await srv.stop(); }
});

test('picker guard: GET /api/projects never lists the internal reserved project', async () => {
  const srv = await startServer();
  try {
    // Spawn a semantic op to ensure an internal session exists in the registry.
    await post(srv.baseURL, '/api/ops', { name: 'summarize', scope: 'feature/Auth', args: {} });
    const { json } = await get(srv.baseURL, '/api/projects');
    expect(Array.isArray(json)).toBe(true);
    expect(json.find((p) => p.name === 'internal' || p.path === srv.vaultDir)).toBeFalsy();
  } finally { await srv.stop(); }
});
