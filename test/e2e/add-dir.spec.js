const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('../helpers/server');
const { connect } = require('../helpers/ws');
const CWD = process.cwd();
async function post(b, p, body) { const r = await fetch(`${b}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, json: await r.json().catch(() => null) }; }
async function newSession(b, extra) { const r = await post(b, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) }); expect(r.status).toBe(201); return r.json; }
function fakeClaudeBin() { const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fakebin-')); fs.writeFileSync(path.join(bin, 'claude'), '#!/usr/bin/env bash\necho "ARGV:$@"\ncat\n'); fs.chmodSync(path.join(bin, 'claude'), 0o755); return bin; }

test('spawn: a session with added_dirs spawns claude with --add-dir for each (minus cwd)', async () => {
  const bin = fakeClaudeBin();
  const srv = await startServer({ env: { PATH: `${bin}:${process.env.PATH}` } });
  try {
    const s = await newSession(srv.baseURL, { cmd: 'claude', feature: 'Auth' });
    await post(srv.baseURL, `/api/sessions/${s.id}/add-dir`, { dir: '/tmp/repoX' });
    // restart so the new spawn reads the updated meta.added_dirs
    await post(srv.baseURL, `/api/sessions/${s.id}/restart`, {});
    const ws = await connect(srv.wsURL);
    await ws.open();
    ws.send({ type: 'attach', sessionId: s.id });
    const argv = await ws.waitForOutput(s.id, 'ARGV:');
    expect(argv).toContain('--add-dir');
    expect(argv).toContain('/tmp/repoX');
    expect(argv).not.toContain(`--add-dir ${CWD}`); // cwd excluded
    await ws.close();
  } finally { await srv.stop(); fs.rmSync(bin, { recursive: true, force: true }); }
});

test('feature repos: adding a repo propagates to member sessions (meta + live /add-dir)', async () => {
  const srv = await startServer();   // cat: echoes injected /add-dir back to its output
  try {
    const s = await newSession(srv.baseURL, { feature: 'Billing' });        // running (cat), idle
    const fid = s.feature;
    const ws = await connect(srv.wsURL);
    await ws.open();
    ws.send({ type: 'attach', sessionId: s.id });

    const r = await post(srv.baseURL, `/api/features/${fid}/repos`, { path: '/tmp/billing-shared' });
    expect(r.status).toBe(200);

    // live PTY received the /add-dir (cat echoed it)
    await ws.waitForOutput(s.id, '/add-dir /tmp/billing-shared');
    // meta.added_dirs updated (dormant/new pickup)
    const meta = JSON.parse(fs.readFileSync(path.join(srv.vaultDir, 'sessions', s.id, 'meta.json'), 'utf8'));
    expect(meta.added_dirs).toContain('/tmp/billing-shared');
    // feature now pins the repo
    const fmeta = JSON.parse(fs.readFileSync(path.join(srv.vaultDir, 'features', fid, 'meta.json'), 'utf8'));
    expect(fmeta.pinnedProjects).toEqual(expect.arrayContaining([expect.any(String)]));
    await ws.close();
  } finally { await srv.stop(); }
});

test('add-dir: the per-session endpoint injects /add-dir into a running idle PTY', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const ws = await connect(srv.wsURL);
    await ws.open();
    ws.send({ type: 'attach', sessionId: s.id });
    await post(srv.baseURL, `/api/sessions/${s.id}/add-dir`, { dir: '/tmp/repoY' });
    await ws.waitForOutput(s.id, '/add-dir /tmp/repoY');
    await ws.close();
  } finally { await srv.stop(); }
});
