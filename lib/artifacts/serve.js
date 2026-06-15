// Read-only artifact serving + the gallery feed (Plan 3 §6.2 + Plan 4 §1.4). The flat
// vault keys an artifact dir by SESSION + SLUG only (project/feature are metadata FIELDS,
// not path ancestors), so the serving route is flat 3-segment:
//
//   GET /api/artifacts?session=<id>                  -> the session's artifacts (pill row)
//   GET /api/artifacts                               -> GALLERY FEED (every artifact)
//   GET /api/artifacts/file/<session>/<slug>/<entry...>  -> raw artifact bytes (iframe src)
//   GET /api/artifacts/thumb/<session>/<slug>        -> cached thumb.png (404 if none)
//
// The entry lives in the URL PATH (not a query string) so a multi-file artifact's
// RELATIVE sub-resource URLs resolve correctly against the iframe's document URL. An
// html-over-md handbook keeps its CSS/JS in external files (`<link href="assets/x.css">`)
// and links sibling pages; the browser resolves those against the document URL. A path
// scheme makes that URL end at the real nested file, so `assets/x.css` lands on the right
// artifact dir. (A query-string scheme would strip the scope and 404 the asset.)
//
// Plan 4 dropped the old project/feature URL segments (they were never path ancestors in
// the flat vault). Same path-traversal discipline as before: every segment is validated
// and the resolved path must stay inside the session's artifacts/ dir.
const express = require('express');
const fs = require('fs');
const path = require('path');
const { artifactStoreDir } = require('../vault/layout');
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
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function badSegment(s) {
  return typeof s !== 'string' || s.length === 0 || /[\/\\]/.test(s) || s === '.' || s === '..';
}

