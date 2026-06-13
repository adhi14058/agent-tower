// add-dir auto-track via the real REST path: attaching a dir to a session records it in
// the session meta AND upserts it into the tracked-projects registry (trackProject), so it
// surfaces in GET /api/projects. (The old GET/POST /api/features assertions that lived here
// were superseded by flat-vault.spec — features now return Feature objects — and removed.)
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
