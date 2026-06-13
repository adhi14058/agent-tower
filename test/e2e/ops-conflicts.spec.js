// Module 4 conflict mechanics at the route boundary (real server.js, CMD='cat'),
// rewritten for the FLAT scope-as-data vault (spec v4). The `session` memory scope was
// removed (§4 C4), so conflicts are seeded at the FEATURE scope via the memory bus; a
// conflict's scope is now `feature/<fid>`. A note written with `supersedes` marks the
// prior note; GET /api/conflicts lists them; POST /api/conflicts/:id/resolve does the
// mechanical superseded-by annotation on the loser at its FLAT memory path
// (memory/feature/<fid>/<note>.md) and — because the feature/project digest is owned by
// the semantic `fleet-summarize` generator — enqueues a `summarize` op to re-derive it
// rather than clobbering the synthesized prose with a bullet list. Nothing is ever
// hard-deleted (invariant 9).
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
// Flat feature-memory dir for a session's feature.
const featMemDir = (srv, s) => path.join(srv.vaultDir, 'memory', 'feature', s.feature);

// Seed a FEATURE-scope conflict via the real memory bus: write `loserText` first, then a
// winner that supersedes it (by the loser's basename).
async function seedConflict(srv, s, loserText, winnerText) {
  const r1 = await post(srv.baseURL, '/api/memory', { sessionId: s.id, scope: 'feature', text: loserText });
  expect(r1.status).toBe(200);
  const loserBase = path.basename(r1.json.notePath);
  const r2 = await post(srv.baseURL, '/api/memory', {
    sessionId: s.id, scope: 'feature', text: winnerText, supersedes: loserBase,
  });
  expect(r2.status).toBe(200);
  return { loserBase, loserPath: r1.json.notePath, winnerPath: r2.json.notePath };
}

test('conflict list + keep-winner: superseded-by annotated on the LOSER (flat path); semantic feature digest untouched; summarize enqueued', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const { loserBase } = await seedConflict(
      srv, s,
      'Tokens expire after 30 minutes of inactivity.',
      'Correction: tokens expire after 15 minutes.',
    );

    // 1. The conflict is listed, unresolved, scoped feature/<fid>, with winner/loser titles.
    let { json: conflicts } = await get(srv.baseURL, '/api/conflicts');
    expect(conflicts.length).toBe(1);
    const c = conflicts[0];
    expect(c.resolved).toBe(false);
    expect(c.scope).toBe(`feature/${s.feature}`);
    expect(c.loser).toContain(loserBase);
    expect(c.loserTitle).toContain('Tokens expire after 30 minutes');

    // Plant a SEMANTIC feature digest (the kind fleet-summarize writes) AFTER seeding —
    // the winner write already ran a mechanical rebuild, so plant last. resolve must NOT
    // overwrite it with a mechanical bullet list (ownership boundary).
    const featDigest = path.join(srv.vaultDir, 'features', s.feature, 'digest.md');
    fs.writeFileSync(featDigest, 'SEMANTIC FEATURE DIGEST — synthesized prose.');

    // 2. Resolve keep-winner → mechanical superseded-by annotation on the LOSER note.
    const res = await post(srv.baseURL, `/api/conflicts/${c.id}/resolve`, { choice: 'keep-winner' });
    expect(res.status).toBe(200);
    const loserAbs = path.join(featMemDir(srv, s), loserBase);
    const loserNote = fs.readFileSync(loserAbs, 'utf8');
    expect(loserNote).toMatch(/superseded-by/);     // annotated on disk
    expect(loserNote).toMatch(/superseded-at/);
    expect(fs.existsSync(loserAbs)).toBe(true);      // NEVER hard-deleted (invariant 9)

    // 3. The semantic feature digest is untouched; a summarize op was enqueued instead.
    expect(fs.readFileSync(featDigest, 'utf8')).toContain('SEMANTIC FEATURE DIGEST');
    const { json: ops } = await get(srv.baseURL, '/api/ops');
    const all = [...ops.running, ...ops.queue, ...ops.recent];
    expect(all.find((o) => o.name === 'summarize' && o.scopeKeys[0] === c.scope)).toBeTruthy();

    // 4. The conflict now reports resolved.
    ({ json: conflicts } = await get(srv.baseURL, '/api/conflicts'));
    expect(conflicts[0].resolved).toBe(true);
  } finally { await srv.stop(); }
});