// §4b — make a served HTML entry's co-located + root-relative refs resolve to the
// artifact dir, not the server root. Two complementary rewrites:
//   1. Inject `<base href="/api/artifacts/file/<id>/">` so any path RELATIVE to the
//      document resolves against the artifact dir even when the iframe URL is the bare
//      entry (relative refs already worked via the document URL; base is the safety net
//      and the anchor the leading-slash rewrite leans on).
//   2. Rewrite LEADING-SLASH local refs (`href="/x"` / `src="/x"` → `href="x"` / `src="x"`)
//      — case (b): a root-relative ref otherwise hits the SERVER root (404). We skip
//      protocol-relative (`//host`) and absolute (`http(s)://`) URLs, and `/api/...`
//      (already an app path). `<base>` alone does NOT fix a leading-slash ref (it's still
//      root-absolute), so the rewrite is the load-bearing fix.
// `baseHref` ends in `/` so a relative `<base>` + a relative asset concatenate cleanly.
function injectHtmlBase(html, baseHref) {
  // Drop a leading slash on local href/src refs (keep `//`, `/api/`, and absolute URLs).
  // The `(?<![\w-])` boundary requires a REAL attribute (a preceding `<` / whitespace) so a
  // custom `data-href`/`data-src` (e.g. a lazy-load lib) is NOT rewritten.
  const rewritten = html.replace(
    /(?<![\w-])(href|src)\s*=\s*(["'])\/(?!\/|api\/)([^"']*)\2/gi,
    (_m, attr, q, rest) => `${attr}=${q}${rest}${q}`,
  );
  const baseTag = `<base href="${baseHref}">`;
  // Insert right after <head ...> when present; else after <html ...>; else prepend.
  if (/<head[^>]*>/i.test(rewritten)) return rewritten.replace(/(<head[^>]*>)/i, `$1${baseTag}`);
  if (/<html[^>]*>/i.test(rewritten)) return rewritten.replace(/(<html[^>]*>)/i, `$1${baseTag}`);
  return baseTag + rewritten;
}

// Decorate a web.json artifact record (Artifacts v2: id-keyed, first-class). The record
// already carries id/createdBy/refs/features/title/entry/type from the store scan; the
// transient titleFor (keyed by id) can refine the title within the same process.
function decorate(a) {
  const meta = titleFor[a.id] || titleFor[a.key] || {};
  const isUrl = a.type === 'url';
  return {
    id: a.id, key: a.key || a.id, slug: a.slug,
    // url artifacts are meta-only (no entry file) — keep entry null, never index.html.
    entry: isUrl ? null : (meta.entry || a.entry || 'index.html'),
    type: a.type || 'html',
    title: meta.title || a.title || a.slug,
    createdBy: a.createdBy || a.session,
    session: a.session || a.createdBy,     // back-compat alias (== createdBy)
    refs: Array.isArray(a.refs) ? a.refs : [a.createdBy || a.session],
    features: Array.isArray(a.features) ? a.features : [],
    thumb: a.thumb || null,
    created: a.created || 0,
    ...(isUrl ? { url: a.url, port: a.port, live: a.live !== false } : {}),
  };
}

function artifactsRouter() {
  const router = express.Router();

  // GET /api/artifacts            -> gallery feed (every artifact across all sessions)
  // GET /api/artifacts?session=id -> a single session's artifacts (pill row)
  // Express dispatches by method, so this GET and the POST register coexist on the path.
  router.get('/api/artifacts', (req, res) => {
    const m = getWebIndex();
    const session = req.query.session;

    if (session != null) {
      if (typeof session !== 'string' || !session) {
        return res.status(400).json({ error: 'session query param is required' });
      }
      const sMeta = readSessionMeta(session) || {};
      const project = sMeta.project || null;
      const feature = sMeta.feature || null;
      const nameOf = (sid) => (m.sessions[sid] && (m.sessions[sid].name || m.sessions[sid].slug)) || sid;
      const items = [];
      for (const a of Object.values(m.artifacts || {})) {
        if (!a) continue;
        const refs = Array.isArray(a.refs) ? a.refs : [a.createdBy || a.session];
        if (!refs.includes(session)) continue;
        const createdBy = a.createdBy || a.session;
        items.push({ ...decorate(a), project, feature, borrowed: createdBy !== session, createdByName: nameOf(createdBy) });
      }
      items.sort((a, b) => a.slug.localeCompare(b.slug));
      return res.json({ session, artifacts: items });
    }

    // Gallery feed: every artifact, enriched with project/feature/tags from the owning
    // session's flat meta (resolved at feed time — the artifact record stays lean).
    const metaCache = new Map();
    const sessionMeta = (id) => {
      if (!metaCache.has(id)) metaCache.set(id, readSessionMeta(id) || {});
      return metaCache.get(id);
    };
    const items = Object.values(m.artifacts || {}).map((a) => {
      const sm = sessionMeta(a.session);
      return {
        ...decorate(a),
        project: sm.project || null,
        feature: sm.feature || null,
        tags: Array.isArray(sm.tags) ? sm.tags : [],
      };
    });
    // Newest first; slug as a stable tiebreak so equal mtimes sort deterministically.
    items.sort((a, b) => (b.created - a.created) || a.key.localeCompare(b.key));
    res.json({ artifacts: items });
  });

  // GET /api/artifacts/file/<id>/<entry...> — raw bytes from the id-keyed store (flat
  // 2-seg + entry). The trailing `*` captures the (possibly nested) entry, decoded by
  // Express; an empty splat (trailing slash) falls back to index.html. RELATIVE
  // sub-resources of a multi-file artifact resolve against this URL.
  router.get('/api/artifacts/file/:id/*', (req, res) => {
    const { id } = req.params;
    let entry = req.params[0] || 'index.html';
    if (badSegment(id)) return res.status(400).json({ error: 'invalid or missing "id"' });
    if (typeof entry !== 'string' || path.isAbsolute(entry) || entry.split(/[\/\\]/).includes('..')) {
      return res.status(400).json({ error: 'invalid "entry"' });
    }
    const root = artifactStoreDir(id);
    const abs = path.join(root, entry);
    const resolved = path.resolve(abs);
    const resolvedRoot = path.resolve(root);
    if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
      return res.status(403).json({ error: 'path escapes artifacts dir' });
    }
    let st;
    try { st = fs.statSync(abs); } catch { return res.status(404).json({ error: 'not found' }); }
    if (!st.isFile()) return res.status(404).json({ error: 'not a file' });
    // Symlink-escape guard.
    try {
      const real = fs.realpathSync(abs);
      const realRoot = fs.realpathSync(root);
      if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
        return res.status(403).json({ error: 'symlink escapes artifacts dir' });
      }
    } catch { return res.status(404).json({ error: 'not found' }); }

    const ext = path.extname(abs).toLowerCase();
    const type = TYPES[ext] || 'application/octet-stream';
    res.type(type);
    // §4b: rewrite a TOP-LEVEL HTML entry in-memory so root-relative assets resolve against
    // the artifact dir, not the server root. The base href is id-keyed (matches the flat
    // 2-seg file route `/api/artifacts/file/:id/*`), NOT slug-keyed. We gate on a top-level
    // entry (`!entry.includes('/')`): for `index.html` the injected base equals the document
    // dir (a no-op for relative refs, while the leading-slash rewrite anchors `/x` to the
    // root). A SUB-DIR entry (`pages/x.html`) is streamed UNCHANGED — its co-located relative
    // refs already resolve against their own dir via the document URL, and an artifact-root
    // base would wrongly re-root them. (A nested entry's root-relative ref keeps its
    // pre-§4b behavior; that rare case is out of scope.) Non-HTML bytes stream unchanged.
    if ((ext === '.html' || ext === '.htm') && !entry.includes('/')) {
      let html;
      try { html = fs.readFileSync(abs, 'utf8'); } catch { return res.status(404).json({ error: 'not found' }); }
      return res.send(injectHtmlBase(html, `/api/artifacts/file/${encodeURIComponent(id)}/`));
    }
    fs.createReadStream(abs).pipe(res);
  });

  // GET /api/artifacts/thumb/<id> — the cached thumb.png from the store (404 if none, so
  // the gallery/pills degrade to a type-badge metadata card — spec §17 backstop).
  router.get('/api/artifacts/thumb/:id', (req, res) => {
    const { id } = req.params;
    if (badSegment(id)) return res.status(400).json({ error: 'invalid or missing "id"' });
    const root = artifactStoreDir(id);
    const abs = path.join(root, 'thumb.png');
    if (!path.resolve(abs).startsWith(path.resolve(root) + path.sep)) {
      return res.status(403).json({ error: 'path escapes artifacts dir' });
    }
    let st;
    try { st = fs.statSync(abs); } catch { return res.status(404).json({ error: 'no thumbnail' }); }
    if (!st.isFile()) return res.status(404).json({ error: 'no thumbnail' });
    // Symlink-escape guard (parity with the file route): a thumb.png symlinked outside
    // the store dir must not be streamed.
    try {
      const real = fs.realpathSync(abs);
      const realRoot = fs.realpathSync(root);
      if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
        return res.status(403).json({ error: 'symlink escapes artifacts dir' });
      }
    } catch { return res.status(404).json({ error: 'no thumbnail' }); }
    res.type('image/png');
    fs.createReadStream(abs).pipe(res);
  });

  return router;
}

module.exports = { artifactsRouter };
