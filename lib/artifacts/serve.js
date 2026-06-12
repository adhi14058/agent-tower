// Read-only artifact serving routes (Plan 3, Task 5). Module 2's GET /api/vault/*
// returns JSON ({ path, content }), which an <iframe src> cannot render as a page —
// so we add a dedicated artifact route that serves the raw bytes with the correct
// Content-Type (text/html for .html, plus the common asset types a self-contained
// artifact may reference). This does NOT change files-router.js's behavior.
//
//   GET /api/artifacts?session=<id>                         -> the session's artifacts (file switcher data)
//   GET /api/artifacts/file/:project/:feature/:session/:slug/<entry...>  -> raw artifact bytes (iframe src)
//
// The entry lives in the URL PATH (not a query string) so a multi-file artifact's
// RELATIVE sub-resource URLs resolve correctly. An html-over-md handbook keeps its
// CSS/JS in external files (`<link href="assets/atlas.css">`, `<script src="assets/
// atlas.js">`) and links sibling pages (`<a href="pages/x.html">`); the browser
// resolves those against the iframe's document URL. With a query-string scheme
// (`/api/artifacts/file?...&entry=index.html`) the browser strips the query + the
// `file` segment, so `assets/atlas.css` resolves to `/api/artifacts/assets/atlas.css`
// — the scope is GONE, the route doesn't match, the asset 404s, and the page renders
// unstyled. A path scheme makes the document URL end at the real nested file, so the
// relative ref lands on the right artifact dir and is served.
//
// Same path-traversal discipline as Task 1: every segment is validated and the
// resolved path must stay inside the session's artifacts/ dir. Express URL-decodes
// both the named params and the splat, so the guards below run on decoded values.
const express = require('express');
const fs = require('fs');
const path = require('path');
const { artifactsDir } = require('../vault/layout');
const { getWebIndex } = require('../vault/webindex');
const { readSessionMeta } = require('../vault/meta');
const { titleFor } = require('./index');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};

function badSegment(s) {
  return typeof s !== 'string' || s.length === 0 || /[\/\\]/.test(s) || s === '.' || s === '..';
}

function artifactsRouter() {
  const router = express.Router();

  // GET /api/artifacts?session=<id> — the session's artifact records (file switcher).
  // Note: registered on the same path the POST handler uses; Express dispatches by
  // method, so the GET list and POST register coexist.
  router.get('/api/artifacts', (req, res) => {
    const session = req.query.session;
    if (!session || typeof session !== 'string') {
      return res.status(400).json({ error: 'session query param is required' });
    }
    const m = getWebIndex();
    // project/feature are metadata FIELDS now (flat vault) — read once from session meta.
    const sMeta = readSessionMeta(session) || {};
    const project = sMeta.project || null;
    const feature = sMeta.feature || null;
    const items = [];
    for (const [key, a] of Object.entries(m.artifacts || {})) {
      if (!a || a.session !== session) continue;
      const slug = a.slug;
      const meta = titleFor[key] || {};
      items.push({
        slug, project, feature, session,
        entry: meta.entry || a.entry || 'index.html',
        title: meta.title || a.title || slug,
      });
    }
    items.sort((a, b) => a.slug.localeCompare(b.slug));
    res.json({ session, artifacts: items });
  });

  // GET /api/artifacts/file/:project/:feature/:session/:slug/<entry...> — raw bytes.
  // The trailing `*` captures the (possibly nested) entry, decoded by Express; an empty
  // splat (trailing slash) falls back to index.html.
  router.get('/api/artifacts/file/:project/:feature/:session/:slug/*', (req, res) => {
    const { project, feature, session, slug } = req.params;
    let entry = req.params[0] || 'index.html';
    for (const [k, v] of Object.entries({ project, feature, session, slug })) {
      if (badSegment(v)) return res.status(400).json({ error: `invalid or missing "${k}"` });
    }
    if (typeof entry !== 'string' || path.isAbsolute(entry) || entry.split(/[\/\\]/).includes('..')) {
      return res.status(400).json({ error: 'invalid "entry"' });
    }
    // FLAT vault: the artifacts dir is keyed by session only; the project/feature URL
    // segments are kept for stable, scope-readable links but are NOT path ancestors.
    const artifactsRoot = artifactsDir(session);
    const abs = path.join(artifactsRoot, slug, entry);
    const resolved = path.resolve(abs);
    const resolvedRoot = path.resolve(artifactsRoot);
    if (!resolved.startsWith(resolvedRoot + path.sep)) {
      return res.status(403).json({ error: 'path escapes artifacts dir' });
    }
    let st;
    try { st = fs.statSync(abs); } catch { return res.status(404).json({ error: 'not found' }); }
    if (!st.isFile()) return res.status(404).json({ error: 'not a file' });
    // Symlink-escape guard.
    try {
      const real = fs.realpathSync(abs);
      const realRoot = fs.realpathSync(artifactsRoot);
      if (!real.startsWith(realRoot + path.sep)) return res.status(403).json({ error: 'symlink escapes artifacts dir' });
    } catch { return res.status(404).json({ error: 'not found' }); }

    const type = TYPES[path.extname(abs).toLowerCase()] || 'application/octet-stream';
    res.type(type);
    fs.createReadStream(abs).pipe(res);
  });

  return router;
}

module.exports = { artifactsRouter };
