// Mechanical op `move` (flat, scope-as-data): reassign a session to another FEATURE by
// rewriting its meta `feature` field. The flat vault has no per-feature subtree to
// relocate — a session lives at sessions/<id>/ keyed by id — and session-scoped memory
// was removed (spec §4 C4), so there is nothing to rehome (the old nested model's
// `rehome-memory` follow-up is gone). A full web.json re-derive keeps BOTH the source
// and target feature rollups consistent (reindexSession alone would leave the source
// feature's sessionIds stale).
//
// NOTE: this mutates disk (sessions/<id>/meta.json) + web.json only; it does NOT touch a
// LIVE registry session object. The live path real flows use is the move ROUTE
// (POST /api/sessions/:id/move), which updates the in-memory session too; this op is the
// mechanical disk-level equivalent (it is not wired to any UI flow today).
const { readSessionMeta, writeSessionMeta, readFeatureMeta } = require('../../vault/meta');
const { rebuildWebIndex } = require('../../vault/webindex');

function makeMoveHandler() {
  return async function moveHandler(op) {
    const { sessionId, toFeature } = op.args;
    if (!sessionId) throw new Error('move requires sessionId');
    if (!toFeature) throw new Error('move requires toFeature (fid)');
    const meta = readSessionMeta(sessionId);
    if (!meta) throw new Error(`move: no such session ${sessionId}`);
    if (!readFeatureMeta(toFeature)) throw new Error(`move: no such feature ${toFeature}`);

    const from = meta.feature;
    if (from === toFeature) { op.appendLog(`session ${sessionId} already in ${toFeature}`); return; }
    meta.feature = toFeature;
    writeSessionMeta(sessionId, meta);
    rebuildWebIndex(); // re-derive so BOTH features' rollups are consistent
    op.appendLog(`reassigned session ${sessionId}: feature ${from} -> ${toFeature}`);
  };
}

module.exports = { makeMoveHandler };
