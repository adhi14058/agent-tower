// Safe list/read rooted at a session's cwd. Path-traversal guarded like the vault
// files-router: the resolved path must stay inside the session cwd.
const fs = require('fs');
const path = require('path');

function safeResolve(root, rel) {
  rel = rel || '';
  const abs = path.resolve(root, '.' + path.sep + rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) return null;
  let probe = abs;
  while (probe !== root && !fs.existsSync(probe)) probe = path.dirname(probe);
  try {
    const real = fs.realpathSync(probe), realRoot = fs.realpathSync(root);
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) return null;
  } catch { /* fall through */ }
  return abs;
}

// Skip noisy dirs in listings.
const SKIP = new Set(['.git', 'node_modules', '.DS_Store']);

function listDir(root, rel) {
  const abs = safeResolve(root, rel);
  if (!abs) return null;
  let st;
  try { st = fs.statSync(abs); } catch { return null; }
  if (!st.isDirectory()) return null;
  return fs.readdirSync(abs, { withFileTypes: true })
    .filter((e) => !SKIP.has(e.name))
    .map((e) => ({ name: e.name, type: e.isDirectory() ? 'dir' : 'file' }))
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
}

function readFileSafe(root, rel, maxBytes = 512 * 1024) {
  const abs = safeResolve(root, rel);
  if (!abs) return null;
  let st;
  try { st = fs.statSync(abs); } catch { return null; }
  if (st.isDirectory()) return null;
  const fd = fs.openSync(abs, 'r');
  const buf = Buffer.alloc(maxBytes);
  let bytesRead;
  try { bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0); }
  finally { fs.closeSync(fd); }
  const truncated = st.size > maxBytes;
  return { content: buf.slice(0, bytesRead).toString('utf8'), truncated, bytes: st.size };
}

module.exports = { listDir, readFileSafe };
