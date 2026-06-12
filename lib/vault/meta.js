// Per-session meta.json lifecycle (spec §4 verbatim shape). project/feature are
// encoded in the folder path (scope), not stored as fields.
const fs = require('fs');
const path = require('path');
const { scopePath } = require('./paths');
const { atomicWriteJSON } = require('./atomic');

function metaPath(scope) {
  return path.join(scopePath(scope), 'meta.json');
}

function readMeta(scope) {
  try { return JSON.parse(fs.readFileSync(metaPath(scope), 'utf8')); }
  catch { return null; }
}

function writeMeta(scope, meta) {
  atomicWriteJSON(metaPath(scope), meta);
}

// eslint-disable-next-line no-unused-vars -- project/feature are part of the
// documented signature (callers pass them) but live in the path, not the object.
function defaultMeta({ id, name, cwd, project, feature }) {
  return {
    id,
    name,
    name_source: 'default',
    tags: [],
    status: 'active',
    cost: null,
    cwd,
    transcriptId: null,
    added_dirs: [],
    shareMemory: false,
    createdAt: Date.now(),
  };
}

module.exports = { metaPath, readMeta, writeMeta, defaultMeta };
