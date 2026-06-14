// Fix #2: idle-sweep demotion via TOWER_IDLE_MS + TOWER_IDLE_TICK_MS knobs.
// A newly-created cat session starts 'active'. With a 100ms idle threshold and
// 100ms tick, the sweep demotes it to 'idle' within ~200ms. Also asserts that
// sending a WS input frame reactivates the session back to 'active'.
const { test, expect } = require('@playwright/test');
const { startServer } = require('../helpers/server');
const { connect } = require('../helpers/ws');

const CWD = process.cwd();

async function newSession(baseURL) {
  const r = await fetch(`${baseURL}/api/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: CWD, cmd: 'cat' }),
  });
  return r.json();
}

async function getSessions(baseURL) {
  const r = await fetch(`${baseURL}/api/sessions`);
  return r.json();
}

test('idle-sweep demotes active→idle after TOWER_IDLE_MS with no activity', async () => {
  const srv = await startServer({ env: { TOWER_IDLE_MS: '100', TOWER_IDLE_TICK_MS: '100' } });
  try {
    const s = await newSession(srv.baseURL);
    expect(s.status).toBe('active');

    // Poll until the sweep demotes it — should happen within ~300ms (one tick after threshold).
    await expect.poll(async () => {
      const sessions = await getSessions(srv.baseURL);
      return sessions.find((x) => x.id === s.id)?.status;
    }, { timeout: 3000, intervals: [100, 100, 100] }).toBe('idle');
  } finally { await srv.stop(); }
});

test('WS input reactivates idle→active session', async () => {
  const srv = await startServer({ env: { TOWER_IDLE_MS: '100', TOWER_IDLE_TICK_MS: '100' } });
  try {
    const s = await newSession(srv.baseURL);

    // Wait for demotion first.
    await expect.poll(async () => {
      const sessions = await getSessions(srv.baseURL);
      return sessions.find((x) => x.id === s.id)?.status;
    }, { timeout: 3000, intervals: [100, 100, 100] }).toBe('idle');

    // Send a WS input frame — this triggers the idle→active reactivation path.
    const c = connect(srv.wsURL);
    await c.open();
    c.send({ type: 'attach', sessionId: s.id });
    c.send({ type: 'input', sessionId: s.id, data: 'x' });

    // Poll until status flips back to active.
    await expect.poll(async () => {
      const sessions = await getSessions(srv.baseURL);
      return sessions.find((x) => x.id === s.id)?.status;
    }, { timeout: 3000, intervals: [50, 50, 100] }).toBe('active');

    await c.close();
  } finally { await srv.stop(); }
});
