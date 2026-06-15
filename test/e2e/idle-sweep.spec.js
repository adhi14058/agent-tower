// §2a idle reaper: under the six-state model, ONLY a turn-in-flight (`working`) decays
// to `idle` when it goes quiet past TOWER_IDLE_MS. `new` and `needs-you` are sticky —
// they never time-decay. (A fresh cat session is `new`; the first /prompt → working.)
const { test, expect } = require('@playwright/test');
const { startServer } = require('../helpers/server');

const CWD = process.cwd();

async function newSession(baseURL) {
  const r = await fetch(`${baseURL}/api/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: CWD, cmd: 'cat' }),
  });
  return r.json();
}
async function postPrompt(baseURL, id) {
  return fetch(`${baseURL}/api/sessions/${id}/prompt`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}),
  });
}
async function getSessions(baseURL) {
  const r = await fetch(`${baseURL}/api/sessions`);
  return r.json();
}
const statusOf = async (b, id) => (await getSessions(b)).find((x) => x.id === id)?.status;

test('idle-sweep demotes working→idle after TOWER_IDLE_MS with no activity', async () => {
  const srv = await startServer({ env: { TOWER_IDLE_MS: '100', TOWER_IDLE_TICK_MS: '100' } });
  try {
    const s = await newSession(srv.baseURL);
    expect(s.status).toBe('new');           // fresh session is `new`, never `working`/`active`

    // The first UserPromptSubmit is the only way into `working` — then it can decay.
    await postPrompt(srv.baseURL, s.id);
    expect(await statusOf(srv.baseURL, s.id)).toBe('working');

    // The sweep demotes the quiet working turn → idle within ~300ms (one tick past threshold).
    await expect.poll(() => statusOf(srv.baseURL, s.id),
      { timeout: 3000, intervals: [100, 100, 100] }).toBe('idle');
  } finally { await srv.stop(); }
});

test('a `new` session never time-decays (only working decays)', async () => {
  const srv = await startServer({ env: { TOWER_IDLE_MS: '100', TOWER_IDLE_TICK_MS: '100' } });
  try {
    const s = await newSession(srv.baseURL);
    expect(s.status).toBe('new');
    // Well past several idle ticks — `new` is sticky, no demotion.
    await new Promise((r) => setTimeout(r, 600));
    expect(await statusOf(srv.baseURL, s.id)).toBe('new');
  } finally { await srv.stop(); }
});
