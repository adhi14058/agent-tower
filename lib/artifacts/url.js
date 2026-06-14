// Meta-only `url` artifacts (Artifacts v2 live-server). A `url` artifact has NO entry
// file — it points at a localhost server the session started, rendered live in the tower
// via the /api/live reverse proxy. It shares the id-keyed store + reindexArtifact path
// with file artifacts, but goes through this dedicated register (the file path's staging
// + promoteBundle never runs for url type).
const fs = require('fs');
const { artifactId } = require('./id');
const { writeArtifactMeta, readArtifactMeta } = require('./meta');
const { artifactStoreDir } = require('../vault/layout');
const { reindexArtifact, getWebIndex } = require('../vault/webindex');
const { readSessionMeta } = require('../vault/meta'); // same helper registerArtifact uses (lib/vault/meta.js)

function registerUrlArtifact({ session, port }) {
  const p = Number(port);
  if (!session || !Number.isInteger(p) || p < 1 || p > 65535) {
    return { ok: false, code: 400, error: 'url artifact requires session + a valid port' };
  }
  const slug = `localhost-${p}`;
  const id = artifactId(session, slug);
  const meta0 = readSessionMeta(session) || {};
  const prior = readArtifactMeta(id);
  fs.mkdirSync(artifactStoreDir(id), { recursive: true });
  const meta = {
    id, slug, type: 'url', entry: null,
    url: `http://localhost:${p}`, port: p, live: true,
    title: prior && prior.title ? prior.title : `localhost:${p}`,
    createdBy: session,
    refs: prior && Array.isArray(prior.refs) && prior.refs.includes(session) ? prior.refs : [session],
    features: meta0.feature ? [meta0.feature] : [],
    created: (prior && prior.created) || Date.now(),
  };
  writeArtifactMeta(id, meta);
  reindexArtifact(id);
  return { ok: true, id, record: { ...meta, project: meta0.project || null, feature: meta0.feature || null, session } };
}

// Allowlist: ports backed by a LIVE url artifact (the proxy forwards ONLY these).
function livePorts() {
  const idx = getWebIndex();
  const set = new Set();
  for (const a of Object.values(idx.artifacts || {})) {
    if (a && a.type === 'url' && a.live !== false && a.port) set.add(Number(a.port));
  }
  return set;
}

module.exports = { registerUrlArtifact, livePorts };
