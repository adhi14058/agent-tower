const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('../helpers/server');
const { connect, sleep } = require('../helpers/ws');
const CWD = process.cwd();
async function post(b, p, body) { const r = await fetch(`${b}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, json: await r.json().catch(() => null) }; }
async function newSession(b, extra) { const r = await post(b, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) }); expect(r.status).toBe(201); return r.json; }

test('command system: a user (claude) session spawns with --plugin-dir fleet-user', async () => {
  // fake `claude` that echoes its argv then behaves like cat
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fakebin-'));
  fs.writeFileSync(path.join(bin, 'claude'), '#!/usr/bin/env bash\necho "ARGV:$@"\ncat\n');
  fs.chmodSync(path.join(bin, 'claude'), 0o755);
  const srv = await startServer({ env: { PATH: `${bin}:${process.env.PATH}` } });
  try {
    const s = await newSession(srv.baseURL, { cmd: 'claude', feature: 'Auth' });
    const c = connect(srv.wsURL); await c.open();
    c.send({ type: 'attach', sessionId: s.id });
    const text = await c.waitForOutput(s.id, 'ARGV:', 5000);
    expect(text).toContain('--plugin-dir');
    expect(text).toMatch(/skills[/\\]fleet-user/);
    await c.close();
  } finally { await srv.stop(); fs.rmSync(bin, { recursive: true, force: true }); }
});

test('command system: POST /api/ui/open-picker broadcasts an open_picker frame to all sockets', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const c = connect(srv.wsURL); await c.open();
    c.send({ type: 'attach', sessionId: s.id });
    // Wait for the attach to settle before posting open-picker
    await sleep(200);
    const r = await post(srv.baseURL, '/api/ui/open-picker', { sessionId: s.id, kind: 'vault' });
    expect(r.status).toBe(200);
    const frame = await c.waitFor((m) => m.type === 'open_picker', 3000);
    expect(frame).toMatchObject({ type: 'open_picker', kind: 'vault', sessionId: s.id });
    await c.close();
  } finally { await srv.stop(); }
});
