const fs = require('fs');
const path = require('path');
const { artifactStoreDir, artifactMetaPath } = require('../vault/layout');
const { atomicWrite } = require('../vault/atomic');
const { readSessionMeta } = require('../vault/meta');     // same source registerArtifact uses (verified: lib/vault/meta.js)
const { reindexArtifact } = require('../vault/webindex');

function readArtifactMeta(aid) {
  try { return JSON.parse(fs.readFileSync(artifactMetaPath(aid), 'utf8')); } catch { return null; }
}

function writeArtifactMeta(aid, meta) {
  atomicWrite(artifactMetaPath(aid), JSON.stringify(meta, null, 2));
}

// Move a staged slug dir (sessions/<sid>/artifacts/<slug>/) into vault/artifacts/<aid>/,
// replacing any prior bundle (idempotent re-register). Same filesystem → rename is atomic.
function promoteBundle(stagingDir, aid) {
  const dest = artifactStoreDir(aid);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(stagingDir, dest);
  return dest;
}

// Append a session (+ its feature) or a bare feature to an artifact's refs/features.
function addRef(aid, { session, feature } = {}) {
  const meta = readArtifactMeta(aid);
  if (!meta) return { ok: false, code: 404, error: 'no such artifact' };
  meta.refs = Array.isArray(meta.refs) ? meta.refs : [meta.createdBy];
  meta.features = Array.isArray(meta.features) ? meta.features : [];
  let fid = feature || null;
  if (session) {
    if (!meta.refs.includes(session)) meta.refs.push(session);
    const sm = readSessionMeta(session) || {};
    if (sm.feature) fid = sm.feature;
  }
  if (fid && !meta.features.includes(fid)) meta.features.push(fid);
  writeArtifactMeta(aid, meta);
  reindexArtifact(aid);
  return { ok: true, meta };
}

module.exports = { readArtifactMeta, writeArtifactMeta, promoteBundle, addRef };
