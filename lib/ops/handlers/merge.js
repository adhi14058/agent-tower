// Mechanical op `merge` (flat, scope-as-data): fold a SOURCE feature into a TARGET
// feature. The flat vault keys sessions by id and memory by scope+key, so merge is:
//   1. reassign every session whose meta.feature === source  ->  target (field rewrite),
//   2. merge the source feature's memory notes into the target's memory dir, collisions
//      RENAMED never clobbered (no data lost — invariant 9),
//   3. ARCHIVE the now-empty source feature dir to features/_archive/<source>/ (moved,
//      never hard-deleted — invariant 9; this also drops it from the active feature list,
//      since web.json's feature scan only reads direct children of features/),
//   4. full web.json re-derive (both features' rollups consistent),
//   5. enqueue the semantic `summarize` follow-up to re-derive the merged target digest.
const fs = require('fs');
const path = require('path');
const { readSessionMeta, writeSessionMeta, readFeatureMeta } = require('../../vault/meta');
const { featureDir, memoryDir } = require('../../vault/layout');
const { rebuildWebIndex } = require('../../vault/webindex');
const { VAULT_ROOT, sanitizeSeg } = require('../../vault/paths');

function uniqueName(dir, name) {
  if (!fs.existsSync(path.join(dir, name))) return name;
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  let i = 2;
  while (fs.existsSync(path.join(dir, `${base}-${i}${ext}`))) i++;
  return `${base}-${i}${ext}`;
}

// Move every entry of srcDir into dstDir; files collide-rename, subdirs (e.g. _archive/)
// recurse so archived history is preserved.
function mergeDirInto(srcDir, dstDir, appendLog) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcAbs = path.join(srcDir, entry.name);
    if (entry.isDirectory()) {
      mergeDirInto(srcAbs, path.join(dstDir, entry.name), appendLog);
      try { fs.rmdirSync(srcAbs); } catch { /* non-empty / ignore */ }
      continue;
    }
    const to = path.join(dstDir, uniqueName(dstDir, entry.name));
    fs.renameSync(srcAbs, to);
    if (path.basename(to) !== entry.name) appendLog(`renamed on collision: ${entry.name} -> ${path.basename(to)}`);
  }
}

function listSessionIds() {
  try {
    return fs.readdirSync(path.join(VAULT_ROOT, 'sessions'), { withFileTypes: true })
      .filter((e) => e.isDirectory()).map((e) => e.name);
  } catch { return []; }
}

function makeMergeHandler({ enqueue } = {}) {
  return async function mergeHandler(op) {
    const { source, target } = op.args;
    if (!source || !target) throw new Error('merge requires source + target feature ids');
    if (source === target) throw new Error('merge source and target are the same feature');
    if (!readFeatureMeta(source)) throw new Error(`merge: no such source feature ${source}`);
    if (!readFeatureMeta(target)) throw new Error(`merge: no such target feature ${target}`);

    // 1. reassign sessions source -> target (disk meta; web.json re-derived at the end).
    let moved = 0;
    for (const id of listSessionIds()) {
      const meta = readSessionMeta(id);
      if (!meta || meta.feature !== source) continue;
      meta.feature = target;
      writeSessionMeta(id, meta);
      moved++;
    }
    op.appendLog(`reassigned ${moved} session(s): feature ${source} -> ${target}`);

    // 2. merge memory notes (collision-renamed; archived history preserved).
    mergeDirInto(memoryDir('feature', source), memoryDir('feature', target), op.appendLog);
    try { fs.rmdirSync(memoryDir('feature', source)); } catch { /* may be absent / non-empty */ }

    // 3. ARCHIVE the source feature dir (preserved, never hard-deleted — invariant 9).
    // Pick a UNIQUE archive name so a reclaimed fid never overwrites earlier archived data.
    const archiveBase = path.join(VAULT_ROOT, 'features', '_archive', sanitizeSeg(source));
    fs.mkdirSync(path.dirname(archiveBase), { recursive: true });
    let archived = archiveBase;
    for (let i = 2; fs.existsSync(archived); i++) archived = `${archiveBase}-${i}`;
    fs.renameSync(featureDir(source), archived);
    op.appendLog(`archived source feature ${source} -> ${path.relative(VAULT_ROOT, archived).split(path.sep).join('/')}`);

    // 4. full re-derive keeps both features' rollups consistent.
    rebuildWebIndex();

    // 5. semantic follow-up: re-derive the merged target's feature digest.
    if (enqueue) {
      enqueue({
        name: 'summarize',
        scope: `feature/${target}`,
        args: { scope: 'feature', key: target, level: 'feature' },
        triggeredBy: 'system:merge',
      });
    }
  };
}

module.exports = { makeMergeHandler };
