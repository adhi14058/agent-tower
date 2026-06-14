// Artifacts v2 — identity refactor. Artifacts are first-class id-keyed entities at
// vault/artifacts/<id>/{meta.json,<entry>,thumb.png}; the session dir is transient staging.
// Fixture-based (no live html-over-md); thumbnails disabled by harness default.
const { test, expect } = require('@playwright/test');
const crypto = require('crypto');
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
// Mirror the server's deterministic id so tests can resolve store paths.
const aidFor = (createdBy, slug) =>
  crypto.createHash('sha1').update(`${createdBy}:${slug}`).digest('hex').slice(0, 12);
// Staging slug dir (what TOWER_ARTIFACTS_DIR + the hook write to).
function seedStaging(vaultDir, id, slug, name, content = '<h1>fixture</h1>') {
  const dir = path.join(vaultDir, 'sessions', id, 'artifacts', slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), content);
  return dir;
}
const storeDir = (vaultDir, aid) => path.join(vaultDir, 'artifacts', aid);

test('register promotes a staged bundle to vault/artifacts/<id>/ with meta + is idempotent', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedStaging(srv.vaultDir, s.id, 'brief', 'index.html', '<h1>brief</h1>');

    const r = await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'brief' });
    expect(r.status).toBe(200);
    const aid = aidFor(s.id, 'brief');
    expect(r.json.id).toBe(aid);

    // Promoted into the id-keyed store, with meta; staging slug dir is gone.
    expect(fs.existsSync(path.join(storeDir(srv.vaultDir, aid), 'index.html'))).toBe(true);
    const meta = JSON.parse(fs.readFileSync(path.join(storeDir(srv.vaultDir, aid), 'meta.json'), 'utf8'));
    expect(meta).toMatchObject({ id: aid, slug: 'brief', type: 'html', entry: 'index.html', createdBy: s.id });
    expect(meta.refs).toEqual([s.id]);
    expect(meta.features).toEqual([s.feature]);
    expect(fs.existsSync(path.join(srv.vaultDir, 'sessions', s.id, 'artifacts', 'brief'))).toBe(false);

    // Idempotent: re-seed + re-register the same (session, slug) → same id, ONE store entry.
    seedStaging(srv.vaultDir, s.id, 'brief', 'index.html', '<h1>brief v2</h1>');
    const r2 = await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'brief' });
    expect(r2.json.id).toBe(aid);
    const list = await get(srv.baseURL, '/api/artifacts');
    expect(list.json.artifacts.filter((a) => a.id === aid)).toHaveLength(1);
    expect(fs.readFileSync(path.join(storeDir(srv.vaultDir, aid), 'index.html'), 'utf8')).toContain('brief v2');
  } finally { await srv.stop(); }
});

test('cold rebuild keys artifacts by id from the store; legacy session bundles are NOT migrated', async () => {
  const os = require('os');
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-v2-'));
  let srv = await startServer({ vaultDir });
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedStaging(srv.vaultDir, s.id, 'brief', 'index.html', '<h1>brief</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'brief' });
    const aid = aidFor(s.id, 'brief');

    // A LEGACY pre-v2 bundle left under the session dir must be ignored (fresh-start).
    const legacy = path.join(vaultDir, 'sessions', s.id, 'artifacts', 'legacy');
    fs.mkdirSync(legacy, { recursive: true });
    fs.writeFileSync(path.join(legacy, 'index.html'), '<h1>legacy</h1>');

    await srv.stop();                 // restart → cold rebuildWebIndex()
    srv = await startServer({ vaultDir });

    const list = await get(srv.baseURL, '/api/artifacts');
    const ids = list.json.artifacts.map((a) => a.id);
    expect(ids).toContain(aid);
    expect(list.json.artifacts.find((a) => a.id === aid)).toMatchObject({ createdBy: s.id, refs: [s.id] });
    expect(list.json.artifacts.some((a) => a.slug === 'legacy')).toBe(false); // not migrated
  } finally { await srv.stop(); fs.rmSync(vaultDir, { recursive: true, force: true }); }
});

