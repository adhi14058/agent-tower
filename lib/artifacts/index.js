// Artifact registration (Plan 3, Task 1). The artifact's content files are ALREADY
// on disk under FLEET_ARTIFACTS_DIR/<slug>/ (written by the skill or a Write/Edit
// tool); this module is the structural side: it re-derives the manifest subtree from
// disk (Plan 1's reindexScope), regenerates the four server-owned roll-ups, and
// returns the resolved record. The server.js handler does the HTTP + broadcast.
//
// INVARIANTS preserved: the server is the sole mutator of manifest.json + every
// roll-up index.html (invariant 4); structural writes go through Plan 1's atomicWrite
// / reindexScope (invariant 12). We never hand-mutate the manifest's artifact map —
// reindexScope re-derives it from the files that exist on disk.
const fs = require('fs');
const path = require('path');
const { scopePath } = require('../vault/paths');
const { reindexScope, getManifest, writeManifest } = require('../vault/manifest');
const { regenerateRollups } = require('./rollup');

// Agent-derived titles aren't stored in the manifest (which only keeps { path }), so
// keep them in a process-local side map keyed "<session>/<slug>" -> { title, entry }.
// The roll-up generator reads this to show human titles; it falls back to the slug
// when absent (e.g. after a restart). This does NOT make the manifest non-derivable —
// the manifest is still rebuilt from disk; only the optional title decoration is held
// here, transient by design.
const titleFor = Object.create(null);

// A path segment is safe if it's a non-empty string with no separators / traversal.
function badSegment(s) {
  return typeof s !== 'string' || s.length === 0 || /[\/\\]/.test(s) || s === '.' || s === '..'
    || s.split(/[\/\\]/).includes('..');
}

// Validate the body; returns { ok:false, code, error } or { ok:true, value }.
function validate(body) {
  const { project, feature, session, slug } = body || {};
  for (const [k, v] of Object.entries({ project, feature, session, slug })) {
    if (badSegment(v)) return { ok: false, code: 400, error: `invalid or missing "${k}"` };
  }
  let entry = body.entry == null ? 'index.html' : body.entry;
  if (typeof entry !== 'string' || entry.length === 0) entry = 'index.html';
  // entry is a RELATIVE file under the artifact dir — reject absolute / traversal.
  if (path.isAbsolute(entry) || entry.split(/[\/\\]/).includes('..')) {
    return { ok: false, code: 400, error: 'invalid "entry"' };
  }
  const source = body.source === 'hook' ? 'hook' : 'skill';
  const title = typeof body.title === 'string' && body.title.length ? body.title : slug;
  return { ok: true, value: { project, feature, session, slug, entry, title, source } };
}

// Register (or re-register — idempotent) an on-disk artifact. Returns
// { ok:true, record, scope } or { ok:false, code, error }.
function registerArtifact(body) {
  const v = validate(body);
  if (!v.ok) return v;
  const { project, feature, session, slug, entry, title } = v.value;

  const sessionScope = scopePath({ project, feature, session });
  const artifactsRoot = path.join(sessionScope, 'artifacts');
  const artifactDir = path.join(artifactsRoot, slug);
  const entryAbs = path.join(artifactDir, entry);

  // Path-traversal guard: the resolved artifact dir + entry must stay inside the
  // session's artifacts/ dir (defends against `..`, absolute, and symlink escapes).
  const resolvedDir = path.resolve(artifactDir);
  const resolvedRoot = path.resolve(artifactsRoot);
  if (resolvedDir !== resolvedRoot && !resolvedDir.startsWith(resolvedRoot + path.sep)) {
    return { ok: false, code: 400, error: 'slug escapes the artifacts dir' };
  }
  // The artifact's content must already exist on disk.
  let st;
  try { st = fs.statSync(entryAbs); } catch { st = null; }
  if (!st || !st.isFile()) {
    return { ok: false, code: 404, error: `artifact entry not found: ${slug}/${entry}` };
  }
  // Symlink-escape guard via realpath (the entry exists, so this resolves).
  try {
    const realEntry = fs.realpathSync(entryAbs);
    const realRoot = fs.realpathSync(artifactsRoot);
    if (!realEntry.startsWith(realRoot + path.sep)) {
      return { ok: false, code: 400, error: 'artifact escapes the artifacts dir' };
    }
  } catch { /* parent vanished mid-check — fall through to the prefix guards above */ }

  // Remember the agent-derived title for the roll-ups.
  titleFor[`${session}/${slug}`] = { title, entry };

  // Re-derive the manifest subtree from disk (no full walk), then persist it so the
  // on-disk manifest.json reflects the new artifact (reindexScope only updates the
  // in-memory copy; writeManifest renders it durable via atomicWrite).
  reindexScope(sessionScope);
  try { writeManifest(); } catch { /* manifest is derived; a failed write is non-fatal */ }

  // Regenerate the four server-owned roll-ups bottom-up (session→feature→project→root).
  regenerateRollups({ project, feature, session }, titleFor);

  const m = getManifest();
  const key = `${session}/${slug}`;
  const record = {
    project, feature, session, slug, entry, title,
    key,
    path: m.artifacts[key] ? m.artifacts[key].path : null,
    dir: artifactDir,
  };
  return { ok: true, record, scope: { project, feature, session } };
}

module.exports = { registerArtifact, validate, titleFor };
