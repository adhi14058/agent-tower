// Mechanical op `rebuild-indexes`: a thin, lockable, queueable wrapper around
// webindex's rebuildWebIndex() (full re-derive of web.json + backlink index by
// scanning the FLAT vault — invariant 12) plus writeWebIndex() to persist it.
// Typically enqueued with scope:'global' when a full rebuild is wanted, so it takes
// the global lock and serializes against everything.
function makeRebuildIndexesHandler({ rebuildWebIndex, writeWebIndex }) {
  return async function rebuildIndexesHandler(op) {
    rebuildWebIndex();
    if (writeWebIndex) writeWebIndex();
    op.appendLog('rebuilt web.json');
  };
}

module.exports = { makeRebuildIndexesHandler };
