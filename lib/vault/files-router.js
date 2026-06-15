// Vault file routes (Task 9): GET/PUT/DELETE /api/vault/* — read a file/listing,
// write/overwrite via the atomic writer, delete. All rooted at VAULT_ROOT with
// path-traversal protection (invariant 5 applied to the file API): the resolved
// path must stay inside VAULT_ROOT (../, absolute paths, and symlink escapes 403).
const express = require('express');
const fs = require('fs');
const path = require('path');
const { VAULT_ROOT } = require('./paths');
const { atomicWrite } = require('./atomic');

// Resolve a client-supplied vault-relative path safely. Returns an absolute path
// guaranteed inside VAULT_ROOT, or null if it escapes. NOTE: Express has already
// URL-decoded req.params[0] (e.g. %2e%2e%2f -> ../), so we do NOT decode again.
function safeResolve(rel) {
  rel = rel || '';
  // Resolve against VAULT_ROOT; a leading ./ forces "relative", so an absolute or
  // ../-laden input still resolves and is then prefix-checked below.
  const abs = path.resolve(VAULT_ROOT, '.' + path.sep + rel);
  const root = VAULT_ROOT;
  if (abs !== root && !abs.startsWith(root + path.sep)) return null;
  // Symlink-escape guard: if the path (or its existing parent) realpaths outside
  // the root, reject. Walk up to the nearest existing ancestor.
  let probe = abs;
  while (probe !== root && !fs.existsSync(probe)) probe = path.dirname(probe);
  try {
    const real = fs.realpathSync(probe);
    const realRoot = fs.realpathSync(root);
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) return null;
  } catch { /* probe vanished mid-check — fall through to the prefix guard above */ }
  return abs;
}

// Structural-lock guard (Theme 2b): web.json, any meta.json, the scope root dirs, and
// the memory/feature + memory/project roots are READ-ONLY for every mutating verb
// (PUT/DELETE/POST/PATCH). Their CONTENTS (freeform notes/assets) stay mutable.
// NOTE: digest.md is DELIBERATELY NOT locked (it diverges from the plan's literal
// isStructural): the pinned/editable-digest feature writes digest.md through this same
// route (memory-ui.spec.js + the <!-- pinned --> stance in CLAUDE.md), so locking it
// would break that shipped behavior. The client mirrors this rule in VaultPage's
// isStructuralClient — keep the two in sync.
const SCOPE_ROOTS = new Set(['features', 'sessions', 'artifacts', 'memory', 'preferences', 'assets']);
function isStructural(rel) {
  const parts = String(rel || '').split('/').filter(Boolean);
  const base = parts[parts.length - 1] || '';
  if (rel === 'web.json' || base === 'meta.json') return true;
  if (parts.length === 1 && SCOPE_ROOTS.has(parts[0])) return true;
  if (parts.length === 2 && parts[0] === 'memory' && (parts[1] === 'feature' || parts[1] === 'project')) return true;
  return false;
}

// ─── §8e scope browser: scope id → on-disk root (vault-rel) ───────────────────
// The vault is flat (scope is a field, not a path), so the scope rail abstracts the
// physical tree into meaning. Each scope maps to the vault-rel root the middle tree
// drills from; drill-down reuses the plain GET /api/vault/<dir> dir listing.
//   sessions    → sessions/        (session dirs, UUID→name resolved client-side §3c)
//   features    → features/        (feature dirs + digest.md)
//   memory      → memory/          (all layers: memory/feature, memory/project)
//   projects    → memory/project/  (project-scoped memory + digests)
//   preferences → preferences/     (preference notes + proposed/ + digest.md)
//   artifacts   → artifacts/        (first-class promoted artifact store, id-keyed)
//   archived    → features/_archive (merge-op archived features; may be absent → empty)
// Overlap between `memory` and `projects` is intentional — scopes are VIEWS, not a
// partition of disk (recorded in the P8 progress file).
const SCOPE_ROOT_MAP = {
  sessions: 'sessions',
  features: 'features',
  memory: 'memory',
  projects: 'memory/project',
  preferences: 'preferences',
  artifacts: 'artifacts',
  archived: 'features/_archive',
};

// §8a plumbing filter: the per-session delta inbox (`pending.md`), stray atomic-write
// temp files (`*.tmp`), and the per-session `artifacts/` STAGING dir are NOISE in the tree
// — hidden by default, revealed by ?system=1. (Artifacts are promoted into the first-class
// vault/artifacts/ store; browse them via the Artifacts scope. The staging dir left behind a
// session is internal — often empty after promotion.)
function isPlumbing(name, parentRel) {
  if (name === 'pending.md' || name.endsWith('.tmp')) return true;
  if (name === 'artifacts' && /^sessions\/[^/]+$/.test(parentRel || '')) return true;
  return false;
}
function filterPlumbing(entries, showSystem, parentRel) {
  if (showSystem) return entries;
  return entries.filter((e) => !isPlumbing(e.name, parentRel));
}

