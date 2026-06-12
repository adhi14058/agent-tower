// Mechanical op `archive`: MOVE named notes from a scope's memory/ into
// memory/_archive/ (never delete — invariant 9), then reindex the scope. Idempotent:
// a note that's already gone is skipped, so re-archiving never throws. This is the
// mechanical primitive `fleet-consolidate` drives (the agent picks WHICH notes are
// redundant; the server moves them).
const fs = require('fs');
const path = require('path');
const { ARCHIVE_DIRNAME } = require('../../vault/policy');
const { rebuildWebIndex } = require('../../vault/webindex');

function makeArchiveHandler() {
  return async function archiveHandler(op) {
    const { memoryDir, scopeDir, notes = [] } = op.args;
    const archiveDir = path.join(memoryDir, ARCHIVE_DIRNAME);
    let moved = 0;
    for (const name of notes) {
      const src = path.join(memoryDir, name);
      if (!fs.existsSync(src)) continue; // already archived / gone -> skip (idempotent)
      fs.mkdirSync(archiveDir, { recursive: true });
      fs.renameSync(src, path.join(archiveDir, path.basename(name)));
      moved++;
    }
    op.appendLog(`archived ${moved}/${notes.length} note(s) to ${ARCHIVE_DIRNAME}/`);
    // Plan 2/4 refines: full web.json re-derive (flat vault has no scopeDir subtree).
    if (scopeDir) rebuildWebIndex();
  };
}

module.exports = { makeArchiveHandler };
