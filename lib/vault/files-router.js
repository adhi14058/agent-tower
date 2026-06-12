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

function filesRouter() {
  const router = express.Router();

  // GET /api/vault/* — file contents { path, content } or dir listing { path, entries }.
  router.get('/api/vault/*', (req, res) => {
    const rel = req.params[0];
    const abs = safeResolve(rel);
    if (!abs) return res.status(403).json({ error: 'path escapes vault root' });
    let st;
    try { st = fs.statSync(abs); } catch { return res.status(404).json({ error: 'not found' }); }
    if (st.isDirectory()) {
      const entries = fs.readdirSync(abs, { withFileTypes: true }).map((e) => ({
        name: e.name, type: e.isDirectory() ? 'dir' : 'file',
      }));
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
        '.txt': 'text/plain; charset=utf-8',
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
    if (!fs.existsSync(abs)) return res.status(404).json({ error: 'not found' });
    try { fs.unlinkSync(abs); }
    catch (e) { return res.status(500).json({ error: `delete failed: ${e.message}` }); }
    res.json({ ok: true, path: rel });
  });

  return router;
}

module.exports = { filesRouter, safeResolve };
