// The MVP terminal-contract regression net. Runs against the REAL server.js with
// only deterministic commands (cat / bash) — ws-client + REST, NO browser, so it
// runs without chromium. These six properties are already true today; locking them
// green here is the gate the React rewrite (Task 6) must keep green.
//
// CONVENTION: graphify / real artifact skill / LLM ops are tested downstream with
// recorded fixtures, never live.
const { test, expect } = require('@playwright/test');
const { startServer } = require('../helpers/server');
const { connect, sleep } = require('../helpers/ws');

const CWD = process.cwd(); // a guaranteed-existing directory for the session cwd

async function newSession(baseURL, cmd, extra = {}) {
  const res = await fetch(`${baseURL}/api/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: CWD, cmd, ...extra }),
  });
  expect(res.status).toBe(201);
  return res.json();
}

test('1: input→output round-trip (cat echoes stdin)', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, 'cat');
    const c = connect(srv.wsURL);
    await c.open();
    c.send({ type: 'attach', sessionId: s.id });
    c.send({ type: 'input', sessionId: s.id, data: 'hello-roundtrip\n' });
    const text = await c.waitForOutput(s.id, 'hello-roundtrip');
    expect(text).toContain('hello-roundtrip');
    await c.close();
  } finally { await srv.stop(); }
});

test('2: replay-once-on-attach (buffer replayed exactly once to a new socket)', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, 'cat');
    const c1 = connect(srv.wsURL);
    await c1.open();
    c1.send({ type: 'attach', sessionId: s.id });
    c1.send({ type: 'input', sessionId: s.id, data: 'MARKER-UNIQUE-42\n' });
    await c1.waitForOutput(s.id, 'MARKER-UNIQUE-42');

    const c2 = connect(srv.wsURL);
    await c2.open();
    c2.send({ type: 'attach', sessionId: s.id });
    await c2.waitForOutput(s.id, 'MARKER-UNIQUE-42');
    await sleep(200); // allow any erroneous second replay frame to arrive
    // The buffer is replayed in exactly ONE output frame (cat may echo the marker
    // twice WITHIN that frame; that's cat, not a double-replay — so count frames).
    expect(c2.countOutputMessages(s.id, 'MARKER-UNIQUE-42')).toBe(1);
    await c1.close(); await c2.close();
  } finally { await srv.stop(); }
});

test('3: resize does not throw and output continues', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, 'cat');
    const c = connect(srv.wsURL);
    await c.open();
    c.send({ type: 'attach', sessionId: s.id });
    c.send({ type: 'resize', sessionId: s.id, cols: 120, rows: 40 });
    c.send({ type: 'input', sessionId: s.id, data: 'after-resize\n' });
    const text = await c.waitForOutput(s.id, 'after-resize');
    expect(text).toContain('after-resize');
    await c.close();
  } finally { await srv.stop(); }
});

test('4: server forwards a literal ESC+CR (\\x1b\\r) verbatim to the PTY', async () => {
  const srv = await startServer();
  try {
    // cat -v renders control bytes visibly: ESC -> "^[", CR -> "^M". If the server
    // forwarded the bytes verbatim (not collapsing to a bare submit), we see ^[.
    const s = await newSession(srv.baseURL, 'cat -v');
    const c = connect(srv.wsURL);
    await c.open();
    c.send({ type: 'attach', sessionId: s.id });
    c.send({ type: 'input', sessionId: s.id, data: 'a\x1b\rb\n' });
    const text = await c.waitForOutput(s.id, '^[');
    expect(text).toContain('^['); // the ESC byte survived as a real byte
    await c.close();
  } finally { await srv.stop(); }
});

test('5: TERM_PROGRAM is deleted from the child env', async () => {
  // Boot the server itself with TERM_PROGRAM set; the spawned PTY must NOT see it.
  const srv = await startServer({
    cmd: 'bash -c "printenv TERM_PROGRAM; echo TP-DONE; exec cat"',
    env: { TERM_PROGRAM: 'AppleTerminal' },
  });
  try {
    const s = await newSession(srv.baseURL, 'bash -c "printenv TERM_PROGRAM; echo TP-DONE; exec cat"');
    const c = connect(srv.wsURL);
    await c.open();
    c.send({ type: 'attach', sessionId: s.id });
    const text = await c.waitForOutput(s.id, 'TP-DONE');
    expect(text).toContain('TP-DONE');
    expect(text).not.toContain('AppleTerminal'); // printenv printed nothing for the unset var
    await c.close();
  } finally { await srv.stop(); }
});

test('6: PTY + buffer survive socket close (killed only on DELETE/onExit)', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, 'cat');
    const c1 = connect(srv.wsURL);
    await c1.open();
    c1.send({ type: 'attach', sessionId: s.id });
    c1.send({ type: 'input', sessionId: s.id, data: 'SURVIVE-99\n' });
    await c1.waitForOutput(s.id, 'SURVIVE-99');
    await c1.close(); // socket gone — PTY must keep running

    const c2 = connect(srv.wsURL);
    await c2.open();
    c2.send({ type: 'attach', sessionId: s.id });
    const text = await c2.waitForOutput(s.id, 'SURVIVE-99');
    expect(text).toContain('SURVIVE-99'); // buffer outlived the socket
    // and the session is still listed (not deleted)
    const list = await (await fetch(`${srv.baseURL}/api/sessions`)).json();
    expect(list.some((x) => x.id === s.id)).toBe(true);
    await c2.close();
  } finally { await srv.stop(); }
});
