// Mechanical op `archive` (flat, scope-as-data): MOVE named notes from a scope's
// leaf notes dir into its _archive/ (never delete — invariant 9), then reindex the
// scope. Idempotent: an already-gone note is skipped. This is the mechanical primitive
// `fleet-consolidate` drives (the agent picks WHICH notes are redundant; the server moves).
const fs = require('fs');
const path = require('path');
const { ARCHIVE_DIRNAME } = require('../../vault/policy');
const { reindexScope, rebuildWebIndex } = require('../../vault/webindex');

function makeArchiveHandler() {
  return async function archiveHandler(op) {
    // flat contract: { scope, key, notesDir, notes }. (memoryDir accepted as a legacy alias.)
    const { notesDir, memoryDir, scope, key, notes = [] } = op.args;
    const dir = notesDir || memoryDir;
    const archive = path.join(dir, ARCHIVE_DIRNAME);
    let moved = 0;
    for (const name of notes) {
      const src = path.join(dir, path.basename(name));
      if (!fs.existsSync(src)) continue; // already archived / gone -> skip (idempotent)
      fs.mkdirSync(archive, { recursive: true });
      fs.renameSync(src, path.join(archive, path.basename(name)));
      moved++;
    }
    op.appendLog(`archived ${moved}/${notes.length} note(s) to ${ARCHIVE_DIRNAME}/`);
    if (scope) { try { reindexScope({ scope, key }); } catch { rebuildWebIndex(); } }
    else rebuildWebIndex();
  };
}

module.exports = { makeArchiveHandler };