test('write-your-own writes a new superseding note (flat) and annotates BOTH originals', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const { loserBase, winnerPath } = await seedConflict(
      srv, s, 'Use bcrypt for password hashing.', 'Use argon2 instead of bcrypt.',
    );
    const { json: conflicts } = await get(srv.baseURL, '/api/conflicts');
    const c = conflicts[0];

    const res = await post(srv.baseURL, `/api/conflicts/${c.id}/resolve`, {
      choice: 'write-your-own', text: 'Use argon2id with a per-user salt; bcrypt only for legacy rows.',
      title: 'Password hashing decision',
    });
    expect(res.status).toBe(200);
    expect(res.json.newNote).toBeTruthy();

    // The new note exists (in the same flat feature memory dir) and supersedes both.
    const newAbs = path.join(srv.vaultDir, res.json.newNote);
    expect(fs.existsSync(newAbs)).toBe(true);
    const newNote = fs.readFileSync(newAbs, 'utf8');
    expect(newNote).toMatch(/supersedes/);
    expect(newNote).toContain('argon2id');

    // BOTH originals annotated (never deleted).
    const loserNote = fs.readFileSync(path.join(featMemDir(srv, s), loserBase), 'utf8');
    const winnerNote = fs.readFileSync(path.join(srv.vaultDir, winnerPath), 'utf8');
    expect(loserNote).toMatch(/superseded-by/);
    expect(winnerNote).toMatch(/superseded-by/);
  } finally { await srv.stop(); }
});

test('invalid choice → 400', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    await seedConflict(srv, s, 'A.', 'Not A.');
    const { json: conflicts } = await get(srv.baseURL, '/api/conflicts');
    const res = await post(srv.baseURL, `/api/conflicts/${conflicts[0].id}/resolve`, { choice: 'banana' });
    expect(res.status).toBe(400);
    expect(res.json.error).toMatch(/unknown resolution choice/);
  } finally { await srv.stop(); }
});

test('reconcile → enqueues a reconcile agent op (202) for the conflict scope; annotates nothing; stub /complete settles it', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const { loserBase } = await seedConflict(srv, s, 'Cache TTL is 60s.', 'Cache TTL should be 300s.');
    const { json: conflicts } = await get(srv.baseURL, '/api/conflicts');
    const c = conflicts[0];

    const res = await post(srv.baseURL, `/api/conflicts/${c.id}/resolve`, { choice: 'reconcile' });
    expect(res.status).toBe(202);
    expect(res.json.reconcile).toBeTruthy();
    expect(res.json.reconcile.name).toBe('reconcile');
    expect(res.json.reconcile.scopeKeys[0]).toBe(c.scope);

    // The reconcile op shows in GET /api/ops (spawned into the internal pool).
    const { json: ops } = await get(srv.baseURL, '/api/ops');
    const all = [...ops.running, ...ops.queue, ...ops.recent];
    const recon = all.find((o) => o.id === res.json.reconcile.id);
    expect(recon).toBeTruthy();
    expect(recon.name).toBe('reconcile');

    // reconcile annotated NOTHING mechanically (the agent merges; human-gated).
    const loserStill = fs.readFileSync(path.join(featMemDir(srv, s), loserBase), 'utf8');
    expect(loserStill).not.toMatch(/superseded-by/);

    // Stub the skill's completion callback → the op settles to done.
    const cb = await post(srv.baseURL, `/api/ops/${res.json.reconcile.id}/complete`, { ok: true });
    expect(cb.status).toBe(204);
    const { json: ops2 } = await get(srv.baseURL, '/api/ops');
    const done = [...ops2.recent].find((o) => o.id === res.json.reconcile.id);
    expect(done && done.state).toBe('done');
  } finally { await srv.stop(); }
});

test('resolve on an unknown conflict id → 404', async () => {
  const srv = await startServer();
  try {
    const res = await post(srv.baseURL, '/api/conflicts/deadbeefdeadbeef/resolve', { choice: 'keep-winner' });
    expect(res.status).toBe(404);
  } finally { await srv.stop(); }
});
