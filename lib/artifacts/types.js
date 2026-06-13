// Multi-type artifact detection (Plan 4 §1.1) — the SINGLE source of truth for which
// artifact `entry` filenames are supported and what render-type each maps to. Shared by
// the web-index detector (webindex.js), registration (index.js), serving (serve.js), and
// the thumbnail renderer (thumbnail.js) so type detection never drifts across them.
//
// An artifact is `sessions/<id>/artifacts/<slug>/<entry>` where `entry` defaults to
// index.html and may also be markdown / json / svg / an image. `typeOf` returns null for
// anything unsupported (registration rejects it; the entry-pick skips it).
const path = require('path');

const SUPPORTED = {
  '.html': 'html', '.htm': 'html',
  '.md': 'md', '.markdown': 'md',
  '.json': 'json',
  '.svg': 'svg',
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.gif': 'image', '.webp': 'image',
};

// typeOf('report.md') -> 'md'; typeOf('x.exe') -> null. Case-insensitive on the ext.
function typeOf(entry) {
  if (typeof entry !== 'string' || entry.length === 0) return null;
  return SUPPORTED[path.extname(entry).toLowerCase()] || null;
}

module.exports = { SUPPORTED, typeOf };
