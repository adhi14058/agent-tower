# Artifacts v2 — Live-Server (`url` artifacts) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a session starts a **localhost** server, detect it, let the user promote it to a `url` artifact with one click, and render it live inside the tower via a reverse proxy that works from any browser (#14b).

**Architecture:** A sniffer in the PTY `onData` path watches output for `localhost:PORT` / `127.0.0.1:PORT` and emits a one-time `port-detected` frame; the client shows a "open as artifact?" chip. Confirming creates a **meta-only** `url` artifact (`vault/artifacts/<id>/meta.json`, no entry file) via a dedicated endpoint. The viewer renders it as an `<iframe src="/api/live/<port>/">`. `/api/live/:port/*` is a reverse proxy (HTTP + ws upgrade) to `127.0.0.1:<port>`, **allowlisted to ports backed by a live `url` artifact** (so it's never a general localhost-reach). **proxy-v1 scope:** HTTP + ws passthrough + a best-effort `<base href>` for relative-asset apps; **deferred:** root-absolute asset rewriting / full framework HMR (a follow-on). Depends on the identity plan (id-keyed store + `artifactId`).

**Tech Stack:** TS (`server/**`), CJS (`lib/artifacts/**`), `ws` (present), **new dep `http-proxy`**, React+TS (`web/**`), Playwright e2e (a fixture upstream `http`/`ws` server stood up in-test — never the real companion).

**Green gate:** `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`

---

## File Structure

**Create:**
- `lib/artifacts/url.js` — `registerUrlArtifact({ session, port })` (meta-only url artifact) + `livePorts()` (allowlist from web.json).
- `server/routes/live.ts` — the `/api/live/:port/*` reverse proxy router + the shared `httpProxy` instance + `isLivePort()`.
- `test/e2e/live-server.spec.js` — sniff → register → proxy (HTTP + ws + allowlist).

**Modify:**
- `package.json` — add `http-proxy` (+ `@types/http-proxy` dev).
- `lib/artifacts/index.js` — gate the entry-file check so `type:'url'` is meta-only.
- `server/registry.ts:158-163` — add the localhost sniffer to `onData`; add `_seenPorts` to the session shape.
- `server/types.ts` — `Session` gains `_seenPorts?: Set<number>`; add a `port-detected` server message.
- `server/index.ts` — restructure the WS to `noServer` + an `upgrade` router (root → main wss, `/api/live` → proxy); mount the live router.
- `server/routes/artifacts.ts` — add `POST /api/artifacts/url`.
- `web/src/types.ts` — `ArtifactMessage` sibling `PortDetectedMessage`; `Artifact` already has `type:'url'`.
- `web/src/components/ArtifactViewer.tsx` — render `url` type as a proxied iframe + live badge.
- `web/src/components/Terminals.tsx` (or the terminal chrome) — the "detected :PORT — open?" chip.

---

## Task 1: Allow meta-only `url` artifacts

**Files:**
- Create: `lib/artifacts/url.js`
- Modify: `lib/artifacts/index.js:90-95`
- Modify: `server/routes/artifacts.ts`
- Test: `test/e2e/live-server.spec.js`

- [ ] **Step 1: Write the failing test** (new `test/e2e/live-server.spec.js`)

```javascript
// Live-server (url) artifacts + the /api/live proxy. Fixture upstream servers are stood
// up IN-test (never the real brainstorm companion). Thumbnails disabled by harness default.
const { test, expect } = require('@playwright/test');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server');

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
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/live-server.spec.js -g "creates a meta-only url artifact"`
Expected: FAIL — `POST /api/artifacts/url` is 404 (route absent).

- [ ] **Step 3: Create `lib/artifacts/url.js`**

```javascript
const fs = require('fs');
const path = require('path');
const { artifactId } = require('./id');
const { writeArtifactMeta, readArtifactMeta } = require('./meta');
const { artifactStoreDir } = require('../vault/layout');
const { reindexArtifact, getWebIndex } = require('../vault/webindex');
const { readSessionMeta } = require('../vault/meta'); // same helper registerArtifact uses (verified: lib/vault/meta.js)

function registerUrlArtifact({ session, port }) {
  const p = Number(port);
  if (!session || !Number.isInteger(p) || p < 1 || p > 65535) {
    return { ok: false, code: 400, error: 'url artifact requires session + a valid port' };
  }
  const slug = `localhost-${p}`;
  const id = artifactId(session, slug);
  const meta0 = readSessionMeta(session) || {};
  const prior = readArtifactMeta(id);
  fs.mkdirSync(artifactStoreDir(id), { recursive: true });
  const meta = {
    id, slug, type: 'url', entry: null,
    url: `http://localhost:${p}`, port: p, live: true,
    title: prior && prior.title ? prior.title : `localhost:${p}`,
    createdBy: session,
    refs: prior && Array.isArray(prior.refs) && prior.refs.includes(session) ? prior.refs : [session],
    features: meta0.feature ? [meta0.feature] : [],
    created: (prior && prior.created) || Date.now(),
  };
  writeArtifactMeta(id, meta);
  reindexArtifact(id);
  return { ok: true, id, record: { ...meta, project: meta0.project || null, feature: meta0.feature || null, session } };
}

