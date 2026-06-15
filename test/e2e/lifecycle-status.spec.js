// P3 §2 — session lifecycle & status model acceptance (the six-state model, resume
// parity, the state-gated manual override, crash→error vs clean→inactive, and durable
// live-server ports). Pure REST + ws (deterministic CMDs; no live claude).
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('../helpers/server');
const { connect, sleep } = require('../helpers/ws');

const CWD = process.cwd();

async function api(b, m, p, body) {
  const res = await fetch(`${b}${p}`, {
    method: m, headers: { 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const post = (b, p, body) => api(b, 'POST', p, body || {});
const getSessions = async (b) => (await api(b, 'GET', '/api/sessions')).json;
const rowOf = async (b, id) => (await getSessions(b)).find((x) => x.id === id);
const statusOf = async (b, id) => (await rowOf(b, id))?.status;
async function newSession(b, cmd, extra) {
  const r = await post(b, '/api/sessions', { path: CWD, cmd: cmd || 'cat', ...(extra || {}) });
  expect(r.status).toBe(201);
  return r.json;
}
function sharedVault() { return fs.mkdtempSync(path.join(os.tmpdir(), 'tower-life-')); }

// ── §2b resume-flag parity ─────────────────────────────────────────────────────
// With a deterministic CMD and NO TOWER_RESUME_CMD, the resume argv must equal the
// fresh-spawn base plus `--resume <tid>` — derived, never a hardcoded flag list. A
// non-`claude` base also bypasses withTowerConfig + the add-dir loop, so the cmd string
// fully determines argv and a string compare is valid.
test('§2b: resume base = fresh-spawn base + --resume <tid> (no TOWER_RESUME_CMD)', async () => {
  const v = sharedVault();
  const CMD = 'bash -c "exec cat" --foo --bar';
  const srv1 = await startServer({ vaultDir: v, cmd: CMD });
  const s = await newSession(srv1.baseURL, CMD);
  expect(s.cmd).toBe(CMD);                          // the fresh-spawn base
  // Bind a transcript so resume actually appends --resume (a thin transcript would respawn
  // fresh with no --resume — testing nothing).
  await post(srv1.baseURL, `/api/sessions/${s.id}/transcript`, { transcriptId: '/x/y.jsonl', source: 'startup' });
  await srv1.stop();

  // Restart on the SAME vault (dormant) → resume. CMD is the server default (= the spawn base).
  const srv2 = await startServer({ vaultDir: v, cmd: CMD });
  try {
    const r = await post(srv2.baseURL, `/api/sessions/${s.id}/resume`, {});
    expect(r.status).toBe(201);
    expect(r.json.resumed).toBe('spawn');
    // derived: the original base + `--resume <tid-basename>` (no flag drift).
    expect(r.json.cmd).toBe(`${CMD} --resume y`);
  } finally { await srv2.stop(); fs.rmSync(v, { recursive: true, force: true }); }
});

// ── §2a status transitions ─────────────────────────────────────────────────────
test('§2a: spawn→new, /prompt→working, stop→needs-you', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    expect(s.status).toBe('new');                                  // spawn → new

    await post(srv.baseURL, `/api/sessions/${s.id}/prompt`, {});
    expect(await statusOf(srv.baseURL, s.id)).toBe('working');     // first prompt → working

    await post(srv.baseURL, `/api/sessions/${s.id}/status`, { source: 'stop' });
    expect(await statusOf(srv.baseURL, s.id)).toBe('needs-you');   // stop → needs-you
  } finally { await srv.stop(); }
});

// ── §2e manual override (state-gated + the working lock) ─────────────────────────
test('§2e: override is state-gated; 409 while working; clears on next prompt', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);                       // new

    // new → idle ("mark seen") is allowed.
    let r = await post(srv.baseURL, `/api/sessions/${s.id}/status-override`, { status: 'idle' });
    expect(r.status).toBe(200);
    expect(await statusOf(srv.baseURL, s.id)).toBe('idle');

    // idle → needs-you ("flag for me") is allowed.
    r = await post(srv.baseURL, `/api/sessions/${s.id}/status-override`, { status: 'needs-you' });
    expect(r.status).toBe(200);
    expect(await statusOf(srv.baseURL, s.id)).toBe('needs-you');

    // needs-you → idle ("mark handled") is allowed; needs-you → new is NOT (400).
    expect((await post(srv.baseURL, `/api/sessions/${s.id}/status-override`, { status: 'new' })).status).toBe(400);
    r = await post(srv.baseURL, `/api/sessions/${s.id}/status-override`, { status: 'idle' });
    expect(r.status).toBe(200);

    // working is locked: a prompt enters working, then any override is rejected 409.
    await post(srv.baseURL, `/api/sessions/${s.id}/prompt`, {});
    expect(await statusOf(srv.baseURL, s.id)).toBe('working');
    expect((await post(srv.baseURL, `/api/sessions/${s.id}/status-override`, { status: 'idle' })).status).toBe(409);
    expect(await statusOf(srv.baseURL, s.id)).toBe('working');     // unchanged

    // A real signal (stop) clears a sticky override and wins.
    await post(srv.baseURL, `/api/sessions/${s.id}/status-override`, { status: 'idle' }); // (still 409 while working)
    await post(srv.baseURL, `/api/sessions/${s.id}/status`, { source: 'stop' });
    expect(await statusOf(srv.baseURL, s.id)).toBe('needs-you');
    const row = await rowOf(srv.baseURL, s.id);
    expect(row.statusOverride).toBeNull();                         // override cleared by the signal
  } finally { await srv.stop(); }
});

