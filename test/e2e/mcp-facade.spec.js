// Plan 2 Task 8: the Fleet MCP facade. We do NOT spawn a real claude. We assert
// (a) the pure arg->REST mapping, and (b) the facade's callRest round-trips against
// a live server: remember -> note written + session digest rebuilt; recall returns
// the scoped note; remember at project scope lands at project scope.
const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'superseded by Phase-2 memory specs (flat model; session scope removed)'));
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server');
const mcp = require('../../mcp/fleet-mcp.js');

const CWD = process.cwd();
async function newSession(baseURL, extra) {
  const res = await fetch(`${baseURL}/api/sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: CWD, cmd: 'cat', ...(extra || {}) }),
  });
  expect(res.status).toBe(201);
  return res.json();
}

test('facade arg->REST mapping is correct for all four tools', () => {
  const env = { FLEET_SESSION: 'sid', FLEET_NOTIFY_URL: 'http://127.0.0.1:1' };
  expect(mcp.TOOLS.map((t) => t.name).sort()).toEqual(['list_siblings', 'propose_preference', 'recall', 'remember']);
  expect(mcp.toRequest('remember', { scope: 'session', text: 'x' }, env))
    .toEqual({ method: 'POST', url: 'http://127.0.0.1:1/api/memory', body: { sessionId: 'sid', scope: 'session', text: 'x', createdBy: 'agent' } });
  expect(mcp.toRequest('recall', { scope: 'feature', query: 'q' }, env).url)
    .toBe('http://127.0.0.1:1/api/memory/feature?sessionId=sid&query=q');
  expect(mcp.toRequest('propose_preference', { text: 'p' }, env).url).toBe('http://127.0.0.1:1/api/preferences/proposed');
  expect(mcp.toRequest('list_siblings', {}, env).url).toBe('http://127.0.0.1:1/api/sessions/sid/siblings');
  expect(() => mcp.toRequest('remember', { scope: 'session', text: 'x' }, {})).toThrow(/FLEET_NOTIFY_URL/);
});

test('facade callRest: remember (session) writes a note + rebuilds the digest; recall returns it', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    const env = { FLEET_SESSION: s.id, FLEET_NOTIFY_URL: srv.baseURL };

    const r = await mcp.callRest('remember', { scope: 'session', text: 'DB migrations must run before deploy' }, env);
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    expect(r.json.scope).toBe('session');
    const noteAbs = path.join(srv.vaultDir, r.json.notePath);
    expect(fs.existsSync(noteAbs)).toBe(true);
    const sessDir = path.dirname(path.dirname(noteAbs));
    expect(fs.readFileSync(path.join(sessDir, 'digest.md'), 'utf8')).toContain('DB migrations must run before deploy');

    const rec = await mcp.callRest('recall', { scope: 'session', query: 'migrations' }, env);
    expect(rec.status).toBe(200);
    expect(rec.json.notes.some((n) => /migrations/i.test(n.summary || n.title || n.snippet))).toBe(true);
  } finally { await srv.stop(); }
});

test('facade callRest: remember at project scope lands at project scope', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    const env = { FLEET_SESSION: s.id, FLEET_NOTIFY_URL: srv.baseURL };
    const r = await mcp.callRest('remember', { scope: 'project', text: 'We standardized on UTC everywhere' }, env);
    expect(r.status).toBe(200);
    expect(r.json.notePath).toBe(`projects/${s.project}/memory/${path.basename(r.json.notePath)}`);
    expect(r.json.notePath).not.toContain('features/');
  } finally { await srv.stop(); }
});
