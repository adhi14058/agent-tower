// Artifact registration (Plan 3, Task 1). The artifact's content files are ALREADY
// on disk under FLEET_ARTIFACTS_DIR/<slug>/ (written by the skill or a Write/Edit
// tool); this module is the structural side: it re-derives the web.json subtree from
// disk (reindexSession), regenerates the server-owned roll-up, and returns the
// resolved record. The server.js handler does the HTTP + broadcast.
//
// FLAT vault (spec v4): the artifact dir is artifactDir(session, slug) — no
// project/feature in the path. project/feature are derived from the session's
// meta.json when not supplied by the caller (they're metadata FIELDS now).
//
// INVARIANTS preserved: the server is the sole mutator of web.json + every roll-up
// (invariant 4); structural writes go through Plan 1's atomicWrite / reindexSession
// (invariant 12). We never hand-mutate the index's artifact map — reindexSession
// re-derives it from the files that exist on disk.
const fs = require('fs');
const path = require('path');
const { artifactsDir, artifactDir } = require('../vault/layout');
const { reindexSession, getWebIndex } = require('../vault/webindex');
const { readSessionMeta } = require('../vault/meta');
const { regenerateRollups } = require('./rollup');
const { typeOf } = require('./types');

// Agent-derived titles aren't stored in the index (which keeps a slug-fallback title),
// so keep them in a process-local side map keyed "<session>/<slug>" -> { title, entry }.
// The roll-up generator reads this to show human titles; it falls back to the slug
// when absent (e.g. after a restart). This does NOT make the index non-derivable —
// web.json is still rebuilt from disk; only the optional title decoration is held
// here, transient by design.
const titleFor = Object.create(null);

// A path segment is safe if it's a non-empty string with no separators / traversal.
function badSegment(s) {
  return typeof s !== 'string' || s.length === 0 || /[\/\\]/.test(s) || s === '.' || s === '..'
    || s.split(/[\/\\]/).includes('..');
}

// Validate the body; returns { ok:false, code, error } or { ok:true, value }.
// session + slug are REQUIRED; project + feature are OPTIONAL (derived from session
// meta when absent) but validated as segments when present.
function validate(body) {
  const { session, slug } = body || {};
  for (const [k, v] of Object.entries({ session, slug })) {
    if (badSegment(v)) return { ok: false, code: 400, error: `invalid or missing "${k}"` };
  }
  for (const k of ['project', 'feature']) {
    if (body[k] != null && badSegment(body[k])) {
      return { ok: false, code: 400, error: `invalid "${k}"` };
    }
  }
  let entry = body.entry == null ? 'index.html' : body.entry;
  if (typeof entry !== 'string' || entry.length === 0) entry = 'index.html';
  // entry is a RELATIVE file under the artifact dir — reject absolute / traversal.
  if (path.isAbsolute(entry) || entry.split(/[\/\\]/).includes('..')) {
    return { ok: false, code: 400, error: 'invalid "entry"' };
  }
  // Multi-type (Plan 4 §1.1): the entry must be a supported artifact type.
  const type = typeOf(entry);
  if (!type) return { ok: false, code: 400, error: `unsupported "entry" type: ${entry}` };
  const source = body.source === 'hook' ? 'hook' : 'skill';
  const title = typeof body.title === 'string' && body.title.length ? body.title : slug;
  return { ok: true, value: { project: body.project || null, feature: body.feature || null, session, slug, entry, type, title, source } };
}

// Register (or re-register — idempotent) an on-disk artifact. Returns
// { ok:true, record, scope } or { ok:false, code, error }.
function registerArtifact(body) {
  const v = validate(body);
  if (!v.ok) return v;
  let { project, feature } = v.value;
  const { session, slug, entry, type, title } = v.value;

  // project/feature are metadata fields now — derive from session meta when absent.
  if (project == null || feature == null) {
    const meta = readSessionMeta(session) || {};
    if (project == null) project = meta.project || null;
    if (feature == null) feature = meta.feature || null;
  }

  const artifactsRoot = artifactsDir(session);
  const dir = artifactDir(session, slug);
  const entryAbs = path.join(dir, entry);

  // Path-traversal guard: the resolved artifact dir + entry must stay inside the
  // session's artifacts/ dir (defends against `..`, absolute, and symlink escapes).
  const resolvedDir = path.resolve(dir);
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

  // Remember the agent-derived title for the roll-ups + the per-session/gallery feed.
  titleFor[`${session}/${slug}`] = { title, entry };

  // Re-derive this session's subtree from disk (meta + artifacts) and persist web.json
  // (reindexSession writes the index durably via atomicWrite — invariant 12). The hint
  // carries the just-registered entry so the multi-type entry-pick records it even when
  // a stray index.html also sits in the slug dir (Plan 4 §1.2 precedence b).
  reindexSession(session, { slug, entry });

  // Regenerate the server-owned roll-ups (best-effort; never fails registration).
  regenerateRollups({ project, feature, session }, titleFor);

  const m = getWebIndex();
  const key = `${session}/${slug}`;
  const rec = m.artifacts[key] || {};
  const record = {
    project, feature, session, slug, entry, type, title,
    key,
    path: rec.path || null,
    thumb: rec.thumb || null,
    dir,
  };
  return { ok: true, record, scope: { project, feature, session } };
}

module.exports = { registerArtifact, validate, titleFor };
