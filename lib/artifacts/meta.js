const fs = require('fs');
const path = require('path');
const { artifactStoreDir, artifactMetaPath } = require('../vault/layout');
const { atomicWrite } = require('../vault/atomic');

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

module.exports = { readArtifactMeta, writeArtifactMeta, promoteBundle };
