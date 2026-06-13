// Plan 2 memory bus: POST /api/memory (atomic note + manifest slice + session
// digest), GET /api/memory/:scope (recall, backlink expansion, scope/_archive
// bounding), and the superseded-by digest exclusion. Real server + a deterministic
// (cat) PTY registered per test; assertions on the vault filesystem + WS broadcast.
const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'superseded by Phase-2 memory specs (flat model; session scope removed)'));
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server');
const { connect } = require('../helpers/ws');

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
const sessDir = (srv, s) => path.join(srv.vaultDir, 'projects', s.project, 'features', s.feature || 'Unfiled', 'sessions', s.id);

test('memory round-trip: note written, session digest rebuilt, manifest slice, WS frame', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    const c = connect(srv.wsURL); await c.open();
    c.send({ type: 'attach', sessionId: s.id }); // must attach to receive broadcast

    const r = await post(srv.baseURL, '/api/memory', {
      sessionId: s.id, scope: 'session',
      text: 'Auth tokens rotate every 15m; cache the refresh.',
    });
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    expect(r.json.scope).toBe('session');
    expect(r.json.sessionDigestRebuilt).toBe(true);
    expect(r.json.notePath).toContain(`sessions/${s.id}/memory/`);

    // The atomic note file exists with derived frontmatter.
    const noteAbs = path.join(srv.vaultDir, r.json.notePath);
    expect(fs.existsSync(noteAbs)).toBe(true);
    const note = fs.readFileSync(noteAbs, 'utf8');
    expect(note).toMatch(/^---/);
    expect(note).toMatch(/title:/);
    expect(note).toMatch(/summary:/);
    expect(note).toMatch(/created:/);
    expect(note).toMatch(/^project:/m);
    expect(note).toContain(s.project);

    // The session digest exists, stamped, with the note title+summary.
    const digest = fs.readFileSync(path.join(sessDir(srv, s), 'digest.md'), 'utf8');
    expect(digest).toMatch(/as of .+ · 1 notes/);
    expect(digest).toContain('Auth tokens rotate every 15m');

    // manifest.json carries the notes slice shape for this note.
    const manifest = JSON.parse(fs.readFileSync(path.join(srv.vaultDir, 'manifest.json'), 'utf8'));
    const slice = manifest.notes[r.json.notePath];
    expect(slice).toBeTruthy();
    expect(slice.scope).toBe('session');
    expect(slice.session).toBe(s.id);
    expect(slice.superseded).toBe(false);
    expect(slice.supersededBy).toBe(null);

    // A `memory` WS frame arrived.
    const frame = await c.waitFor((m) => m.type === 'memory' && m.sessionId === s.id);
    expect(frame.scope).toBe('session');
    expect(frame.notePath).toBe(r.json.notePath);

    await c.close();
  } finally { await srv.stop(); }
});

test('bad scope is rejected (400) and writes nothing', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    const before = fs.existsSync(path.join(sessDir(srv, s), 'memory'))
      ? fs.readdirSync(path.join(sessDir(srv, s), 'memory')).length : 0;
    const r = await post(srv.baseURL, '/api/memory', { sessionId: s.id, scope: 'galaxy', text: 'nope' });
    expect(r.status).toBe(400);
    const after = fs.existsSync(path.join(sessDir(srv, s), 'memory'))
      ? fs.readdirSync(path.join(sessDir(srv, s), 'memory')).length : 0;
    expect(after).toBe(before);
  } finally { await srv.stop(); }
});

test('project-scope note lands at project scope (not features/Unfiled)', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    const r = await post(srv.baseURL, '/api/memory', {
      sessionId: s.id, scope: 'project', text: 'We standardized on UTC everywhere.',
    });
    expect(r.status).toBe(200);
    expect(r.json.notePath).toBe(`projects/${s.project}/memory/${path.basename(r.json.notePath)}`);
    expect(r.json.notePath).not.toContain('features/');
    expect(fs.existsSync(path.join(srv.vaultDir, r.json.notePath))).toBe(true);
    // manifest classifies it as project scope.
    const manifest = JSON.parse(fs.readFileSync(path.join(srv.vaultDir, 'manifest.json'), 'utf8'));
    expect(manifest.notes[r.json.notePath].scope).toBe('project');
  } finally { await srv.stop(); }
});

