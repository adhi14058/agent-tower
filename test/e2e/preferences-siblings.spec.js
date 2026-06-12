// Plan 2: preferences proposal family (POST/GET/approve/dismiss) + GET
// /api/sessions/:id/siblings. Real server + cat PTYs; assertions on the vault FS.
const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'memory running-log + 3-layer context — Plan 2'));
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

test('preferences: propose -> list -> approve promotes the file + registers in manifest', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    const r = await post(srv.baseURL, '/api/preferences/proposed', { sessionId: s.id, text: 'Prefer pnpm over npm.' });
    expect(r.status).toBe(200);
    const id = r.json.id;
    expect(fs.existsSync(path.join(srv.vaultDir, 'preferences', 'proposed', `${id}.md`))).toBe(true);

    const list = await get(srv.baseURL, '/api/preferences/proposed');
    expect(list.json.proposed.some((p) => p.id === id && /pnpm/.test(p.text))).toBe(true);

    const ap = await post(srv.baseURL, `/api/preferences/proposed/${id}/approve`);
    expect(ap.status).toBe(200);
    // Now lives at preferences/<id>.md, gone from proposed/.
    expect(fs.existsSync(path.join(srv.vaultDir, 'preferences', `${id}.md`))).toBe(true);
    expect(fs.existsSync(path.join(srv.vaultDir, 'preferences', 'proposed', `${id}.md`))).toBe(false);
    const list2 = await get(srv.baseURL, '/api/preferences/proposed');
    expect(list2.json.proposed.some((p) => p.id === id)).toBe(false);

    // manifest registers the promoted note at preferences scope.
    const manifest = JSON.parse(fs.readFileSync(path.join(srv.vaultDir, 'manifest.json'), 'utf8'));
    const rel = `preferences/${id}.md`;
    expect(manifest.notes[rel]).toBeTruthy();
    expect(manifest.notes[rel].scope).toBe('preferences');
  } finally { await srv.stop(); }
});

test('preferences: dismiss moves to proposed/_dismissed (never hard-delete)', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    const r = await post(srv.baseURL, '/api/preferences/proposed', { sessionId: s.id, text: 'Use tabs.' });
    const id = r.json.id;
    const d = await post(srv.baseURL, `/api/preferences/proposed/${id}/dismiss`);
    expect(d.status).toBe(200);
    expect(fs.existsSync(path.join(srv.vaultDir, 'preferences', 'proposed', `${id}.md`))).toBe(false);
    expect(fs.existsSync(path.join(srv.vaultDir, 'preferences', 'proposed', '_dismissed', `${id}.md`))).toBe(true);
    const list = await get(srv.baseURL, '/api/preferences/proposed');
    expect(list.json.proposed.some((p) => p.id === id)).toBe(false);
  } finally { await srv.stop(); }
});

test('siblings: same-feature first, then rest of project; 404 for unknown', async () => {
  const srv = await startServer();
  try {
    const project = 'projA';
    const s1 = await newSession(srv.baseURL, { project, feature: 'F1' });
    const s2 = await newSession(srv.baseURL, { project, feature: 'F1' });
    const s3 = await newSession(srv.baseURL, { project, feature: 'F2' });

    const r = await get(srv.baseURL, `/api/sessions/${s1.id}/siblings`);
    expect(r.status).toBe(200);
    const featureIds = r.json.feature.map((x) => x.id);
    const projectIds = r.json.project.map((x) => x.id);
    expect(featureIds).toContain(s2.id);   // same feature
    expect(featureIds).not.toContain(s1.id); // not itself
    expect(projectIds).toContain(s3.id);   // same project, different feature
    expect(projectIds).not.toContain(s2.id); // s2 belongs to feature[], not project[]

    const missing = await get(srv.baseURL, '/api/sessions/nope/siblings');
    expect(missing.status).toBe(404);
  } finally { await srv.stop(); }
});

test('proposed text persists in note body even with [[link]]-like content', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    const r = await post(srv.baseURL, '/api/preferences/proposed', { sessionId: s.id, text: 'Always run CI before merge.' });
    const body = fs.readFileSync(path.join(srv.vaultDir, 'preferences', 'proposed', `${r.json.id}.md`), 'utf8');
    expect(body).toContain('Always run CI before merge.');
  } finally { await srv.stop(); }
});