// Allowlist: ports backed by a LIVE url artifact (the proxy forwards ONLY these).
function livePorts() {
  const idx = getWebIndex();
  const set = new Set();
  for (const a of Object.values(idx.artifacts || {})) {
    if (a && a.type === 'url' && a.live !== false && a.port) set.add(Number(a.port));
  }
  return set;
}

module.exports = { registerUrlArtifact, livePorts };
```
(`readSessionMeta` lives in `lib/vault/meta.js` — verified: `registerArtifact` imports it from `../vault/meta`. `getWebIndex` is exported from `lib/vault/webindex`. Ensure `reindexArtifact` writes `type/url/port/live` into the index — extend `reindexArtifact` from the identity plan to copy `url/port/live` when `meta.type === 'url'`.)

- [ ] **Step 4: Extend `reindexArtifact`/`indexArtifactStore`** (identity plan, `lib/vault/webindex.js`) to carry url fields:

```javascript
    ...(meta.type === 'url' ? { url: meta.url, port: meta.port, live: meta.live !== false } : {}),
```
Add that spread into both the `indexArtifactStore` and `reindexArtifact` record objects.

- [ ] **Step 5: Gate the entry-file check in `registerArtifact`** (`lib/artifacts/index.js`) so the *file* path never runs for url type — but `registerArtifact` is for file artifacts; url goes through `registerUrlArtifact`. Add an explicit guard at the top of `validate()`:

```javascript
  if (body && body.type === 'url') return { ok: false, code: 400, error: 'url artifacts use POST /api/artifacts/url' };
```
(Keeps the two paths cleanly separate; no file artifact can claim `type:'url'`.)

- [ ] **Step 6: Add `POST /api/artifacts/url`** in `server/routes/artifacts.ts` (above `r.use(artifactsRouter())`)

```typescript
  r.post('/api/artifacts/url', (req, res) => {
    const { registerUrlArtifact } = require('../../lib/artifacts/url');
    const result = registerUrlArtifact(req.body || {});
    if (!result.ok) return res.status(result.code || 400).json({ error: result.error });
    const { id } = result;
    const { session, slug, url, type, title, feature, project } = result.record;
    const msg = { type: 'artifact', sessionId: session, id, project, feature, slug, title, entry: null, artifactType: type, url };
    const live = deps.sessions.get(session);
    if (live) deps.broadcast(live, msg as any); else deps.broadcastAll(msg as any);
    res.json({ ok: true, id, slug });
  });
```

- [ ] **Step 7: Run the test — passes**

Run: `npx playwright test test/e2e/live-server.spec.js -g "creates a meta-only url artifact"`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add lib/artifacts/url.js lib/artifacts/index.js lib/vault/webindex.js server/routes/artifacts.ts test/e2e/live-server.spec.js
git commit -m "feat(artifacts): meta-only url artifacts via POST /api/artifacts/url + live-port allowlist"
```

---

## Task 2: localhost sniffer → `port-detected` frame

**Files:**
- Modify: `server/registry.ts:158-163`, `server/types.ts`
- Test: `test/e2e/live-server.spec.js`

- [ ] **Step 1: Write the failing test** — a session that prints a localhost URL produces a `port-detected` ws frame (append to `test/e2e/live-server.spec.js`)

```javascript
const { connect, sleep } = require('../helpers/ws');

test('sniffer: a localhost URL in PTY output emits one port-detected frame', async () => {
  // CMD echoes a vite-style line then stays alive (cat keeps the PTY open).
  const srv = await startServer({ cmd: 'bash -c "echo Local: http://localhost:5173/ ; cat"' });
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth', cmd: 'bash -c "echo Local: http://localhost:5173/ ; cat"' });
    const ws = await connect(srv.wsURL);
    ws.send(JSON.stringify({ type: 'attach', sessionId: s.id }));
    const frames = [];
    ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'port-detected') frames.push(m); });
    await sleep(800);
    expect(frames.length).toBe(1);                       // de-duped (one per port)
    expect(frames[0]).toMatchObject({ sessionId: s.id, port: 5173 });
    ws.close();
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/live-server.spec.js -g "emits one port-detected frame"`
Expected: FAIL — no such frame is produced.