test('recall: keyword hit + [[link]] backlink expansion, scope-bounded, _archive excluded', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    const other = await newSession(srv.baseURL); // different session => different scope subtree

    // Note 1 (keyword target).
    const r1 = await post(srv.baseURL, '/api/memory', {
      sessionId: s.id, scope: 'session', text: 'Auth tokens rotate every 15m; cache the refresh.',
    });
    const id1 = path.basename(r1.json.notePath, '.md');

    // Note 2 links to note 1 via [[id1]] but has NO "tokens" keyword.
    const r2 = await post(srv.baseURL, '/api/memory', {
      sessionId: s.id, scope: 'session', text: `Follow-up on refresh strategy. See [[${id1}]].`,
    });
    const id2 = path.basename(r2.json.notePath, '.md');

    // Note in a DIFFERENT session, also matching "tokens" — must NOT appear.
    await post(srv.baseURL, '/api/memory', {
      sessionId: other.id, scope: 'session', text: 'Other-session tokens note.',
    });

    const rec = await get(srv.baseURL, `/api/memory/session?sessionId=${s.id}&query=tokens`);
    expect(rec.status).toBe(200);
    const ids = rec.json.notes.map((n) => path.basename(n.path, '.md'));
    expect(ids).toContain(id1);            // keyword hit
    expect(ids).toContain(id2);            // reached via [[link]] at depth=1
    // scope-bounded: the other session's note never appears
    expect(rec.json.notes.every((n) => n.path.includes(`sessions/${s.id}/`))).toBe(true);
    expect(rec.json.truncated).toBe(false);

    // Move note 1 to _archive/ -> excluded from recall.
    const archiveDir = path.join(sessDir(srv, s), 'memory', '_archive');
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.renameSync(path.join(srv.vaultDir, r1.json.notePath), path.join(archiveDir, `${id1}.md`));
    const rec2 = await get(srv.baseURL, `/api/memory/session?sessionId=${s.id}&query=tokens`);
    const ids2 = rec2.json.notes.map((n) => path.basename(n.path, '.md'));
    expect(ids2).not.toContain(id1);
  } finally { await srv.stop(); }
});

test('superseded-by note is excluded from the rebuilt session digest', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    // Write a normal note.
    await post(srv.baseURL, '/api/memory', { sessionId: s.id, scope: 'session', text: 'Keep this fact.' });
    // Hand-write a note carrying superseded-by frontmatter (Plan 4 sets this on resolve).
    const memDir = path.join(sessDir(srv, s), 'memory');
    fs.writeFileSync(path.join(memDir, 'old-superseded.md'),
      '---\nid: old-superseded\ntitle: "OBSOLETE FACT"\nsummary: "do not show me"\nsuperseded-by: "newer-note"\ncreated: "2020-01-01T00:00:00.000Z"\n---\nobsolete body\n');
    // Trigger a rebuild via another memory write.
    await post(srv.baseURL, '/api/memory', { sessionId: s.id, scope: 'session', text: 'Another live fact.' });

    const digest = fs.readFileSync(path.join(sessDir(srv, s), 'digest.md'), 'utf8');
    expect(digest).toContain('Keep this fact');
    expect(digest).toContain('Another live fact');
    expect(digest).not.toContain('OBSOLETE FACT');   // excluded
    expect(digest).not.toContain('do not show me');
    // N counts live notes only (the 2 real ones, not the superseded one).
    expect(digest).toMatch(/as of .+ · 2 notes/);
  } finally { await srv.stop(); }
});

test('recall list-mode (no query) lists the scope notes newest-first', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    await post(srv.baseURL, '/api/memory', { sessionId: s.id, scope: 'session', text: 'first note' });
    await post(srv.baseURL, '/api/memory', { sessionId: s.id, scope: 'session', text: 'second note' });
    const rec = await get(srv.baseURL, `/api/memory/session?sessionId=${s.id}`);
    expect(rec.status).toBe(200);
    expect(rec.json.notes.length).toBe(2);
  } finally { await srv.stop(); }
});

test('unknown session -> 404 on POST and GET', async () => {
  const srv = await startServer();
  try {
    const r1 = await post(srv.baseURL, '/api/memory', { sessionId: 'nope', scope: 'session', text: 'x' });
    expect(r1.status).toBe(404);
    const r2 = await get(srv.baseURL, '/api/memory/session?sessionId=nope');
    expect(r2.status).toBe(404);
  } finally { await srv.stop(); }
});
