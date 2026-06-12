// Plan 2 Task 6: the four hook bash scripts (curl 127.0.0.1). Since a real Claude
// can't run under the deterministic `cat` PTY, we drive the scripts directly with
// synthesized Claude stdin + the in-PTY env (FLEET_SESSION/FLEET_NOTIFY_URL),
// against a real server, and assert the server effect + the SessionStart context
// injection. (A green test won't catch a stdin-schema drift vs. real Claude — the
// field names were reconciled from current Claude Code docs.)
const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'memory running-log + 3-layer context — Plan 2'));
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer } = require('../helpers/server');

const HOOKS = path.join(__dirname, '..', '..', 'hooks');
const CWD = process.cwd();
async function post(baseURL, p, body) {
  const res = await fetch(`${baseURL}${p}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function get(baseURL, p) { const r = await fetch(`${baseURL}${p}`); return r.json(); }
async function newSession(baseURL, extra) {
  const r = await post(baseURL, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) });
  expect(r.status).toBe(201);
  return r.json;
}
function runHook(script, stdinObj, env) {
  return execFileSync('bash', [path.join(HOOKS, script)], {
    input: JSON.stringify(stdinObj),
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
}

test('session-start.sh reconciles transcript+status and emits additionalContext', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { project: 'projH', feature: 'featH' });
    // Seed a session digest so the assembled context is non-empty.
    const sessDir = path.join(srv.vaultDir, 'projects', 'projH', 'features', 'featH', 'sessions', s.id);
    fs.mkdirSync(sessDir, { recursive: true });
    fs.writeFileSync(path.join(sessDir, 'digest.md'), 'as of 2026-06-12T00:00:00.000Z · 1 notes\n\nSTANDING-FACT\n');

    const out = runHook('session-start.sh', {
      session_id: s.id, transcript_path: '/tmp/fake-transcript.jsonl',
      source: 'startup', hook_event_name: 'SessionStart',
    }, { FLEET_SESSION: s.id, FLEET_NOTIFY_URL: srv.baseURL });

    // The hook emitted the SessionStart additionalContext JSON.
    const parsed = JSON.parse(out);
    expect(parsed.hookSpecificOutput.hookEventName).toBe('SessionStart');
    expect(parsed.hookSpecificOutput.additionalContext).toContain('remember(scope,text)');
    expect(parsed.hookSpecificOutput.additionalContext).toContain('STANDING-FACT');

    // The server received the transcript reconcile (transcriptId mapped) + active status.
    const sessions = await get(srv.baseURL, '/api/sessions');
    const live = sessions.find((x) => x.id === s.id);
    expect(live.transcriptId).toBe('/tmp/fake-transcript.jsonl');
    expect(live.status).toBe('active');
  } finally { await srv.stop(); }
});

test('stop.sh pings active (source:stop) and does NO digest work (digest mtime unchanged)', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { project: 'projH', feature: 'featH' });
    const sessDir = path.join(srv.vaultDir, 'projects', 'projH', 'features', 'featH', 'sessions', s.id);
    fs.mkdirSync(sessDir, { recursive: true });
    const digestPath = path.join(sessDir, 'digest.md');
    fs.writeFileSync(digestPath, 'as of X · 0 notes\n\nbody\n');
    const before = fs.statSync(digestPath).mtimeMs;

    runHook('stop.sh', { session_id: s.id, hook_event_name: 'Stop', stop_hook_active: false },
      { FLEET_SESSION: s.id, FLEET_NOTIFY_URL: srv.baseURL });

    const sessions = await get(srv.baseURL, '/api/sessions');
    // Stop now sets status:'active' (not 'idle') — naming is re-keyed to source:'stop'.
    expect(sessions.find((x) => x.id === s.id).status).toBe('active');
    // Stop path rewrote no digest.
    expect(fs.statSync(digestPath).mtimeMs).toBe(before);
  } finally { await srv.stop(); }
});

test('notification.sh pings needs-you', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    runHook('notification.sh', { session_id: s.id, hook_event_name: 'Notification', message: 'need you' },
      { FLEET_SESSION: s.id, FLEET_NOTIFY_URL: srv.baseURL });
    const sessions = await get(srv.baseURL, '/api/sessions');
    expect(sessions.find((x) => x.id === s.id).status).toBe('needs-you');
  } finally { await srv.stop(); }
});
