// Artifact registration (Artifacts v2). The agent (or the PostToolUse hook) STAGES the
// content files under FLEET_ARTIFACTS_DIR/<slug>/ (= artifactDir(session, slug)); this
// module is the structural side: it derives a deterministic id from (createdBy, slug),
// PROMOTES that staging bundle into the first-class store vault/artifacts/<id>/
// (promoteBundle), writes the artifact's meta.json, re-derives ONLY that artifact's
// web.json slice from disk (reindexArtifact), regenerates the server-owned roll-up, and
// returns the resolved record. The server route does the HTTP + broadcast.
//
// FLAT, id-keyed store: artifacts are first-class entities keyed by id, no longer owned
// by the staging session — project/feature are metadata FIELDS derived from the session's
// meta.json when not supplied by the caller (the session keeps a `refs`/`createdBy` link).
//
// INVARIANTS preserved: the server is the sole mutator of web.json + every roll-up
// (invariant 4); structural writes go through atomicWrite (invariant 12). We never
// hand-mutate the index's artifact map — reindexArtifact re-derives the slice from the
// promoted meta.json on disk.
const fs = require('fs');
const path = require('path');
const { artifactsDir, artifactDir } = require('../vault/layout');
const { reindexArtifact } = require('../vault/webindex'); // added in Task 3
const { readSessionMeta } = require('../vault/meta');
const { regenerateRollups } = require('./rollup');
const { typeOf } = require('./types');
const { artifactId } = require('./id');
const { readArtifactMeta, writeArtifactMeta, promoteBundle } = require('./meta');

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
  // url artifacts are meta-only and go through registerUrlArtifact (POST /api/artifacts/url),
  // never the file path here — keep the two registration paths cleanly separate.
  if (body && body.type === 'url') return { ok: false, code: 400, error: 'url artifacts use POST /api/artifacts/url' };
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

  // Staging bundle the agent (or the PostToolUse hook) wrote under FLEET_ARTIFACTS_DIR.
  const stagingDir = artifactDir(session, slug);            // sessions/<id>/artifacts/<slug>
  const stagingRoot = artifactsDir(session);
  const entryAbs = path.join(stagingDir, entry);

  // Path-traversal guard (resolve-based) on the STAGING dir.
  const resolvedDir = path.resolve(stagingDir);
  const resolvedRoot = path.resolve(stagingRoot);
  if (resolvedDir !== resolvedRoot && !resolvedDir.startsWith(resolvedRoot + path.sep)) {
    return { ok: false, code: 400, error: 'slug escapes the artifacts dir' };
  }
  let st;
  try { st = fs.statSync(entryAbs); } catch { st = null; }
  if (!st || !st.isFile()) {
    return { ok: false, code: 404, error: `artifact entry not found: ${slug}/${entry}` };
  }
  try {
    const realEntry = fs.realpathSync(entryAbs);
    const realRoot = fs.realpathSync(stagingRoot);
    if (!realEntry.startsWith(realRoot + path.sep)) {
      return { ok: false, code: 400, error: 'artifact escapes the artifacts dir' };
    }
  } catch { /* parent vanished mid-check */ }

  // Promote: deterministic id from (createdBy, slug); move the bundle into vault/artifacts/<id>/.
  const id = artifactId(session, slug);
  const prior = readArtifactMeta(id);
  promoteBundle(stagingDir, id);
  const meta = {
    id, slug, type, entry, title,
    createdBy: session,
    refs: prior && Array.isArray(prior.refs) && prior.refs.includes(session) ? prior.refs : [session],
    features: prior && Array.isArray(prior.features) && feature && prior.features.includes(feature)
      ? prior.features : (feature ? [feature] : []),
    created: (prior && prior.created) || Date.now(),
  };
  writeArtifactMeta(id, meta);

  // Remember the agent-derived title for the roll-ups + the per-session/gallery feed
  // (keyed by id; set BEFORE regenerateRollups so the just-registered title is present).
  titleFor[id] = { title, entry };

  // Re-derive this artifact's web.json slice from disk + persist; regenerate roll-ups.
  reindexArtifact(id);
  regenerateRollups({ project, feature, session }, titleFor);

  return { ok: true, id, record: { ...meta, project, feature, session }, scope: { project, feature, session } };
}

module.exports = { registerArtifact, validate, titleFor };
