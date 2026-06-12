// Mechanical op `rebuild-indexes`: a thin, lockable, queueable wrapper around
// Module 1's rebuildManifest() (full re-derive of manifest.json + backlink index by
// scanning the vault — invariant 12) plus writeManifest() to persist it. Typically
// enqueued with scope:'global' when a full rebuild is wanted, so it takes the global
// lock and serializes against everything.
function makeRebuildIndexesHandler({ rebuildManifest, writeManifest }) {
  return async function rebuildIndexesHandler(op) {
    rebuildManifest();
    if (writeManifest) writeManifest();
    op.appendLog('rebuilt manifest');
  };
}

module.exports = { makeRebuildIndexesHandler };
