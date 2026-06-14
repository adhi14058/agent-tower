// Live-server (url) artifacts + the /api/live proxy. Fixture upstream servers are stood
// up IN-test (never the real brainstorm companion). Thumbnails disabled by harness default.
//
// NOTE on the sniffer tests: `port-detected` is a LIVE frame (broadcast from the PTY
// onData path), not replayed on attach. So a URL echoed at spawn is gone by the time a
// client attaches. The robust, deterministic pattern is: spawn plain `cat`, ATTACH first,
// then FEED the localhost URL as input — `cat` echoes it → onData sniffs → the frame fires
// with the client already subscribed.
const { test, expect } = require('@playwright/test');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('../helpers/server');
const { connect, sleep } = require('../helpers/ws');

const CWD = process.cwd();
async function post(b, p, body) { const r = await fetch(`${b}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, json: await r.json().catch(() => null) }; }
async function get(b, p) { const r = await fetch(`${b}${p}`); return { status: r.status, json: await r.json().catch(() => null) }; }
async function newSession(b, extra) { const r = await post(b, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) }); expect(r.status).toBe(201); return r.json; }
const aidFor = (createdBy, slug) => crypto.createHash('sha1').update(`${createdBy}:${slug}`).digest('hex').slice(0, 12);

test('url artifact: POST /api/artifacts/url creates a meta-only url artifact (no entry file)', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const r = await post(srv.baseURL, '/api/artifacts/url', { session: s.id, port: 5173 });
    expect(r.status).toBe(200);
    const aid = aidFor(s.id, 'localhost-5173');
    expect(r.json.id).toBe(aid);

    const metaPath = path.join(srv.vaultDir, 'artifacts', aid, 'meta.json');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    expect(meta).toMatchObject({ id: aid, type: 'url', url: 'http://localhost:5173', port: 5173, live: true, createdBy: s.id });
    expect(fs.readdirSync(path.join(srv.vaultDir, 'artifacts', aid))).toEqual(['meta.json']); // meta only

    const list = await get(srv.baseURL, '/api/artifacts');
    expect(list.json.artifacts.find((a) => a.id === aid)).toMatchObject({ type: 'url', url: 'http://localhost:5173' });
  } finally { await srv.stop(); }
});

test('sniffer: a localhost URL in PTY output emits one port-detected frame', async () => {
  // port-detected is a LIVE frame, not replayed on attach: attach FIRST, then feed the
  // URL as input to `cat` (which echoes it → onData sniffs). Send it TWICE → exactly one
  // frame (de-duped per port per session).
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const c = connect(srv.wsURL);
    await c.open();
    c.send({ type: 'attach', sessionId: s.id });
    c.send({ type: 'input', sessionId: s.id, data: 'Local: http://localhost:5173/\n' });
    await c.waitFor((m) => m.type === 'port-detected' && m.sessionId === s.id && m.port === 5173);
    c.send({ type: 'input', sessionId: s.id, data: 'again http://127.0.0.1:5173/\n' });
    await sleep(500);
    const frames = c.messages.filter((m) => m.type === 'port-detected');
    expect(frames.length).toBe(1);                       // de-duped (one per port)
    expect(frames[0]).toMatchObject({ sessionId: s.id, port: 5173, url: 'http://localhost:5173' });
    await c.close();
  } finally { await srv.stop(); }
});

test('proxy: /api/live/:port forwards to a registered upstream; unregistered → 403', async () => {
  // Fixture upstream on a free port serving HTML + a relative asset.
  const upstream = http.createServer((req, res) => {
    if (req.url === '/') { res.setHeader('content-type', 'text/html'); return res.end('<html><head></head><body>UP <script src="app.js"></script></body></html>'); }
    if (req.url === '/app.js') { res.setHeader('content-type', 'application/javascript'); return res.end('console.log(1)'); }
    res.statusCode = 404; res.end('x');
  });
  const upPort = await new Promise((resolve) => upstream.listen(0, '127.0.0.1', () => resolve(upstream.address().port)));
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    // Unregistered port → 403 (allowlist).
    const denied = await fetch(`${srv.baseURL}/api/live/${upPort}/`);
    expect(denied.status).toBe(403);
    // Register the url artifact for this port, then proxy succeeds.
    await post(srv.baseURL, '/api/artifacts/url', { session: s.id, port: upPort });
    const ok = await fetch(`${srv.baseURL}/api/live/${upPort}/`);
    expect(ok.status).toBe(200);
    const html = await ok.text();
    expect(html).toContain('UP');
    expect(html).toContain(`<base href="/api/live/${upPort}/">`);  // relative-asset best-effort
    const asset = await fetch(`${srv.baseURL}/api/live/${upPort}/app.js`);
    expect(asset.status).toBe(200);
    expect(await asset.text()).toContain('console.log');
  } finally { await srv.stop(); upstream.close(); }
});

test('proxy: ws upgrades tunnel through /api/live/:port (echo round-trip)', async () => {
  const { WebSocketServer } = require('ws');
  const WS = require('ws');
  const up = http.createServer();
  const wss = new WebSocketServer({ server: up });
  wss.on('connection', (c) => c.on('message', (d) => c.send(`echo:${d}`)));
  const upPort = await new Promise((r) => up.listen(0, '127.0.0.1', () => r(up.address().port)));
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    await post(srv.baseURL, '/api/artifacts/url', { session: s.id, port: upPort });
    const c = new WS(`${srv.wsURL}/api/live/${upPort}/socket`);
    const got = await new Promise((resolve, reject) => {
      c.on('open', () => c.send('hi'));
      c.on('message', (d) => resolve(d.toString()));
      c.on('error', reject);
      setTimeout(() => reject(new Error('ws timeout')), 3000);
    });
    expect(got).toBe('echo:hi');
    c.close();
  } finally { await srv.stop(); up.close(); }
});

test('ui: detection chip promotes a url artifact that renders a proxied live iframe', async ({ page }) => {
  // port-detected is a LIVE frame: the browser must be ATTACHED before the URL prints. So
  // spawn plain `cat`, navigate + ACTIVATE the session (attaches the terminal), THEN feed
  // the localhost URL as input from a node-side ws → the chip appears in the (attached)
  // browser. The upstream is only needed for the iframe to actually load, but the assertion
  // is the iframe `src` attribute (deterministic), so we stand one up anyway.
  const upstream = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end('<html><head></head><body>LIVE-APP</body></html>'); });
  const upPort = await new Promise((r) => upstream.listen(0, '127.0.0.1', () => r(upstream.address().port)));
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth', cmd: 'cat' });
    // Navigate + activate the session so the browser ATTACHES (terminal subscribes live).
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');
    await page.waitForSelector(`[data-testid="tree-session-${s.id}"]`, { timeout: 8000 });
    await page.locator(`[data-testid="tree-session-${s.id}"]`).click();
    await page.waitForSelector(`[data-testid="terminal-${s.id}"]`, { timeout: 8000 });

    // Feed the localhost URL via a node ws → `cat` echoes it → onData sniffs → the browser
    // (already attached) gets the port-detected frame and shows the chip.
    const c = connect(srv.wsURL);
    await c.open();
    c.send({ type: 'attach', sessionId: s.id });
    c.send({ type: 'input', sessionId: s.id, data: `Local: http://localhost:${upPort}/\n` });

    await page.getByTestId('port-chip-open').click({ timeout: 8000 });
    await c.close();

    // The artifact auto-opens via the {type:'artifact'} frame; open the tab + assert the
    // proxied live iframe src.
    await page.locator('[data-testid="tab-artifacts"]').click();
    await page.waitForSelector('[data-testid="artifacts-tab"]', { timeout: 8000 });
    await expect(page.getByTestId('artifact-live-iframe')).toHaveAttribute('src', `/api/live/${upPort}/`, { timeout: 8000 });
  } finally { await srv.stop(); upstream.close(); }
});

