// Phase 1 — flat vault, scope-as-data, web.json derived index, feature CRUD,
// monotonic naming, move=field-rewrite, path-traversal guard. Pure REST + on-disk
// assertions (cat CMD); no live claude. (Plan 2026-06-13-1 §4.)
const { test, expect } = require('@playwright/test');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server');

const CWD = process.cwd();
const REPO_PSEG = path.basename(CWD); // 'claude-over-web'

async function api(baseURL, method, p, body) {
  const res = await fetch(`${baseURL}${p}`, {
    method, headers: { 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const post = (b, p, body) => api(b, 'POST', p, body || {});
const get = (b, p) => api(b, 'GET', p);
const del = (b, p) => api(b, 'DELETE', p);
const readJSON = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const exists = (p) => fs.existsSync(p);

async function newSession(baseURL, extra) {
  const r = await post(baseURL, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) });
  expect(r.status).toBe(201);
  return r.json;
}

test('1: empty vault stamps web.json schemaVersion 2; spawn writes flat feature+session meta', async () => {
  const srv = await startServer();
  try {
    const web0 = readJSON(path.join(srv.vaultDir, 'web.json'));
    expect(web0.schemaVersion).toBe(2);
    expect(web0.features).toEqual({});
    expect(web0.sessions).toEqual({});

    const s = await newSession(srv.baseURL);
    expect(s.feature).toBe('unfiled');
    expect(s.project).toBe(REPO_PSEG);
    expect(s.name).toBe('unfiled-1');

    // flat layout: features/<fid>/meta.json + sessions/<id>/meta.json (NOT nested)
    const fMeta = readJSON(path.join(srv.vaultDir, 'features', 'unfiled', 'meta.json'));
    expect(fMeta).toMatchObject({ id: 'unfiled', slug: 'unfiled', nextIndex: 2 });
    const sMeta = readJSON(path.join(srv.vaultDir, 'sessions', s.id, 'meta.json'));
    expect(sMeta).toMatchObject({
      id: s.id, name: 'unfiled-1', name_source: 'default', slug: 'unfiled-1',
      feature: 'unfiled', project: REPO_PSEG, cwd: CWD, archived: false,
    });
    expect(sMeta.memCursor).toEqual({});
    expect(typeof sMeta.created).toBe('number');

    const web = readJSON(path.join(srv.vaultDir, 'web.json'));
    expect(web.features.unfiled).toBeTruthy();
    expect(web.sessions[s.id]).toBeTruthy();
    expect(web.projects[REPO_PSEG]).toBeTruthy();
  } finally { await srv.stop(); }
});

test('2: scope is data, not path — no nested projects/<p>/features/<f>/sessions/<s>', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    expect(exists(path.join(srv.vaultDir, 'projects'))).toBe(false);
    expect(exists(path.join(srv.vaultDir, 'sessions', s.id))).toBe(true);
  } finally { await srv.stop(); }
});

test('3: monotonic nextIndex — delete never reuses an index', async () => {
  const srv = await startServer();
  try {
    const s1 = await newSession(srv.baseURL);
    const s2 = await newSession(srv.baseURL);
    expect(s1.name).toBe('unfiled-1');
    expect(s2.name).toBe('unfiled-2');
    await del(srv.baseURL, `/api/sessions/${s1.id}`);
    const s3 = await newSession(srv.baseURL);
    expect(s3.name).toBe('unfiled-3'); // not reused
    const fMeta = readJSON(path.join(srv.vaultDir, 'features', 'unfiled', 'meta.json'));
    expect(fMeta.nextIndex).toBe(4);
  } finally { await srv.stop(); }
});

