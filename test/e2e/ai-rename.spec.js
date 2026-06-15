const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server');
const { connect } = require('../helpers/ws');
const CWD = process.cwd();

async function post(b, p, body) {
  const r = await fetch(`${b}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  return { status: r.status, json: await r.json().catch(() => null) };
}

async function newSession(b, extra) {
  const r = await post(b, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) });
  expect(r.status).toBe(201);
  return r.json;
}

const meta = (v, id) => JSON.parse(fs.readFileSync(path.join(v, 'sessions', id, 'meta.json'), 'utf8'));

test('rename: agent source sets auto + clamps to 5 words; manual wins; agent never clobbers manual', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    // agent rename: 7 words → clamped to 5, name_source auto
    await post(srv.baseURL, `/api/sessions/${s.id}/rename`, { name: 'one two three four five six seven', source: 'agent' });
    let m = meta(srv.vaultDir, s.id);
    expect(m.name).toBe('one two three four five');
    expect(m.name_source).toBe('auto');
    // manual rename wins
    await post(srv.baseURL, `/api/sessions/${s.id}/rename`, { name: 'my manual name' });
    expect(meta(srv.vaultDir, s.id).name_source).toBe('manual');
    // a subsequent AGENT rename is a no-op over manual
    await post(srv.baseURL, `/api/sessions/${s.id}/rename`, { name: 'agent override attempt', source: 'agent' });
    m = meta(srv.vaultDir, s.id);
    expect(m.name).toBe('my manual name');
    expect(m.name_source).toBe('manual');
  } finally { await srv.stop(); }
});

test('rename tool maps to POST /rename with source:agent', () => {
  const { toRequest } = require('../../mcp/tower-mcp');
  const req = toRequest('rename', { name: 'fix the proxy' }, { TOWER_SESSION: 'abc', TOWER_NOTIFY_URL: 'http://x' });
  expect(req).toMatchObject({ method: 'POST', url: 'http://x/api/sessions/abc/rename', body: { name: 'fix the proxy', source: 'agent' } });
});

test('rename-with-ai: unlocks a manual name to auto and injects /rename into the PTY', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    await post(srv.baseURL, `/api/sessions/${s.id}/rename`, { name: 'manual name' });   // manual lock
    const ws = connect(srv.wsURL);
    await ws.open();
    ws.send({ type: 'attach', sessionId: s.id });
    const r = await post(srv.baseURL, `/api/sessions/${s.id}/rename-with-ai`, {});
    expect(r.status).toBe(200);
    await ws.waitForOutput(s.id, '/tower-rename');                    // cat echoed the injected command
    expect(meta(srv.vaultDir, s.id).name_source).toBe('auto'); // unlocked
    await ws.close();
  } finally { await srv.stop(); }
});
