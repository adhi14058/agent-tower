// Mechanical op `merge` (file-move half only — invariant 10): move the SOURCE
// feature's sessions/ and memory/ contents into the TARGET feature, remove the
// now-empty source, reindex the target, then enqueue the semantic `summarize`
// follow-up to re-derive the merged target's digest. Collisions are RENAMED, never
// clobbered (no data lost — consistent with invariant 9).
const fs = require('fs');
const path = require('path');
const { rebuildWebIndex } = require('../../vault/webindex');

function uniqueName(dir, name) {
  if (!fs.existsSync(path.join(dir, name))) return name;
  const ext = path.extname(name), base = path.basename(name, ext);
  let i = 2;
  while (fs.existsSync(path.join(dir, `${base}-${i}${ext}`))) i++;
  return `${base}-${i}${ext}`;
}

function mergeDir(srcDir, dstDir, appendLog) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir)) {
    const to = path.join(dstDir, uniqueName(dstDir, entry));
    fs.renameSync(path.join(srcDir, entry), to);
    if (path.basename(to) !== entry) appendLog(`renamed on collision: ${entry} → ${path.basename(to)}`);
  }
}

function makeMergeHandler({ enqueue }) {
  return async function mergeHandler(op) {
    const { source, target, sourceScope, targetScope } = op.args;
    if (!fs.existsSync(source)) throw new Error(`merge source not found: ${source}`);
    fs.mkdirSync(target, { recursive: true });
    mergeDir(path.join(source, 'sessions'), path.join(target, 'sessions'), op.appendLog);
    mergeDir(path.join(source, 'memory'), path.join(target, 'memory'), op.appendLog);
    fs.rmSync(source, { recursive: true, force: true });
    op.appendLog(`merged ${sourceScope} → ${targetScope}`);
    // Plan 2/4 refines: full web.json re-derive (no per-feature subtree in the flat vault).
    rebuildWebIndex();
    enqueue({
      name: 'summarize', scope: targetScope,
      args: { scopeDir: target, scope: targetScope, level: 'feature' }, triggeredBy: 'system:merge',
    });
  };
}

module.exports = { makeMergeHandler };