- [ ] **Step 3: Add the sniffer to `onData`** in `server/registry.ts` (replace the `term.onData` block at :158-163)

```typescript
  const LOCALHOST_RE = /https?:\/\/(?:localhost|127\.0\.0\.1):(\d{2,5})/g;
  session._seenPorts = new Set<number>();
  term.onData((data) => {
    session.buffer += data;
    if (session.buffer.length > BUFFER_LIMIT) session.buffer = session.buffer.slice(-BUFFER_LIMIT);
    session.lastActivity = Date.now();
    broadcast(session, { type: 'output', sessionId: id, data });
    // Sniff localhost servers (one detect per port per session).
    let m: RegExpExecArray | null;
    LOCALHOST_RE.lastIndex = 0;
    while ((m = LOCALHOST_RE.exec(data)) !== null) {
      const port = Number(m[1]);
      if (port < 1 || port > 65535 || port === PORT || session._seenPorts!.has(port)) continue;
      session._seenPorts!.add(port);
      broadcast(session, { type: 'port-detected', sessionId: id, port, url: `http://localhost:${port}` } as any);
    }
  });
```
(`PORT` excluded so the tower's own port never self-detects.)

- [ ] **Step 4: Type the additions** in `server/types.ts` — add `_seenPorts?: Set<number>;` to `Session`, and add to the `ServerMessage` union:

```typescript
  | { type: 'port-detected'; sessionId: string; port: number; url: string }
