// Task 8: edge cases — /clear is id-preserving (decoupling makes it harmless),
// /resume is focus-or-spawn (§9). Verified through the real REST path.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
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
const listSessions = (baseURL) => fetch(`${baseURL}/api/sessions`).then((r) => r.json());
// flat, scope-as-data: session meta lives at sessions/<id>/meta.json.
function metaFile(srv, s) {
  return path.join(srv.vaultDir, 'sessions', s.id, 'meta.json');
}

test('/clear: a new transcript id under source=clear keeps the SAME session + PTY', async () => {
  const srv = await startServer();
  try {
    const s = (await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat' })).json;
    await post(srv.baseURL, `/api/sessions/${s.id}/transcript`, { transcriptId: 't1', source: 'startup' });
    const before = await listSessions(srv.baseURL);
    const r = await post(srv.baseURL, `/api/sessions/${s.id}/transcript`, { transcriptId: 't2', source: 'clear' });
    expect(r.json.sessionId).toBe(s.id);                                   // same Fleet session id
    const meta = JSON.parse(fs.readFileSync(metaFile(srv, s), 'utf8'));
    expect(meta.transcriptId).toBe('t2');                                  // re-mapped, not re-spawned
    const after = await listSessions(srv.baseURL);
    expect(after.length).toBe(before.length);                             // no PTY churn
  } finally { await srv.stop(); }
});

test('/resume focus: a live session for the transcript is returned, no new PTY', async () => {
  const srv = await startServer();
  try {
    const s = (await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat' })).json;
    await post(srv.baseURL, `/api/sessions/${s.id}/transcript`, { transcriptId: 't1', source: 'startup' });
    const before = await listSessions(srv.baseURL);
    const r = await post(srv.baseURL, `/api/sessions/${s.id}/resume`, { transcriptId: 't1' });
    expect(r.json.resumed).toBe('focus');
    expect(r.json.id).toBe(s.id);
    const after = await listSessions(srv.baseURL);
    expect(after.length).toBe(before.length);                             // focused, not spawned
  } finally { await srv.stop(); }
});

test('/resume spawn: an unknown transcript spawns a new session running the resume command', async () => {
  // Substitute a deterministic, long-lived resume base (the trailing id becomes $0
  // and is ignored), so we assert the spawn args without launching a real claude.
  const srv = await startServer({ env: { FLEET_RESUME_CMD: 'bash -c "exec cat"' } });
  try {
    const s = (await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat' })).json;
    const before = await listSessions(srv.baseURL);
    const r = await post(srv.baseURL, `/api/sessions/${s.id}/resume`, { transcriptId: 't-unknown' });
    expect(r.json.resumed).toBe('spawn');
    expect(r.json.cmd).toBe('bash -c "exec cat" t-unknown');              // resume base + resumed id
    expect(r.json.id).not.toBe(s.id);
    const after = await listSessions(srv.baseURL);
    expect(after.length).toBe(before.length + 1);                        // a new PTY was spawned
  } finally { await srv.stop(); }
});