test('file + thumb routes are id-keyed; the old session/slug file route is 404', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedStaging(srv.vaultDir, s.id, 'brief', 'index.html', '<h1>flat-by-id</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'brief' });
    const aid = aidFor(s.id, 'brief');

    const ok = await fetch(`${srv.baseURL}/api/artifacts/file/${aid}/index.html`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toMatch(/text\/html/);
    expect(await ok.text()).toContain('flat-by-id');

    // Old session/slug 3-segment route no longer resolves.
    const old = await fetch(`${srv.baseURL}/api/artifacts/file/${s.id}/brief/index.html`);
    expect(old.status).toBe(404);

    // Seed a thumb in the store + assert the id-keyed thumb route serves it.
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    fs.writeFileSync(path.join(storeDir(srv.vaultDir, aid), 'thumb.png'), PNG);
    const thumb = await fetch(`${srv.baseURL}/api/artifacts/thumb/${aid}`);
    expect(thumb.status).toBe(200);
    expect(thumb.headers.get('content-type')).toMatch(/image\/png/);
  } finally { await srv.stop(); }
});

test('resume reuses the dormant session id; its artifact survives', async () => {
  const os = require('os');
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-resume-'));
  let srv = await startServer({ vaultDir });
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedStaging(srv.vaultDir, s.id, 'brief', 'index.html', '<h1>survive</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'brief' });
    const aid = aidFor(s.id, 'brief');

    await srv.stop();                  // PTYs die → session dormant, rehydrated from web.json
    srv = await startServer({ vaultDir });

    const r = await post(srv.baseURL, `/api/sessions/${s.id}/resume`, {});
    expect(r.status).toBe(201);
    expect(r.json.id).toBe(s.id);      // SAME id — no fresh UUID (bug #1)

    // Exactly one session row; the artifact (id from the original session) still serves.
    const sessions = await get(srv.baseURL, '/api/sessions');
    expect(sessions.json.filter((x) => x.id === s.id)).toHaveLength(1);
    const file = await fetch(`${srv.baseURL}/api/artifacts/file/${aid}/index.html`);
    expect(file.status).toBe(200);
    expect(await file.text()).toContain('survive');
  } finally { await srv.stop(); fs.rmSync(vaultDir, { recursive: true, force: true }); }
});

test('sharing: POST /api/artifacts/:id/ref appends a session + its feature (idempotent)', async () => {
  const srv = await startServer();
  try {
    const a = await newSession(srv.baseURL, { feature: 'Auth' });
    const b = await newSession(srv.baseURL, { feature: 'Billing' });
    seedStaging(srv.vaultDir, a.id, 'chart', 'index.html', '<h1>chart</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: a.id, slug: 'chart' });
    const aid = aidFor(a.id, 'chart');

    const r = await post(srv.baseURL, `/api/artifacts/${aid}/ref`, { session: b.id });
    expect(r.status).toBe(200);
    const meta = JSON.parse(fs.readFileSync(path.join(srv.vaultDir, 'artifacts', aid, 'meta.json'), 'utf8'));
    expect(meta.refs).toEqual([a.id, b.id]);
    expect(meta.features).toEqual(expect.arrayContaining([a.feature, b.feature]));

    // Idempotent: same ref again → no duplicate.
    await post(srv.baseURL, `/api/artifacts/${aid}/ref`, { session: b.id });
    const meta2 = JSON.parse(fs.readFileSync(path.join(srv.vaultDir, 'artifacts', aid, 'meta.json'), 'utf8'));
    expect(meta2.refs).toEqual([a.id, b.id]);
  } finally { await srv.stop(); }
});

test('sharing: a referenced artifact appears in the borrower\'s list tagged borrowed + creator', async () => {
  const srv = await startServer();
  try {
    const a = await newSession(srv.baseURL, { feature: 'Auth' });
    const b = await newSession(srv.baseURL, { feature: 'Billing' });
    seedStaging(srv.vaultDir, a.id, 'chart', 'index.html', '<h1>chart</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: a.id, slug: 'chart' });
    const aid = aidFor(a.id, 'chart');
    await post(srv.baseURL, `/api/artifacts/${aid}/ref`, { session: b.id });

    const ownList = await get(srv.baseURL, '/api/artifacts?session=' + a.id);
    expect(ownList.json.artifacts.find((x) => x.id === aid)).toMatchObject({ borrowed: false });

    const borrowList = await get(srv.baseURL, '/api/artifacts?session=' + b.id);
    const borrowed = borrowList.json.artifacts.find((x) => x.id === aid);
    expect(borrowed).toMatchObject({ borrowed: true, createdBy: a.id });
    expect(typeof borrowed.createdByName).toBe('string');
  } finally { await srv.stop(); }
});