function filesRouter() {
  const router = express.Router();

  // GET /api/vault/scope/:scope — §8e scope listing. Returns { scope, path, entries }
  // for the scope's on-disk root, with §8a plumbing hidden by default (?system=1 reveals).
  // A scope whose root does not exist (e.g. `archived` on a vault that never merged a
  // feature) returns an empty listing rather than 404, so the tree shows an empty state.
  router.get('/api/vault/scope/:scope', (req, res) => {
    const root = SCOPE_ROOT_MAP[req.params.scope];
    if (root == null) return res.status(404).json({ error: 'unknown scope' });
    const abs = safeResolve(root);
    if (!abs) return res.status(403).json({ error: 'path escapes vault root' });
    let entries = [];
    try {
      if (fs.statSync(abs).isDirectory()) {
        entries = fs.readdirSync(abs, { withFileTypes: true }).map((e) => ({
          name: e.name, type: e.isDirectory() ? 'dir' : 'file',
        }));
      }
    } catch { /* root absent → empty listing */ }
    entries = filterPlumbing(entries, !!req.query.system, root);
    return res.json({ scope: req.params.scope, path: root, entries });
  });

  // GET /api/vault/* — file contents { path, content } or dir listing { path, entries }.
  router.get('/api/vault/*', (req, res) => {
    const rel = req.params[0];
    const abs = safeResolve(rel);
    if (!abs) return res.status(403).json({ error: 'path escapes vault root' });
    let st;
    try { st = fs.statSync(abs); } catch { return res.status(404).json({ error: 'not found' }); }
    if (st.isDirectory()) {
      let entries = fs.readdirSync(abs, { withFileTypes: true }).map((e) => ({
        name: e.name, type: e.isDirectory() ? 'dir' : 'file',
      }));
      // §8a: hide plumbing on drill-down too (?system=1 reveals). Pass the parent rel so the
      // per-session staging `artifacts/` dir is hidden when listing a `sessions/<id>` dir.
      entries = filterPlumbing(entries, !!req.query.system, rel);
      return res.json({ path: rel, entries });
    }
    // ?raw=1 — return raw bytes with a Content-Type from the extension (fixes images
    // and the html iframe that previously received JSON instead of rendered HTML).
    if (req.query.raw) {
      const MIME = {
        '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
        '.webp': 'image/webp', '.svg': 'image/svg+xml', '.html': 'text/html; charset=utf-8',
        '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
        '.txt': 'text/plain; charset=utf-8', '.pdf': 'application/pdf',
        '.csv': 'text/csv; charset=utf-8', '.avif': 'image/avif',
      };
      const ext = path.extname(abs).toLowerCase();
      res.type(MIME[ext] || 'application/octet-stream');
      return res.send(fs.readFileSync(abs)); // Buffer — correct bytes + Content-Type
    }
    const content = fs.readFileSync(abs, 'utf8');
    return res.json({ path: rel, content });
  });

  // PUT /api/vault/* — body { content }; atomic write (temp+rename), parents created.
  router.put('/api/vault/*', (req, res) => {
    const rel = req.params[0];
    const abs = safeResolve(rel);
    if (!abs) return res.status(403).json({ error: 'path escapes vault root' });
    if (isStructural(rel)) return res.status(403).json({ error: 'structural path is locked' });
    const { content } = req.body || {};
    if (typeof content !== 'string') return res.status(400).json({ error: 'content (string) is required' });
    try { atomicWrite(abs, content); }
    catch (e) { return res.status(500).json({ error: `write failed: ${e.message}` }); }
    res.json({ ok: true, path: rel });
  });

  // DELETE /api/vault/* — remove the file. 404 if absent.
  router.delete('/api/vault/*', (req, res) => {
    const rel = req.params[0];
    const abs = safeResolve(rel);
    if (!abs) return res.status(403).json({ error: 'path escapes vault root' });
    if (isStructural(rel)) return res.status(403).json({ error: 'structural path is locked' });
    if (!fs.existsSync(abs)) return res.status(404).json({ error: 'not found' });
    try { fs.unlinkSync(abs); }
    catch (e) { return res.status(500).json({ error: `delete failed: ${e.message}` }); }
    res.json({ ok: true, path: rel });
  });

  // POST /api/vault/* — mkdir (recursive). Structural roots are locked.
  router.post('/api/vault/*', (req, res) => {
    const rel = req.params[0];
    const abs = safeResolve(rel);
    if (!abs) return res.status(403).json({ error: 'path escapes vault root' });
    if (isStructural(rel)) return res.status(403).json({ error: 'structural path is locked' });
    try { fs.mkdirSync(abs, { recursive: true }); }
    catch (e) { return res.status(500).json({ error: `mkdir failed: ${e.message}` }); }
    res.json({ ok: true, path: rel });
  });

  // PATCH /api/vault/* — move/rename to body.to (both sides guarded + non-structural).
  router.patch('/api/vault/*', (req, res) => {
    const rel = req.params[0];
    const to = (req.body || {}).to;
    const from = safeResolve(rel);
    const dest = typeof to === 'string' ? safeResolve(to) : null;
    if (!from || !dest) return res.status(403).json({ error: 'path escapes vault root' });
    if (isStructural(rel) || isStructural(to)) return res.status(403).json({ error: 'structural path is locked' });
    if (!fs.existsSync(from)) return res.status(404).json({ error: 'not found' });
    try { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.renameSync(from, dest); }
    catch (e) { return res.status(500).json({ error: `move failed: ${e.message}` }); }
    res.json({ ok: true, from: rel, to });
  });

  return router;
}

module.exports = { filesRouter, safeResolve, isStructural, SCOPE_ROOT_MAP, isPlumbing };
