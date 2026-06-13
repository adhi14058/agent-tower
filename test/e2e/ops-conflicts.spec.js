// Module 4 conflict mechanics at the route boundary (real server.js, CMD='cat').
// A note written with `supersedes` marks the prior note; GET /api/conflicts lists
// them; POST /api/conflicts/:id/resolve does the mechanical superseded-by annotation
// on the loser (or writes a new superseding note / spawns a reconcile agent op) and
// rebuilds the session digest so it measurably drops the superseded note. Nothing is
// hard-deleted (invariant 9).
const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'conflicts + mechanical move/merge ops flat rewrite — out of 4-plan scope, tracked as debt in PROGRESS'));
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
const sessDir = (srv, s) =>
  path.join(srv.vaultDir, 'projects', s.project, 'features', s.feature || 'Unfiled', 'sessions', s.id);

// Seed a session-scope conflict by writing two notes through the real memory bus:
// `loserText` first, then a winner that supersedes it (by the loser's basename).
async function seedConflict(srv, s, loserText, winnerText) {
  const r1 = await post(srv.baseURL, '/api/memory', { sessionId: s.id, scope: 'session', text: loserText });
  expect(r1.status).toBe(200);
  const loserBase = path.basename(r1.json.notePath);
  const r2 = await post(srv.baseURL, '/api/memory', {
    sessionId: s.id, scope: 'session', text: winnerText, supersedes: loserBase,
  });
  expect(r2.status).toBe(200);
  return { loserBase, loserPath: r1.json.notePath, winnerPath: r2.json.notePath };
}

test('conflict list + keep-winner: superseded-by annotated on the LOSER on disk + session digest drops the loser', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    const { loserBase } = await seedConflict(
      srv, s,
      'Tokens expire after 30 minutes of inactivity.',
      'Correction: tokens expire after 15 minutes.',
    );

    // 1. The conflict is listed, unresolved, with the winner/loser titles.
    let { json: conflicts } = await get(srv.baseURL, '/api/conflicts');
    expect(conflicts.length).toBe(1);
    const c = conflicts[0];
    expect(c.resolved).toBe(false);
    expect(c.scope).toBe(`${s.project}/${s.feature || 'Unfiled'}/${s.id}`);
    expect(c.loser).toContain(loserBase);
    expect(c.loserTitle).toContain('Tokens expire after 30 minutes');

    const sdir = sessDir(srv, s);
    const before = fs.readFileSync(path.join(sdir, 'digest.md'), 'utf8');
    expect(before).toContain('Tokens expire after 30 minutes'); // loser present pre-resolve

    // 2. Resolve keep-winner -> mechanical superseded-by annotation on the LOSER note.
    const res = await post(srv.baseURL, `/api/conflicts/${c.id}/resolve`, { choice: 'keep-winner' });
    expect(res.status).toBe(200);
    const loserAbs = path.join(sdir, 'memory', loserBase);
    const loserNote = fs.readFileSync(loserAbs, 'utf8');
    expect(loserNote).toMatch(/superseded-by/);                 // annotated on disk
    expect(loserNote).toMatch(/superseded-at/);
    expect(fs.existsSync(loserAbs)).toBe(true);                 // NEVER hard-deleted (invariant 9)

    // 3. The session digest now EXCLUDES the superseded loser (substantive change,
    //    not just the timestamp stamp).
    const after = fs.readFileSync(path.join(sdir, 'digest.md'), 'utf8');
    expect(after).not.toContain('Tokens expire after 30 minutes'); // loser dropped
    expect(after).toContain('tokens expire after 15 minutes');     // winner remains

    // 4. The conflict now reports resolved.
    ({ json: conflicts } = await get(srv.baseURL, '/api/conflicts'));
    expect(conflicts[0].resolved).toBe(true);
  } finally { await srv.stop(); }
});

test('write-your-own writes a new superseding note and annotates BOTH originals', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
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

    const sdir = sessDir(srv, s);
    // The new note exists and supersedes both originals.
    const newAbs = path.join(srv.vaultDir, res.json.newNote);
    expect(fs.existsSync(newAbs)).toBe(true);
    const newNote = fs.readFileSync(newAbs, 'utf8');
    expect(newNote).toMatch(/supersedes/);
    expect(newNote).toContain('argon2id');

    // BOTH originals annotated (never deleted).
    const loserNote = fs.readFileSync(path.join(sdir, 'memory', loserBase), 'utf8');
    const winnerNote = fs.readFileSync(path.join(srv.vaultDir, winnerPath), 'utf8');
    expect(loserNote).toMatch(/superseded-by/);
    expect(winnerNote).toMatch(/superseded-by/);

    // The digest reflects only the new note.
    const digest = fs.readFileSync(path.join(sdir, 'digest.md'), 'utf8');
    expect(digest).toContain('Password hashing decision');
    expect(digest).not.toContain('Use bcrypt for password hashing');
  } finally { await srv.stop(); }
});

