// Phase 1 — session lifecycle & restore (§20). Sessions rehydrate from web.json as
// DORMANT rows after a restart (thin/absent transcript NO LONGER dropped); resume is
// focus-or-spawn (no cascade/duplicate); boot spawns no PTYs; adopt a raw transcript.
// Pure REST (cat CMD + a keep-alive resume cmd); no live claude.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('../helpers/server');

const CWD = process.cwd();
const REPO_PSEG = path.basename(CWD);
// resume spawns `${TOWER_RESUME_CMD} <arg>`; this keeps a live PTY in tests (the arg
// lands in $0, `exec cat` keeps stdin open) instead of invoking a real `claude`.
const RESUME_CMD = 'bash -c "exec cat" --';

async function api(b, m, p, body) {
  const res = await fetch(`${b}${p}`, { method: m, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const post = (b, p, body) => api(b, 'POST', p, body || {});
const getSessions = async (b) => (await api(b, 'GET', '/api/sessions')).json;
async function newSession(b, extra) {
  const r = await post(b, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) });
  expect(r.status).toBe(201);
  return r.json;
}

// An explicit vault dir shared across a restart — the no-arg startServer() auto-creates
// a vault that stop() DELETES, which would wipe the dormant state we want to restore.
function sharedVault() { return fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-shared-')); }

test('9: a session rehydrates DORMANT after restart — never dropped for a thin transcript', async () => {
  const v = sharedVault();
  const srv = await startServer({ vaultDir: v });
  const s = await newSession(srv.baseURL);
  expect(s.transcriptId).toBeNull(); // thin/absent transcript
  await srv.stop(); // PTY dies with the server

  const srv2 = await startServer({ vaultDir: v });
  try {
    const list = await getSessions(srv2.baseURL);
    const row = list.find((x) => x.id === s.id);
    expect(row).toBeTruthy();               // NOT dropped despite no transcript
    expect(row.running).toBe(false);
    expect(row.status).toBe('inactive');    // dormant (clean rehydrate, §2a)
    expect(row.feature).toBe('unfiled');
    expect(row.project).toBe(REPO_PSEG);
  } finally { await srv2.stop(); fs.rmSync(v, { recursive: true, force: true }); }
});

test('10: resume is focus-or-spawn — a DORMANT resume reuses the same id, no duplicate (#1)', async () => {
  const v = sharedVault();
  const srv = await startServer({ vaultDir: v });
  const s = await newSession(srv.baseURL);
  await srv.stop();

  const srv2 = await startServer({ vaultDir: v, env: { TOWER_RESUME_CMD: RESUME_CMD } });
  try {
    // dormant present before resume
    expect((await getSessions(srv2.baseURL)).filter((x) => x.id === s.id).length).toBe(1);

    const r = await post(srv2.baseURL, `/api/sessions/${s.id}/resume`, {});
    expect(r.status).toBe(201);
    expect(r.json.resumed).toBe('spawn');
    const newId = r.json.id;
    expect(newId).toBe(s.id); // SAME id — a dormant resume rehydrates in place (Artifacts v2 #1)

    const after = await getSessions(srv2.baseURL);
    expect(after.filter((x) => !x.reserved).length).toBe(1);      // exactly one (no cascade, no duplicate)
    expect(after.find((x) => x.id === s.id).running).toBe(true);  // the SAME row, now live

    // focus path: bind a transcript to the live session, resume that transcript → focus (200)
    await post(srv2.baseURL, `/api/sessions/${newId}/transcript`, { transcriptId: 't-focus', source: 'startup' });
    const focus = await post(srv2.baseURL, `/api/sessions/${newId}/resume`, { transcriptId: 't-focus' });
    expect(focus.status).toBe(200);
    expect(focus.json.resumed).toBe('focus');
    expect((await getSessions(srv2.baseURL)).filter((x) => !x.reserved).length).toBe(1); // still one
  } finally { await srv2.stop(); fs.rmSync(v, { recursive: true, force: true }); }
});

test('11: boot spawns no PTYs — dormant sessions only, zero live until resume', async () => {
  const v = sharedVault();
  const srv = await startServer({ vaultDir: v });
  await newSession(srv.baseURL);
  await newSession(srv.baseURL);
  await srv.stop();

  const srv2 = await startServer({ vaultDir: v });
  try {
    const list = await getSessions(srv2.baseURL);
    expect(list.length).toBe(2);
    expect(list.every((x) => x.running === false)).toBe(true); // no PTYs at boot
  } finally { await srv2.stop(); fs.rmSync(v, { recursive: true, force: true }); }
});

test('12: adopt a raw transcript (§20b) — list + adopt into a feature, dormant until opened', async () => {
  // redirect HOME so ~/.claude/projects is hermetic
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-home-'));
  const encoded = CWD.replace(/\//g, '-');
  const projDir = path.join(HOME, '.claude', 'projects', encoded);
  fs.mkdirSync(projDir, { recursive: true });
  const tid = path.join(projDir, 'abc-uuid.jsonl');
  fs.writeFileSync(tid, JSON.stringify({ type: 'user', message: { role: 'user', content: 'fix the bug' } }) + '\n');

  const srv = await startServer({ env: { HOME } });
  try {
    await newSession(srv.baseURL); // registers REPO_PSEG → CWD in web.json.projects
    await post(srv.baseURL, '/api/features', { name: 'Adopted' });

    const listed = await api(srv.baseURL, 'GET', `/api/projects/${REPO_PSEG}/transcripts`);
    expect(listed.status).toBe(200);
    const t = listed.json.transcripts.find((x) => x.transcriptId === tid);
    expect(t).toBeTruthy();
    expect(t.firstPrompt).toContain('fix the bug');
    expect(t.alreadyTower).toBe(false);

    const adopted = await post(srv.baseURL, '/api/sessions/adopt', { feature: 'Adopted', project: REPO_PSEG, transcriptId: tid, cwd: CWD });
    expect(adopted.status).toBe(201);
    expect(adopted.json.transcriptId).toBe(tid);
    expect(adopted.json.status).toBe('inactive'); // dormant until opened (§2a)
    expect(adopted.json.feature).toBe('adopted');

    // now it appears in the session list (dormant) and the transcript reads alreadyTower
    expect((await getSessions(srv.baseURL)).find((x) => x.id === adopted.json.id)).toBeTruthy();
    const relisted = await api(srv.baseURL, 'GET', `/api/projects/${REPO_PSEG}/transcripts`);
    expect(relisted.json.transcripts.find((x) => x.transcriptId === tid).alreadyTower).toBe(true);
  } finally { await srv.stop(); fs.rmSync(HOME, { recursive: true, force: true }); }
});
