// The manifest is DERIVED, never authoritative (invariant 12): rebuilt by scanning
// the vault on startup, so a crash mid-write costs nothing. It indexes files,
// artifacts, notes, and [[backlinks]] for fast lookup by sibling plans.
const fs = require('fs');
const path = require('path');
const { VAULT_ROOT } = require('./paths');
const { atomicWriteJSON } = require('./atomic');

const MANIFEST_PATH = path.join(VAULT_ROOT, 'manifest.json');

function emptyManifest() { return { artifacts: {}, backlinks: {}, files: {}, notes: {}, sessions: {} }; }

let current = emptyManifest();

function getManifest() { return current; }

function walk(dir, fn) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch { return; } // missing dir (e.g. first boot) -> nothing to index
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs, fn);
    else if (e.isFile()) fn(abs);
  }
}

// Title from a leading YAML frontmatter `title:`; else the filename. Never synthesize prose.
function noteTitle(abs) {
  try {
    const head = fs.readFileSync(abs, 'utf8').slice(0, 4096);
    const m = head.match(/^---[\s\S]*?\btitle:\s*(.+)$/m);
    if (m) return m[1].trim().replace(/^["']|["']$/g, '');
  } catch { /* ignore */ }
  return path.basename(abs, '.md');
}

const BACKLINK_RE = /\[\[([^\]]+)\]\]/g;
function backlinksOf(abs) {
  const out = [];
  try {
    const body = fs.readFileSync(abs, 'utf8');
    let m;
    while ((m = BACKLINK_RE.exec(body)) !== null) out.push(m[1].trim());
  } catch { /* ignore */ }
  return out;
}

// Derive scope segments from .../projects/<p>/features/<f>/sessions/<s>/...
function scopeOf(abs) {
  const rel = path.relative(VAULT_ROOT, abs).split(path.sep);
  const out = { project: null, feature: null, session: null };
  if (rel[0] === 'projects') out.project = rel[1] || null;
  if (rel[2] === 'features') out.feature = rel[3] || null;
  if (rel[4] === 'sessions') out.session = rel[5] || null;
  return out;
}

const ARTIFACT_RE = /sessions\/([^/]+)\/artifacts\/([^/]+)\/index\.html$/;
const NOTE_RE = /\/memory\/[^/]+\.md$/;
const META_RE = /(?:^|\/)projects\/([^/]+)\/features\/([^/]+)\/sessions\/([^/]+)\/meta\.json$/;

function indexFile(m, abs) {
  const rel = path.relative(VAULT_ROOT, abs);
  let st; try { st = fs.statSync(abs); } catch { return; }
  m.files[rel] = { size: st.size, mtime: st.mtimeMs };

  const sm = rel.match(META_RE);
  if (sm) {
    try {
      const meta = JSON.parse(fs.readFileSync(abs, 'utf8'));
      m.sessions[sm[3]] = { project: sm[1], feature: sm[2], meta };
    } catch { /* half-written / unreadable meta — skip; rebuilt next pass */ }
    return;
  }

  const am = rel.match(ARTIFACT_RE);
  if (am) { m.artifacts[`${am[1]}/${am[2]}`] = { path: rel }; return; }

  if (NOTE_RE.test(rel)) {
    const scope = scopeOf(abs);
    m.notes[rel] = {
      title: noteTitle(abs),
      scope: scope.session ? 'session' : scope.feature ? 'feature' : 'project',
      project: scope.project, feature: scope.feature, session: scope.session,
      superseded: false, supersededBy: null,
    };
    m.backlinks[rel] = backlinksOf(abs);
  }
}

function rebuildManifest() {
  const m = emptyManifest();
  // 1. discard interrupted writes (invariant 12 crash-safety)
  walk(VAULT_ROOT, (abs) => {
    if (abs.endsWith('.tmp')) { try { fs.unlinkSync(abs); } catch { /* ignore */ } }
  });
  // 2. index everything that's left
  walk(VAULT_ROOT, (abs) => { if (!abs.endsWith('.tmp')) indexFile(m, abs); });
  // 3. orphan reconcile: an artifact entry whose backing index.html vanished is dropped.
  //    (indexFile only adds entries for files that exist, so step 2 already excludes
  //    missing backings; this guards meta.json referencing a half-written artifact.)
  for (const [key, a] of Object.entries(m.artifacts)) {
    if (!fs.existsSync(path.join(VAULT_ROOT, a.path))) delete m.artifacts[key];
  }
  current = m;
  return current;
}

// Re-derive one subtree, merging into the in-memory manifest (no full walk).
function reindexScope(absScopePath) {
  walk(absScopePath, (abs) => {
    if (abs.endsWith('.tmp')) { try { fs.unlinkSync(abs); } catch { /* ignore */ } return; }
    indexFile(current, abs);
  });
  return current;
}

function writeManifest(manifest) {
  atomicWriteJSON(MANIFEST_PATH, manifest || current);
}

module.exports = { getManifest, rebuildManifest, writeManifest, reindexScope };
