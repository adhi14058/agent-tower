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
// Staging slug dir (what FLEET_ARTIFACTS_DIR + the hook write to).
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
