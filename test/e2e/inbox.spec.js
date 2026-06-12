// Module 5: GET /api/inbox — the cross-project needs-you queue. Out-of-process
// against the real server.js. We seed three needs-you conditions: a session set to
// needs-you, an op driven to needs-you (a mechanical op with bad args fails through
// its retries), and a proposed preference on disk.
const { test, expect } = require('@playwright/test');
const { startServer } = require('../helpers/server');

const CWD = process.cwd();

async function post(baseURL, p, body) {
  const res = await fetch(`${baseURL}${p}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function get(baseURL, p) {
  const res = await fetch(`${baseURL}${p}`);
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function waitOp(baseURL, id, pred, timeout = 8000) {
  const start = Date.now();
  for (;;) {
    const { json } = await get(baseURL, '/api/ops');
    const all = [...(json.running || []), ...(json.queue || []), ...(json.recent || [])];
    const op = all.find((o) => o.id === id);
    if (op && pred(op)) return op;
    if (Date.now() - start > timeout) throw new Error(`waitOp timeout for ${id}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

test('GET /api/inbox: lists needs-you sessions, failed/needs-you ops, and proposed preferences with kind + href', async () => {
  // Near-zero backoff env so the failing op exhausts retries quickly. (server.js's
  // Orchestrator uses its default backoff; the op still reaches needs-you within the
  // 8s wait — keep the poll generous.)
  const srv = await startServer();
  try {
    // (1) A session set to needs-you via the status hook.
    const sess = await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat' });
    expect(sess.status).toBe(201);
    const sid = sess.json.id;
    await post(srv.baseURL, `/api/sessions/${sid}/status`, { status: 'needs-you' });

    // (2) A proposed preference (Module 2's write route — requires a sessionId).
    const pref = await post(srv.baseURL, '/api/preferences/proposed', { sessionId: sid, text: 'Prefer tabs over spaces' });
    expect([200, 201]).toContain(pref.status);

    // (3) An op driven to needs-you: 'archive' with bad args throws every attempt.
    const op = await post(srv.baseURL, '/api/ops', { name: 'archive', scope: 'x', args: {} });
    expect(op.status).toBe(201);
    await waitOp(srv.baseURL, op.json.id, (o) => o.state === 'needs-you');

    const { status, json } = await get(srv.baseURL, '/api/inbox');
    expect(status).toBe(200);
    expect(Array.isArray(json.items)).toBe(true);

    const session = json.items.find((i) => i.kind === 'session' && i.id === sid);
    expect(session).toBeTruthy();
    expect(session.href).toContain('/sessions/');

    const opItem = json.items.find((i) => i.kind === 'op' && i.id === op.json.id);
    expect(opItem).toBeTruthy();
    expect(opItem.retryable).toBe(true);
    expect(opItem.href).toContain('/ops/');

    const prefItem = json.items.find((i) => i.kind === 'preference');
    expect(prefItem).toBeTruthy();
    expect(prefItem.href).toContain('proposed-preferences');

    // Every item carries a kind + href + jumpTo.
    for (const i of json.items) {
      expect(i.kind).toBeTruthy();
      expect(i.href).toBeTruthy();
      expect(i.jumpTo).toBeTruthy();
    }
  } finally {
    await srv.stop();
  }
});
