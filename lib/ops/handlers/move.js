// Mechanical op `move`: relocate a session folder + reindex both feature subtrees,
// then enqueue the SEMANTIC `rehome-memory` follow-up to fold the moved notes into
// the new feature's prose. The mechanical half is instant + on-disk (invariant 10);
// the prose half is deferred to an agent. The multi-scope `scope` on the follow-up
// locks BOTH features so nothing else touches either while the agent works.
const fs = require('fs');
const path = require('path');

function makeMoveHandler({ vaultRoot, reindexScope, enqueue }) {
  return async function moveHandler(op) {
    const { from, to, fromScope, toScope, session, sessionId } = op.args;
    if (!from || !fs.existsSync(from)) throw new Error(`move source not found: ${from}`);
    if (fs.existsSync(to)) throw new Error('move target already exists');

    fs.mkdirSync(path.dirname(to), { recursive: true });
    try {
      fs.renameSync(from, to); // atomic on one filesystem
    } catch (e) {
      if (e.code === 'EXDEV') { // cross-device: copy then remove
        fs.cpSync(from, to, { recursive: true });
        fs.rmSync(from, { recursive: true, force: true });
      } else {
        throw e;
      }
    }
    op.appendLog(`moved ${from} -> ${to}`);

    // Reindex BOTH feature dirs (sessions/<s> -> feature is two dirs up) so file
    // maps + backlinks update for the source and target subtrees.
    const fromFeatureDir = path.dirname(path.dirname(from));
    const toFeatureDir = path.dirname(path.dirname(to));
    reindexScope(fromFeatureDir);
    reindexScope(toFeatureDir);

    enqueue({
      name: 'rehome-memory',
      scope: [fromScope, toScope], // lock both features for the agent
      args: { session, sessionDir: to, fromScope, toScope, sessionId },
      triggeredBy: 'system:move',
    });
  };
}

module.exports = { makeMoveHandler };