```

- [ ] **Step 5: Run the test + typecheck — pass**

Run: `npx playwright test test/e2e/live-server.spec.js -g "emits one port-detected frame" && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add server/registry.ts server/types.ts test/e2e/live-server.spec.js
git commit -m "feat(server): sniff localhost servers in PTY output → one port-detected frame per port"
```

---

## Task 3: `/api/live/:port/*` reverse proxy (HTTP + ws + allowlist)

**Files:**
- Modify: `package.json` (+ `http-proxy`)
- Create: `server/routes/live.ts`
- Modify: `server/index.ts` (mount + ws upgrade routing)
- Test: `test/e2e/live-server.spec.js`

- [ ] **Step 1: Add the dep**

Run: `npm install http-proxy && npm install -D @types/http-proxy`
Expected: `package.json` deps gain `http-proxy`.

- [ ] **Step 2: Write the failing test** — a fixture upstream is proxied for a registered port; an unregistered port is 403 (append)

```javascript
test('proxy: /api/live/:port forwards to a registered upstream; unregistered → 403', async () => {
  // Fixture upstream on a free port serving HTML + a relative asset.
  const upstream = http.createServer((req, res) => {
    if (req.url === '/' ) { res.setHeader('content-type', 'text/html'); return res.end('<html><body>UP <script src="app.js"></script></body></html>'); }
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
```

- [ ] **Step 3: Run it to confirm it fails**

Run: `npx playwright test test/e2e/live-server.spec.js -g "forwards to a registered upstream"`
Expected: FAIL — `/api/live/...` is unhandled (404).

- [ ] **Step 4: Create `server/routes/live.ts`**

```typescript
import express from 'express';
import type { Deps } from '../types';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const httpProxy = require('http-proxy');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { livePorts } = require('../../lib/artifacts/url');

export const liveProxy = httpProxy.createProxyServer({ ws: true, changeOrigin: true, selfHandleResponse: false });

export function isLivePort(port: number): boolean {
  return livePorts().has(Number(port));
}

export function makeLiveRouter(_deps: Deps): express.Router {
  const r = express.Router();
  // Reverse proxy to 127.0.0.1:<port>, allowlisted to registered live url artifacts.
  r.all('/api/live/:port/*', (req, res) => {
    const port = Number(req.params.port);
    if (!isLivePort(port)) return res.status(403).json({ error: 'port is not a registered live artifact' });
    const rest = (req.params as any)[0] || '';
    req.url = '/' + rest + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '');
    // Best-effort <base> for relative-asset apps: rewrite text/html responses.
    const isRoot = rest === '' || rest === 'index.html';
    if (isRoot) injectBase(req, res, port);
    else liveProxy.web(req, res, { target: `http://127.0.0.1:${port}` }, () => fail(res));
  });
  return r;
}

// Proxy the HTML root with selfHandleResponse so we can inject <base href>.
function injectBase(req: express.Request, res: express.Response, port: number) {
  const proxy = httpProxy.createProxyServer({ selfHandleResponse: true, changeOrigin: true });
  proxy.on('proxyRes', (proxyRes: any) => {
    const chunks: Buffer[] = [];
    proxyRes.on('data', (c: Buffer) => chunks.push(c));
    proxyRes.on('end', () => {
      const ct = String(proxyRes.headers['content-type'] || '');
      let body = Buffer.concat(chunks);
      if (ct.includes('text/html')) {
        const base = `<base href="/api/live/${port}/">`;
        const html = body.toString('utf8');
        body = Buffer.from(html.includes('<head>') ? html.replace('<head>', `<head>${base}`) : `${base}${html}`, 'utf8');
      }
      res.status(proxyRes.statusCode || 200);
      for (const [k, v] of Object.entries(proxyRes.headers)) { if (k.toLowerCase() !== 'content-length') res.setHeader(k, v as any); }
      res.setHeader('content-length', String(body.length));
      res.end(body);
    });
  });
  proxy.web(req, res, { target: `http://127.0.0.1:${port}` }, () => fail(res));
}

function fail(res: express.Response) { if (!res.headersSent) res.status(502).json({ error: 'upstream unavailable' }); }
```

- [ ] **Step 5: Mount the router + route ws upgrades** in `server/index.ts`

Change `const wss = new WebSocketServer({ server });` to `const wss = new WebSocketServer({ noServer: true });`, add the live router mount alongside the others (`app.use(makeLiveRouter(deps));`), and add the upgrade router after `attachWebSocket(wss, deps);`:

```typescript
import { makeLiveRouter, liveProxy, isLivePort } from './routes/live';
// ...
app.use(makeLiveRouter(deps));
// ...
attachWebSocket(wss, deps); // now uses noServer; we drive handleUpgrade below

server.on('upgrade', (req, socket, head) => {
  const url = req.url || '/';
  const m = url.match(/^\/api\/live\/(\d+)\//);
  if (m) {
    const port = Number(m[1]);
    if (!isLivePort(port)) { socket.destroy(); return; }
    req.url = url.replace(/^\/api\/live\/\d+/, '') || '/';
    liveProxy.ws(req, socket, head, { target: `http://127.0.0.1:${port}` });
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});
```
(Confirm during execution that `attachWebSocket` only adds `wss.on('connection', …)` and does NOT itself bind `server.on('upgrade')` — with `noServer:true` it must not; if it does, move that single `connection` handler here.)

- [ ] **Step 6: Run the proxy test — passes**

Run: `npx playwright test test/e2e/live-server.spec.js -g "forwards to a registered upstream" && npm run typecheck`
Expected: PASS (HTTP proxied, `<base>` injected, unregistered → 403).

- [ ] **Step 7: Add a ws round-trip assertion** (append to `test/e2e/live-server.spec.js`)

```javascript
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
```

- [ ] **Step 8: Run the ws test + commit**

Run: `npx playwright test test/e2e/live-server.spec.js`
Expected: PASS (all live-server tests).

```bash
git add package.json package-lock.json server/routes/live.ts server/index.ts test/e2e/live-server.spec.js
git commit -m "feat(server): /api/live/:port reverse proxy (HTTP + ws), allowlisted to live url artifacts"
```

---

## Task 4: Viewer renders `url` artifacts + the detection chip

**Files:**
- Modify: `web/src/components/ArtifactViewer.tsx`, `web/src/types.ts`
- Modify: `web/src/components/Terminals.tsx` (the chip)
- Test: `test/e2e/live-server.spec.js` (or `artifacts-ui.spec.js`)

- [ ] **Step 1: Render `url` type in `ArtifactViewer.tsx`** — extend `modeFor`/the render. Since a url artifact has `entry:null`, branch on `artifact.type === 'url'`:

```typescript
  if (artifact.type === 'url' && artifact.url) {
    const port = artifact.url.replace(/^https?:\/\/(?:localhost|127\.0\.0\.1):/, '').replace(/\/.*$/, '');
    return (
      <div className="h-full flex flex-col" data-testid="artifact-viewer" data-mode="url">
        <div className="flex items-center gap-2 px-2 py-1 border-b border-border-1 text-[11px]">
          <span className="text-ok">●</span><span className="text-text-2">LIVE</span>
          <span className="font-mono text-text-3">{artifact.url}</span>
        </div>
        <iframe data-testid="artifact-live-iframe" title={artifact.title} src={`/api/live/${port}/`}
          className="flex-1 w-full bg-white" style={{ border: '2px solid var(--border-2)' }} />
      </div>
    );
  }
```
(Place this branch at the top of the component body, before the file-mode logic.) Ensure `Artifact` includes `url?: string; port?: number; live?: boolean;` in `web/src/types.ts`.

- [ ] **Step 2: Add the detection chip** in `web/src/components/Terminals.tsx` — subscribe to `port-detected` for the active session and render a dismissible chip that POSTs `/api/artifacts/url`:

```typescript
const { onMessage } = useFleetSocket();
const [detected, setDetected] = useState<{ port: number } | null>(null);
useEffect(() => onMessage('port-detected', (m: any) => { if (m.sessionId === activeId) setDetected({ port: m.port }); }), [onMessage, activeId]);
// render, over the terminal:
{detected && (
  <div data-testid="port-chip" className="absolute bottom-3 right-3 z-10 flex items-center gap-2 bg-bg-1 border border-border-2 rounded-md px-3 py-1.5 text-xs">
    <span className="text-ok">●</span> detected :{detected.port}
    <button data-testid="port-chip-open" className="text-accent" onClick={async () => {
      await fetch('/api/artifacts/url', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: activeId, port: detected.port }) });
      setDetected(null);
    }}>open as artifact</button>
    <button data-testid="port-chip-dismiss" className="text-text-3" onClick={() => setDetected(null)}>✕</button>
  </div>
)}
```
(Add `PortDetectedMessage` to the `web/src/types.ts` socket-message union so `onMessage('port-detected', …)` typechecks.)

- [ ] **Step 3: Write the UI test** — chip → confirm → live iframe (append to `test/e2e/live-server.spec.js`)

```javascript
test('ui: detection chip promotes a url artifact that renders a proxied live iframe', async ({ page }) => {
  const upstream = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end('<html><body>LIVE-APP</body></html>'); });
  const upPort = await new Promise((r) => upstream.listen(0, '127.0.0.1', () => r(upstream.address().port)));
  const srv = await startServer({ cmd: `bash -c "echo http://localhost:${upPort}/ ; cat"` });
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth', cmd: `bash -c "echo http://localhost:${upPort}/ ; cat"` });
    await page.goto(`${srv.baseURL}/?session=${s.id}`);
    await page.getByTestId('port-chip-open').click();
    await openArtifactsTab(page, s.id);
    await expect(page.getByTestId('artifact-live-iframe')).toHaveAttribute('src', `/api/live/${upPort}/`);
  } finally { await srv.stop(); upstream.close(); }
});
```

- [ ] **Step 4: Run the full green gate**

Run: `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src/components/ArtifactViewer.tsx web/src/components/Terminals.tsx web/src/types.ts test/e2e/live-server.spec.js
git commit -m "feat(web): render url artifacts as proxied live iframes + the localhost detection chip (#14b)"
```

---

## Self-Review

**Spec coverage (§1.6):**
- `url` type, meta-only → Task 1. ✓
- Sniff → confirm chip, localhost-only → Tasks 2 (sniff), 4 (chip). ✓
- Proxy `/api/live/:port`, **allowlisted to live url artifacts** (security per §1.6) → Task 3 (`isLivePort` 403). ✓
- ws passthrough (companion needs it) → Task 3 Step 7 (echo round-trip). ✓
- Liveness `meta.live` → set true on register (Task 1); `livePorts()` honors `live !== false`. (A liveness *reaper* that flips `live:false` on a dead upstream is a documented follow-on, not v1.) 
- Braintorm companion as first-class case → its URL is plain localhost (sniffed) and HTTP+ws proxied; **root-absolute-asset rewriting is the deferred limitation** flagged in the spec (proxy-v1 does `<base href>` best-effort only).

**Placeholder scan:** none. Two execution-time confirmations are flagged inline: (a) `readSessionMeta`'s exact module, (b) that `attachWebSocket` doesn't itself bind `server.on('upgrade')` under `noServer:true`.

**Type consistency:** `artifactId(createdBy,'localhost-<port>')` matches the test's `aidFor`; `registerUrlArtifact` returns `{ ok, id, record }` like `registerArtifact`; `port-detected` frame shape identical in `registry.ts`, `server/types.ts`, and the `Terminals` subscriber; the `Artifact` url fields (`url/port/live`) are written by `url.js`, indexed by `reindexArtifact`, and read by `ArtifactViewer`.
