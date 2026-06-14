// The /api/live/:port/* reverse proxy (Artifacts v2 live-server). Forwards to
// 127.0.0.1:<port>, ALLOWLISTED to ports backed by a live `url` artifact (isLivePort) —
// so this is never a general localhost-reach. HTTP + ws upgrade (the ws upgrade is routed
// in server/index.ts's server.on('upgrade')). proxy-v1 scope: HTTP + ws passthrough +
// a best-effort <base href> for relative-asset apps; root-absolute asset rewriting and
// full framework HMR are DEFERRED.
import express from 'express';
import type { Deps } from '../types';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const httpProxy = require('http-proxy');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { livePorts } = require('../../lib/artifacts/url');

export const liveProxy = httpProxy.createProxyServer({ ws: true, changeOrigin: true, selfHandleResponse: false });
// A proxy errors (upstream down) reach here as an emitted event, not a thrown error — keep
// the server alive (the default behavior would otherwise crash on ECONNREFUSED).
liveProxy.on('error', () => { /* handled per-request below */ });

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
    // Best-effort <base> for relative-asset apps: rewrite the text/html root response.
    const isRoot = rest === '' || rest === 'index.html';
    if (isRoot) injectBase(req, res, port);
    else liveProxy.web(req, res, { target: `http://127.0.0.1:${port}` }, () => fail(res));
  });
  return r;
}

// Proxy the HTML root with selfHandleResponse so we can inject <base href>.
function injectBase(req: express.Request, res: express.Response, port: number) {
  const proxy = httpProxy.createProxyServer({ selfHandleResponse: true, changeOrigin: true });
  proxy.on('error', () => fail(res));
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
