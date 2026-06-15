// Task 4 foundation: enriched registry + TOWER_* env + meta.json + resume +
// status/transcript bus + first-Stop naming heuristic. Verified through the real
// REST + WS path (no unit tests). Each test boots its own server so the default
// session label "Unfiled · S1" is deterministic.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server');
const { connect } = require('../helpers/ws');

const CWD = process.cwd();
const FIXTURE = path.join(__dirname, '..', 'fixtures', 'transcript-login.jsonl');

async function post(baseURL, p, body) {
  const res = await fetch(`${baseURL}${p}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function newSession(baseURL, cmd, extra) {
  const r = await post(baseURL, '/api/sessions', { path: CWD, cmd, ...(extra || {}) });
  expect(r.status).toBe(201);
  return r.json;
}
// flat, scope-as-data: a session's meta lives at sessions/<id>/meta.json (no nesting).
function metaFile(srv, s) {
  return path.join(srv.vaultDir, 'sessions', s.id, 'meta.json');
}
const readMeta = (srv, s) => JSON.parse(fs.readFileSync(metaFile(srv, s), 'utf8'));

test('1: TOWER_* env injected; TOWER_SESSION === registry id', async () => {
  const srv = await startServer();
  try {
    const cmd = 'bash -c "echo $TOWER_SESSION/$TOWER_PROJECT/$TOWER_FEATURE; printenv TOWER_NOTIFY_URL; exec cat"';
    const s = await newSession(srv.baseURL, cmd);
    const c = connect(srv.wsURL); await c.open();
    c.send({ type: 'attach', sessionId: s.id });
    const text = await c.waitForOutput(s.id, `http://127.0.0.1:${srv.port}`);
    // TOWER_FEATURE is the fid ('unfiled'); TOWER_PROJECT is the pseg.
    expect(text).toContain(`${s.id}/${s.project}/unfiled`);
    expect(text).toContain(`http://127.0.0.1:${srv.port}`);
    await c.close();
  } finally { await srv.stop(); }
});

test('2: meta.json has the verbatim §4 shape and default name', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, 'cat');
    const meta = readMeta(srv, s);
    expect(meta.id).toBe(s.id);
    expect(meta.name).toBe('unfiled-1'); // default <feature-slug>-<n>
    expect(meta.name_source).toBe('default');
    expect(meta).toMatchObject({
      status: 'new', cost: null, transcriptId: null,
      tags: [], added_dirs: [], shareMemory: false, cwd: CWD,
      slug: 'unfiled-1', feature: 'unfiled', project: s.project, archived: false,
    });
    expect(meta.memCursor).toEqual({});
    expect(typeof meta.created).toBe('number'); // flat shape uses `created`, not `createdAt`
  } finally { await srv.stop(); }
});

test('3: rename broadcasts `renamed` and sets name_source=manual', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, 'cat');
    const c = connect(srv.wsURL); await c.open();
    c.send({ type: 'attach', sessionId: s.id });
    await post(srv.baseURL, `/api/sessions/${s.id}/rename`, { name: 'My Sess' });
    const msg = await c.waitFor((m) => m.type === 'renamed' && m.sessionId === s.id);
    expect(msg.name).toBe('My Sess');
    expect(readMeta(srv, s).name_source).toBe('manual');
    await c.close();
  } finally { await srv.stop(); }
});

test('4: resume re-subscribes with NO buffer replay (resume ≠ attach)', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, 'cat');
    const c1 = connect(srv.wsURL); await c1.open();
    c1.send({ type: 'attach', sessionId: s.id });
    c1.send({ type: 'input', sessionId: s.id, data: 'OLD-MARKER-7\n' });
    await c1.waitForOutput(s.id, 'OLD-MARKER-7');
    await c1.close();

    const c2 = connect(srv.wsURL); await c2.open();
    c2.send({ type: 'resume', sessionId: s.id });
    c2.send({ type: 'input', sessionId: s.id, data: 'NEW-LINE-8\n' });
    await c2.waitForOutput(s.id, 'NEW-LINE-8');     // live output still flows
    expect(c2.outputText(s.id)).not.toContain('OLD-MARKER-7'); // but no replay of scrollback
    await c2.close();
  } finally { await srv.stop(); }
});

test('5: transcript bus maps transcriptId and keeps the same session id', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, 'cat');
    const before = await (await fetch(`${srv.baseURL}/api/sessions`)).json();
    const r = await post(srv.baseURL, `/api/sessions/${s.id}/transcript`, { transcriptId: 't1', source: 'resume' });
    expect(r.json.sessionId).toBe(s.id);
    expect(readMeta(srv, s).transcriptId).toBe('t1');
    const after = await (await fetch(`${srv.baseURL}/api/sessions`)).json();
    expect(after.length).toBe(before.length); // no new PTY spawned
  } finally { await srv.stop(); }
});

test('6: first-prompt naming (§2c-a): default → auto, and never overwrites a manual name', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, 'cat');
    expect(readMeta(srv, s).name_source).toBe('default');
    // point the session at a fixture transcript (absolute path is accepted directly)
    await post(srv.baseURL, `/api/sessions/${s.id}/transcript`, { transcriptId: FIXTURE, source: 'startup' });
    // first UserPromptSubmit -> immediate auto name from the first user prompt (§2c-a:
    // naming moved from the first Stop to the first /prompt so a label appears right away).
    await post(srv.baseURL, `/api/sessions/${s.id}/prompt`, {});
    let meta = readMeta(srv, s);
    expect(meta.name_source).toBe('auto');
    expect(meta.name).toBe('fix the login redirect bug');
    // manual rename wins; a later prompt must NOT overwrite it (one-shot + manual guard)
    await post(srv.baseURL, `/api/sessions/${s.id}/rename`, { name: 'Mine' });
    await post(srv.baseURL, `/api/sessions/${s.id}/prompt`, {});
    meta = readMeta(srv, s);
    expect(meta.name).toBe('Mine');
    expect(meta.name_source).toBe('manual');
  } finally { await srv.stop(); }
});
