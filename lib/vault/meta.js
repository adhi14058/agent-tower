// Session + feature meta.json lifecycle for the flat, scope-as-data vault (spec v4
// §0.2/§0.3). project/feature are now explicit FIELDS, not path ancestors.
const fs = require('fs');
const { sessionMetaPath, featureMetaPath, featureDir } = require('./layout');
const { slugify } = require('./paths');
const { atomicWriteJSON } = require('./atomic');

// — session meta —
function readSessionMeta(id) {
  try { return JSON.parse(fs.readFileSync(sessionMetaPath(id), 'utf8')); }
  catch { return null; }
}
function writeSessionMeta(id, meta) {
  atomicWriteJSON(sessionMetaPath(id), meta);
}
// The §0.3 verbatim session shape. feature=fid, project=pseg, slug from the name.
function defaultSessionMeta({ id, name, feature, project, cwd, transcriptId = null, status = 'active' }) {
  return {
    id,
    name,
    name_source: 'default',
    slug: slugify(name),
    feature,
    project,
    cwd,
    added_dirs: [],
    tags: [],
    status,
    cost: null,
    transcriptId,
    shareMemory: false,
    archived: false,
    memCursor: {},
    created: Date.now(),
  };
}

// — feature meta —
function readFeatureMeta(fid) {
  try { return JSON.parse(fs.readFileSync(featureMetaPath(fid), 'utf8')); }
  catch { return null; }
}
function writeFeatureMeta(fid, meta) {
  atomicWriteJSON(featureMetaPath(fid), meta);
}
// The §0.2 verbatim feature shape.
function defaultFeatureMeta({ name, fid, nextIndex = 1, created = Date.now() }) {
  const id = fid || slugify(name);
  return {
    id,
    name,
    slug: id,
    projects: [],
    pinnedProjects: [],
    nextIndex,
    created,
  };
}

// Deterministically allocate a stable fid for a feature name (spec §0.4). slugify,
// then walk numeric suffixes on a real on-disk collision with a DIFFERENT name.
// Returns the fid; does NOT create the feature dir (caller writes meta).
function allocateFid(name) {
  const base = slugify(name);
  let fid = base;
  let n = 2;
  // collision only when an existing feature dir holds a DIFFERENT name
  for (;;) {
    const existing = readFeatureMeta(fid);
    if (!existing) return fid;                 // free
    if (existing.name === name) return fid;    // same feature — reuse
    fid = `${base}-${n++}`;                     // taken by another name — suffix
  }
}

// Monotonic session counter for a feature (spec §6). Returns the CURRENT nextIndex
// (the value to use for the new session's index) and persists nextIndex+1. The ONLY
// writer of nextIndex — never decremented, so deleting a session never reuses an index.
function bumpNextIndex(fid) {
  let meta = readFeatureMeta(fid);
  if (!meta) meta = defaultFeatureMeta({ name: fid, fid });
  const n = meta.nextIndex || 1;
  meta.nextIndex = n + 1;
  writeFeatureMeta(fid, meta);
  return n;
}

// Ensure a feature dir + meta exist (idempotent); returns the meta.
function ensureFeature(name, fid) {
  const id = fid || allocateFid(name);
  let meta = readFeatureMeta(id);
  if (!meta) {
    fs.mkdirSync(featureDir(id), { recursive: true });
    meta = defaultFeatureMeta({ name, fid: id });
    writeFeatureMeta(id, meta);
  }
  return meta;
}

module.exports = {
  readSessionMeta, writeSessionMeta, defaultSessionMeta,
  readFeatureMeta, writeFeatureMeta, defaultFeatureMeta,
  allocateFid, bumpNextIndex, ensureFeature,
};
