// The Fleet MCP facade (mcp/fleet-mcp.js) — a THIN arg->REST mapper, rewritten for the
// FLAT scope-as-data model (the `session` memory scope was removed; the remember enum is
// now feature/project). We do NOT spawn a real claude. We assert (a) the pure arg->REST
// mapping, and (b) callRest round-trips against a live server: remember(feature) writes a
// flat note + rebuilds the feature digest; recall returns it; remember(project) lands at
// project scope.
const { test, expect } = require('@playwright/test');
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

test('facade arg->REST mapping is correct for all tools (flat scopes)', () => {
  const env = { FLEET_SESSION: 'sid', FLEET_NOTIFY_URL: 'http://127.0.0.1:1' };
  expect(mcp.TOOLS.map((t) => t.name).sort()).toEqual(['list_siblings', 'open_picker', 'propose_preference', 'recall', 'remember', 'rename']);
  // remember's write enum is feature/project (no session) — verify the mapping shape.
  expect(mcp.toRequest('remember', { scope: 'feature', text: 'x' }, env))
    .toEqual({ method: 'POST', url: 'http://127.0.0.1:1/api/memory', body: { sessionId: 'sid', scope: 'feature', text: 'x', createdBy: 'agent' } });
  expect(mcp.toRequest('recall', { scope: 'feature', query: 'q' }, env).url)
    .toBe('http://127.0.0.1:1/api/memory/feature?sessionId=sid&query=q');
  expect(mcp.toRequest('propose_preference', { text: 'p' }, env).url).toBe('http://127.0.0.1:1/api/preferences/proposed');
  expect(mcp.toRequest('list_siblings', {}, env).url).toBe('http://127.0.0.1:1/api/sessions/sid/siblings');
  expect(() => mcp.toRequest('remember', { scope: 'feature', text: 'x' }, {})).toThrow(/FLEET_NOTIFY_URL/);
  // The remember tool advertises only feature/project (session removed).
  const remember = mcp.TOOLS.find((t) => t.name === 'remember');
  expect(remember.inputSchema.properties.scope.enum).toEqual(['feature', 'project']);
});

test('facade callRest: remember (feature) writes a flat note + rebuilds the feature digest; recall returns it', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const env = { FLEET_SESSION: s.id, FLEET_NOTIFY_URL: srv.baseURL };

    const r = await mcp.callRest('remember', { scope: 'feature', text: 'DB migrations must run before deploy' }, env);
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    expect(r.json.scope).toBe('feature');
    // Flat note home: memory/feature/<fid>/<id>.md
    const noteAbs = path.join(srv.vaultDir, r.json.notePath);
    expect(fs.existsSync(noteAbs)).toBe(true);
    expect(r.json.notePath).toBe(`memory/feature/${s.feature}/${path.basename(noteAbs)}`);
    // Feature digest is co-located with feature meta: features/<fid>/digest.md
    const digest = fs.readFileSync(path.join(srv.vaultDir, 'features', s.feature, 'digest.md'), 'utf8');
    expect(digest).toContain('DB migrations must run before deploy');

    const rec = await mcp.callRest('recall', { scope: 'feature', query: 'migrations' }, env);
    expect(rec.status).toBe(200);
    expect(rec.json.notes.some((n) => /migrations/i.test(n.summary || n.title || n.snippet))).toBe(true);
  } finally { await srv.stop(); }
});

test('facade callRest: remember at project scope lands at project scope (flat)', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const env = { FLEET_SESSION: s.id, FLEET_NOTIFY_URL: srv.baseURL };
    const r = await mcp.callRest('remember', { scope: 'project', text: 'We standardized on UTC everywhere' }, env);
    expect(r.status).toBe(200);
    expect(r.json.scope).toBe('project');
    expect(r.json.notePath).toBe(`memory/project/${s.project}/${path.basename(r.json.notePath)}`);
    expect(r.json.notePath).not.toContain('features/');
  } finally { await srv.stop(); }
});
