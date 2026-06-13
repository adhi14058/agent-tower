// Plan 2 Task 5: buildSessionStartContext, exercised through the FROZEN Module 1
// seam (POST /api/sessions/:id/transcript returns `.context`). Seeds digest fixtures
// in the hermetic vault, registers a session matching the scope, and asserts the
// assembled block: standing instruction + present layers w/ freshness stamps, and
// graceful omission of absent feature/project digests + cross-project gating.
const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'superseded by Phase-2 memory specs (flat model; session scope removed)'));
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
async function newSession(baseURL, extra) {
  const r = await post(baseURL, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) });
  expect(r.status).toBe(201);
  return r.json;
}
const stamp = (n) => `as of 2026-06-12T00:00:00.000Z · ${n} notes`;
function seedDigest(absDir, n, body) {
  fs.mkdirSync(absDir, { recursive: true });
  fs.writeFileSync(path.join(absDir, 'digest.md'), `${stamp(n)}\n\n${body}\n`);
}

test('context: present layers stamped; absent feature/project omitted gracefully', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { project: 'projX', feature: 'featY' });
    const sessDir = path.join(srv.vaultDir, 'projects', 'projX', 'features', 'featY', 'sessions', s.id);
    // Seed preferences + session digests ONLY (no feature, no project digest).
    seedDigest(path.join(srv.vaultDir, 'preferences'), 3, 'PREF-DIGEST-BODY');
    seedDigest(sessDir, 1, 'SESSION-DIGEST-BODY');

    const r = await post(srv.baseURL, `/api/sessions/${s.id}/transcript`, { transcriptId: 't1', source: 'startup' });
    const ctx = r.json.context;
    expect(ctx).toBeTruthy();
    // standing capture instruction + precedence preamble.
    expect(ctx).toContain('You have remember(scope,text) and recall(scope,query)');
    expect(ctx).toContain('Precedence: session > feature > project > preferences.');
    // present layers with their freshness stamps.
    expect(ctx).toContain('## preferences');
    expect(ctx).toContain('PREF-DIGEST-BODY');
    expect(ctx).toContain('## session');
    expect(ctx).toContain('SESSION-DIGEST-BODY');
    expect(ctx).toMatch(/## preferences\s+\(as of .+ · 3 notes\)/);
    expect(ctx).toMatch(/## session\s+\(as of .+ · 1 notes\)/);
    // absent layers omitted entirely, no error.
    expect(ctx).not.toContain('## project');
    expect(ctx).not.toContain('## feature');
  } finally { await srv.stop(); }
});

test('context: through the server seam, a default (shareMemory OFF) session leaks no shared layer', async () => {
  const srv = await startServer();
  try {
    // A tracked OTHER project with a digest sitting in the vault.
    seedDigest(path.join(srv.vaultDir, 'projects', 'OtherProj'), 5, 'SHARED-OTHER-DIGEST');
    // Default sessions are shareMemory:false; even with an added dir, no shared layer.
    const off = await newSession(srv.baseURL, { project: 'Main', feature: 'F' });
    await post(srv.baseURL, `/api/sessions/${off.id}/add-dir`, { dir: '/somewhere/OtherProj' });
    const r = await post(srv.baseURL, `/api/sessions/${off.id}/transcript`, { transcriptId: 'a', source: 'startup' });
    expect(typeof r.json.context).toBe('string');
    expect(r.json.context).not.toContain('## shared:');
  } finally { await srv.stop(); }
});

test('context: direct buildSessionStartContext honors shareMemory ON/OFF', () => {
  // Drive the assembler directly against a hermetic vault (no server) so we control
  // session.shareMemory + addedDirs precisely.
  const os = require('os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-'));
  process.env.FLEET_VAULT_DIR = tmp;
  for (const mod of ['paths', 'layout', 'context']) {
    delete require.cache[require.resolve(`../../lib/vault/${mod}`)];
  }
  const { buildSessionStartContext } = require('../../lib/vault/context');

  // Seed an OtherProj digest + the session's own session digest.
  seedDigest(path.join(tmp, 'projects', 'OtherProj'), 5, 'SHARED-OTHER-DIGEST');
  const sessAbs = path.join(tmp, 'projects', 'Main', 'features', 'F', 'sessions', 'sid');
  seedDigest(sessAbs, 1, 'SESSION-BODY');

  const base = { project: 'Main', feature: 'F', session: 'sid', addedDirs: ['/x/OtherProj'] };
  const off = buildSessionStartContext({ ...base, shareMemory: false });
  expect(off).not.toContain('## shared:');
  const on = buildSessionStartContext({ ...base, shareMemory: true });
  expect(on).toContain('## shared: OtherProj');
  expect(on).toContain('SHARED-OTHER-DIGEST');

  fs.rmSync(tmp, { recursive: true, force: true });
  delete process.env.FLEET_VAULT_DIR;
  for (const mod of ['paths', 'layout', 'context']) {
    delete require.cache[require.resolve(`../../lib/vault/${mod}`)];
  }
});