// ── §2a/§2e crash→error vs clean→inactive (from the PTY exit code) ───────────────
test('§2a: non-clean exit → dormant error; clean exit → dormant inactive', async () => {
  const srv = await startServer();
  try {
    // A crash: the PTY exits with code 1 → the dormant row is `error` (sticky).
    const crash = await newSession(srv.baseURL, 'bash -c "exit 1"');
    await expect.poll(() => statusOf(srv.baseURL, crash.id),
      { timeout: 5000, intervals: [100, 100, 200] }).toBe('error');
    expect((await rowOf(srv.baseURL, crash.id)).running).toBe(false);

    // A clean exit: code 0 → the dormant row is `inactive`.
    const clean = await newSession(srv.baseURL, 'bash -c "exit 0"');
    await expect.poll(() => statusOf(srv.baseURL, clean.id),
      { timeout: 5000, intervals: [100, 100, 200] }).toBe('inactive');

    // error → inactive via the Dismiss route (acknowledge the crash).
    const d = await post(srv.baseURL, `/api/sessions/${crash.id}/dismiss`, {});
    expect(d.status).toBe(200);
    expect(await statusOf(srv.baseURL, crash.id)).toBe('inactive');
  } finally { await srv.stop(); }
});

// ── §4e durable live ports ──────────────────────────────────────────────────────
test('§4e: a URL split across two writes is detected once; livePorts is durable', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    const c = connect(srv.wsURL);
    await c.open();
    c.send({ type: 'attach', sessionId: s.id });
    // Feed the URL in TWO chunks, split right at the colon so NEITHER half alone forms a
    // valid `:port` — only the joined buffer does. The per-chunk scan would miss it; the
    // sliding-tail scan over the accumulated buffer catches it.
    c.send({ type: 'input', sessionId: s.id, data: 'serving http://localhost' });
    await sleep(120);
    c.send({ type: 'input', sessionId: s.id, data: ':4321/ ready\n' });

    const frame = await c.waitFor((m) => m.type === 'port-detected' && m.sessionId === s.id && m.port === 4321);
    expect(frame.url).toBe('http://localhost:4321');
    // Exactly one frame (de-duped per port).
    await sleep(300);
    expect(c.messages.filter((m) => m.type === 'port-detected').length).toBe(1);

    // Durable: livePorts surfaces in summarize() (so the chip re-appears on reload/attach).
    expect((await rowOf(srv.baseURL, s.id)).livePorts).toContain(4321);
    await c.close();
  } finally { await srv.stop(); }
});

// ── §5c star backend (durable across a restart; the UI is P11) ───────────────────
test('§5c: POST /star sets meta.starred, surfaces in summarize, survives a restart', async () => {
  const v = sharedVault();
  const srv1 = await startServer({ vaultDir: v });
  const s = await newSession(srv1.baseURL);
  expect(s.starred).toBe(false);                                    // default off

  const r = await post(srv1.baseURL, `/api/sessions/${s.id}/star`, { value: true });
  expect(r.status).toBe(200);
  expect(r.json.starred).toBe(true);
  expect((await rowOf(srv1.baseURL, s.id)).starred).toBe(true);     // surfaces in summarize()
  await srv1.stop();

  const srv2 = await startServer({ vaultDir: v });
  try {
    expect((await rowOf(srv2.baseURL, s.id)).starred).toBe(true);   // durable on the dormant row
  } finally { await srv2.stop(); fs.rmSync(v, { recursive: true, force: true }); }
});

// ── §4e durable ports survive a restart (rehydrated dormant row) ─────────────────
test('§4e: a detected port survives a restart (persisted on the dormant row)', async () => {
  const v = sharedVault();
  const srv1 = await startServer({ vaultDir: v });
  const s = await newSession(srv1.baseURL);
  const c = connect(srv1.wsURL);
  await c.open();
  c.send({ type: 'attach', sessionId: s.id });
  c.send({ type: 'input', sessionId: s.id, data: 'Local: http://0.0.0.0:8088/\n' }); // 0.0.0.0 matched too
  await c.waitFor((m) => m.type === 'port-detected' && m.port === 8088);
  await c.close();
  await srv1.stop();

  const srv2 = await startServer({ vaultDir: v });
  try {
    expect((await rowOf(srv2.baseURL, s.id)).livePorts).toContain(8088);
  } finally { await srv2.stop(); fs.rmSync(v, { recursive: true, force: true }); }
});