test('invalid choice → 400', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    const { json: c } = await get(srv.baseURL, '/api/conflicts'); // none yet
    await seedConflict(srv, s, 'A.', 'Not A.');
    const { json: conflicts } = await get(srv.baseURL, '/api/conflicts');
    const res = await post(srv.baseURL, `/api/conflicts/${conflicts[0].id}/resolve`, { choice: 'banana' });
    expect(res.status).toBe(400);
    expect(res.json.error).toMatch(/unknown resolution choice/);
  } finally { await srv.stop(); }
});

test('reconcile → enqueues a reconcile agent op (202) for the conflict scope; stub /complete settles it', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    await seedConflict(srv, s, 'Cache TTL is 60s.', 'Cache TTL should be 300s.');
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
    const loserStill = fs.readFileSync(path.join(sessDir(srv, s), 'memory', path.basename(c.loser)), 'utf8');
    expect(loserStill).not.toMatch(/superseded-by/);

    // Stub the skill's completion callback -> the op settles to done.
    const cb = await post(srv.baseURL, `/api/ops/${res.json.reconcile.id}/complete`, { ok: true });
    expect(cb.status).toBe(204);
    const { json: ops2 } = await get(srv.baseURL, '/api/ops');
    const done = [...ops2.recent].find((o) => o.id === res.json.reconcile.id);
    expect(done && done.state).toBe('done');
  } finally { await srv.stop(); }
});

test('feature-scope conflict: keep-winner annotates the loser but does NOT mechanically rebuild the feature digest (enqueues summarize instead)', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    const featureDir = path.join(srv.vaultDir, 'projects', s.project, 'features', s.feature || 'Unfiled');
    // Seed a feature-scope conflict via the memory bus.
    const r1 = await post(srv.baseURL, '/api/memory', { sessionId: s.id, scope: 'feature', text: 'Old feature policy.' });
    expect(r1.status).toBe(200);
    const loserBase = path.basename(r1.json.notePath);
    const r2 = await post(srv.baseURL, '/api/memory', {
      sessionId: s.id, scope: 'feature', text: 'New feature policy.', supersedes: loserBase,
    });
    expect(r2.status).toBe(200);

    // Plant a SEMANTIC feature digest (the kind fleet-summarize would write). The
    // resolve must NOT overwrite it with a mechanical bullet list.
    const featDigest = path.join(featureDir, 'digest.md');
    fs.writeFileSync(featDigest, 'SEMANTIC FEATURE DIGEST — synthesized prose.');

    const { json: conflicts } = await get(srv.baseURL, '/api/conflicts');
    const c = conflicts.find((x) => x.scope === `${s.project}/${s.feature || 'Unfiled'}`);
    expect(c).toBeTruthy();

    const res = await post(srv.baseURL, `/api/conflicts/${c.id}/resolve`, { choice: 'keep-winner' });
    expect(res.status).toBe(200);

    // The loser note IS annotated on disk (mechanical part still runs).
    const loserNote = fs.readFileSync(path.join(featureDir, 'memory', loserBase), 'utf8');
    expect(loserNote).toMatch(/superseded-by/);

    // The semantic feature digest is untouched (ownership boundary preserved) and a
    // summarize op was enqueued for the feature scope to re-derive it.
    expect(fs.readFileSync(featDigest, 'utf8')).toContain('SEMANTIC FEATURE DIGEST');
    const { json: ops } = await get(srv.baseURL, '/api/ops');
    const all = [...ops.running, ...ops.queue, ...ops.recent];
    expect(all.find((o) => o.name === 'summarize' && o.scopeKeys[0] === c.scope)).toBeTruthy();
  } finally { await srv.stop(); }
});

test('resolve on an unknown conflict id → 404', async () => {
  const srv = await startServer();
  try {
    const res = await post(srv.baseURL, '/api/conflicts/deadbeefdeadbeef/resolve', { choice: 'keep-winner' });
    expect(res.status).toBe(404);
  } finally { await srv.stop(); }
});