test('reboot: a url artifact survives a full server restart (rebuildWebIndex from disk → still allowlisted)', async () => {
  // The defining invariant: a meta-only url artifact (entry:null) must survive a cold
  // rebuildWebIndex (exercises indexArtifactStore's relaxed entry-skip + the orphan-reconcile
  // skip). If it didn't, livePorts() would empty on every reboot and the proxy would 403 a
  // registered port. Persistent vaultDir → not deleted between boots; upstream stays up.
  const upstream = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end('<html><head></head><body>SURVIVED</body></html>'); });
  const upPort = await new Promise((r) => upstream.listen(0, '127.0.0.1', () => r(upstream.address().port)));
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-vault-reboot-'));
  let srv = await startServer({ vaultDir });
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    await post(srv.baseURL, '/api/artifacts/url', { session: s.id, port: upPort });
    expect((await fetch(`${srv.baseURL}/api/live/${upPort}/`)).status).toBe(200);
    await srv.stop();

    // Fresh process → web.json rebuilt by scanning the flat vault on boot.
    srv = await startServer({ vaultDir });
    const after = await fetch(`${srv.baseURL}/api/live/${upPort}/`);
    expect(after.status).toBe(200);                    // still allowlisted post-reboot
    expect(await after.text()).toContain('SURVIVED');
    const list = await get(srv.baseURL, '/api/artifacts');
    expect(list.json.artifacts.find((a) => a.port === upPort)).toMatchObject({ type: 'url' });
  } finally {
    await srv.stop(); upstream.close();
    try { fs.rmSync(vaultDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