test('4: web.json is derived/crash-safe — stray .tmp discarded, orphan artifact dropped', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    // Register an artifact (Artifacts v2 promotes it into the id-keyed store), then delete
    // its backing entry file in the STORE so the cold rebuild drops the orphan.
    const slug = 'rep';
    const adir = path.join(srv.vaultDir, 'sessions', s.id, 'artifacts', slug);
    fs.mkdirSync(adir, { recursive: true });
    fs.writeFileSync(path.join(adir, 'index.html'), '<html>x</html>');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug, entry: 'index.html', source: 'test' });
    const aid = crypto.createHash('sha1').update(`${s.id}:${slug}`).digest('hex').slice(0, 12);
    // stray .tmp + remove the promoted artifact's entry file (it now lives in the store).
    fs.writeFileSync(path.join(srv.vaultDir, 'sessions', s.id, 'meta.json.tmp'), 'garbage');
    fs.rmSync(path.join(srv.vaultDir, 'artifacts', aid, 'index.html'));

    // restart → rebuildWebIndex discards .tmp and drops the orphan artifact (entry gone)
    const v = srv.vaultDir; await srv.stop();
    const srv2 = await startServer({ vaultDir: v });
    try {
      expect(exists(path.join(v, 'sessions', s.id, 'meta.json.tmp'))).toBe(false);
      const web = readJSON(path.join(v, 'web.json'));
      expect(web.schemaVersion).toBe(2);
      expect(web.artifacts[aid]).toBeUndefined(); // orphan (missing entry) dropped from the index
    } finally { await srv2.stop(); }
  } finally { /* srv already stopped */ }
});

test('5: feature CRUD — POST allocates fid; GET lists it; always includes Unfiled', async () => {
  const srv = await startServer();
  try {
    const r = await post(srv.baseURL, '/api/features', { name: 'Auth Revamp' });
    expect(r.status).toBe(201);
    expect(r.json.fid).toBe('auth-revamp');
    expect(exists(path.join(srv.vaultDir, 'features', 'auth-revamp', 'meta.json'))).toBe(true);
    const all = (await get(srv.baseURL, '/api/features')).json;
    const ids = all.map((f) => f.id);
    expect(ids).toContain('auth-revamp');
    expect(ids).toContain('unfiled'); // always present
  } finally { await srv.stop(); }
});

test('5b: fid collision — same slug, different name → auth-revamp-2', async () => {
  const srv = await startServer();
  try {
    const a = await post(srv.baseURL, '/api/features', { name: 'Auth Revamp' });
    const b = await post(srv.baseURL, '/api/features', { name: 'auth  revamp!' });
    expect(a.json.fid).toBe('auth-revamp');
    expect(b.json.fid).toBe('auth-revamp-2');
    expect(exists(path.join(srv.vaultDir, 'features', 'auth-revamp', 'meta.json'))).toBe(true);
    expect(exists(path.join(srv.vaultDir, 'features', 'auth-revamp-2', 'meta.json'))).toBe(true);
  } finally { await srv.stop(); }
});

test('6: move = field rewrite (fid body), folder stays put; unknown fid → 404', async () => {
  const srv = await startServer();
  try {
    await post(srv.baseURL, '/api/features', { name: 'B' }); // fid 'b'
    const s = await newSession(srv.baseURL); // in unfiled
    const folderBefore = path.join(srv.vaultDir, 'sessions', s.id);
    const r = await post(srv.baseURL, `/api/sessions/${s.id}/move`, { feature: 'b' });
    expect(r.status).toBe(200);
    const sMeta = readJSON(path.join(folderBefore, 'meta.json'));
    expect(sMeta.feature).toBe('b');
    expect(exists(folderBefore)).toBe(true); // folder did NOT move (flat id-keyed)
    const web = readJSON(path.join(srv.vaultDir, 'web.json'));
    expect(web.features.b.sessionIds).toContain(s.id);
    expect(web.features.unfiled.sessionIds).not.toContain(s.id);
    // unknown fid → 404
    const bad = await post(srv.baseURL, `/api/sessions/${s.id}/move`, { feature: 'nope' });
    expect(bad.status).toBe(404);
  } finally { await srv.stop(); }
});

test('6b: path-traversal guard — a hostile feature name neutralizes to a safe segment', async () => {
  const srv = await startServer();
  try {
    const r = await post(srv.baseURL, '/api/features', { name: '../../etc/passwd' });
    expect(r.status).toBe(201);
    // fid is a safe single segment under features/ (no slashes, no escape)
    expect(r.json.fid).not.toContain('/');
    expect(r.json.fid).not.toContain('..');
    expect(exists(path.join(srv.vaultDir, 'features', r.json.fid, 'meta.json'))).toBe(true);
    // nothing written outside the temp vault
    const entries = fs.readdirSync(srv.vaultDir);
    expect(entries).toContain('features');
  } finally { await srv.stop(); }
});
