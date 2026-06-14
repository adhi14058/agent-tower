// The SINGLE source of flat vault paths (spec v4 §0.8). Every consumer (notes,
// digest, context, recall, rollup, ops handlers, routes) resolves vault paths
// through here — no module string-joins a vault path itself. Pure path joins, no I/O.
//
// Scope is data: feature notes/digest are keyed by `fid`, project by `pseg`,
// preferences is flat. Digest placement is asymmetric per §5: the FEATURE digest is
// co-located with feature meta (features/<fid>/digest.md) while project/preferences
// digests head their note dirs (memory/project/<pseg>/digest.md, preferences/digest.md).
const path = require('path');
const { VAULT_ROOT, sanitizeSeg } = require('./paths');

const j = (...p) => path.join(VAULT_ROOT, ...p);

// — features —
function featureDir(fid) { return j('features', sanitizeSeg(fid)); }
function featureMetaPath(fid) { return path.join(featureDir(fid), 'meta.json'); }

// — sessions —
function sessionDir(id) { return j('sessions', sanitizeSeg(id)); }
function sessionMetaPath(id) { return path.join(sessionDir(id), 'meta.json'); }
function pendingPath(id) { return path.join(sessionDir(id), 'pending.md'); } // Plan 2 delta buffer
function artifactsDir(id) { return path.join(sessionDir(id), 'artifacts'); }
function artifactDir(id, slug) { return path.join(artifactsDir(id), sanitizeSeg(slug)); }

// Artifacts v2 store (first-class, id-keyed). `artifactsDir(id)`/`artifactDir(id,slug)`
// above remain the per-session STAGING dir (FLEET_ARTIFACTS_DIR); these are the promoted home.
function artifactStoreRoot() { return j('artifacts'); }                       // vault/artifacts
function artifactStoreDir(aid) { return path.join(artifactStoreRoot(), sanitizeSeg(aid)); }
function artifactMetaPath(aid) { return path.join(artifactStoreDir(aid), 'meta.json'); }

// — memory (notes live here, keyed by scope+key) —
// feature → memory/feature/<fid>, project → memory/project/<pseg>, preferences → preferences/
function memoryDir(scope, key) {
  switch (scope) {
    case 'feature': return j('memory', 'feature', sanitizeSeg(key));
    case 'project': return j('memory', 'project', sanitizeSeg(key));
    case 'preferences': return j('preferences');
    default: throw new Error(`unknown memory scope: ${scope}`);
  }
}
function archiveDir(scope, key) { return path.join(memoryDir(scope, key), '_archive'); }

// — digests (asymmetric, see header) —
function digestPath(scope, key) {
  switch (scope) {
    case 'feature': return path.join(featureDir(key), 'digest.md');
    case 'project': return path.join(memoryDir('project', key), 'digest.md');
    case 'preferences': return j('preferences', 'digest.md');
    default: throw new Error(`unknown digest scope: ${scope}`);
  }
}

// — misc —
function proposedDir() { return j('preferences', 'proposed'); }
function assetsDir() { return j('assets'); }
function rollupsDir() { return j('assets', 'rollups'); } // Plan 4 project/root roll-ups
function webJsonPath() { return j('web.json'); }

module.exports = {
  VAULT_ROOT,
  featureDir, featureMetaPath,
  sessionDir, sessionMetaPath, pendingPath, artifactsDir, artifactDir,
  artifactStoreRoot, artifactStoreDir, artifactMetaPath,
  memoryDir, archiveDir, digestPath,
  proposedDir, assetsDir, rollupsDir, webJsonPath,
};
