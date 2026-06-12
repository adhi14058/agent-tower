// Task 5: add-dir auto-track + the Feature model, via the real REST path.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('../helpers/server');

const CWD = process.cwd();
async function post(baseURL, p, body) {
  const r = await fetch(`${baseURL}${p}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

test('add-dir auto-tracks the dir as a project and records it in meta', async () => {
  const srv = await startServer();
  try {
    const added = fs.mkdtempSync(path.join(os.tmpdir(), 'added-proj-'));
    const s = (await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat' })).json;
    const r = await post(srv.baseURL, `/api/sessions/${s.id}/add-dir`, { dir: added });
    expect(r.status).toBe(200);
    expect(r.json.added_dirs).toContain(added);
    const projects = await (await fetch(`${srv.baseURL}/api/projects`)).json();
    expect(projects.some((p) => p.path === added)).toBe(true);
    fs.rmSync(added, { recursive: true, force: true });
  } finally { await srv.stop(); }
});

test('features: GET returns at least Unfiled; POST creates a feature', async () => {
  test.skip(true, 'GET /api/features now returns Feature objects; superseded by flat-vault.spec');
  const srv = await startServer();
  try {
    const url = `${srv.baseURL}/api/features?project=${encodeURIComponent(CWD)}`;
    const feats0 = await (await fetch(url)).json();
    expect(feats0).toContain('Unfiled');
    const r = await post(srv.baseURL, '/api/features', { project: CWD, name: 'Auth' });
    expect(r.status).toBe(201);
    const feats1 = await (await fetch(url)).json();
    expect(feats1).toContain('Auth');
  } finally { await srv.stop(); }
});
