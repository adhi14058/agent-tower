// Archive / un-archive a feature, non-destructively (spec §9b). "Removing" a feature
// is ARCHIVING it — nothing is destroyed (invariant 9 holds trivially: everything is
// moved, never deleted).
//
// Everything feature-OWNED *except artifacts* moves into a flat, top-level
// `archived/<fid>/` area — one dir per archived feature (the flattest option):
//
//   archived/<fid>/
//       meta.json     (the feature meta, stamped { archived:true, archivedAt })
//       digest.md     (the feature digest, if it existed)
//       memory/       (the feature notes moved from memory/feature/<fid>/)
//
// NOT moved (deliberately):
//   • Artifacts — first-class, id-keyed in vault/artifacts/, possibly shared. Untouched.
//   • Session dirs — sessions KEEP their `feature` field (NOT reassigned to Unfiled);
//     they stay in sessions/<id>/. You can still open the archived feature + its sessions.
//
// Un-archive reverses the move and clears the flags.
//
// PATH NOTE (REVIEW-ME): `archived/<fid>/` is a TOP-LEVEL vault dir with no resolver in
// lib/vault/layout.js, and layout.js is NOT in this plan's lane. So this module builds the
// path itself via vaultRoot() + path.join + sanitizeSeg(fid) — mirroring exactly how
// layout.js#featureDir resolves `features/<fid>` (`j('features', sanitizeSeg(fid))`). If a
// follow-up wants a single source of truth, lift an `archivedDir(fid)` resolver into
// layout.js and have this module call it.
const fs = require('fs');
const path = require('path');
const { vaultRoot, sanitizeSeg } = require('./paths');
const { featureDir, featureMetaPath, memoryDir } = require('./layout');
const { atomicWriteJSON } = require('./atomic');

// archived/<fid>/ — mirrors layout.js#featureDir conventions (sanitizeSeg per segment).
function archivedFeatureDir(fid) {
  return path.join(vaultRoot(), 'archived', sanitizeSeg(fid));
}
function archivedMetaPath(fid) {
  return path.join(archivedFeatureDir(fid), 'meta.json');
}
// Where the feature's notes land inside the archived bundle.
function archivedMemoryDir(fid) {
  return path.join(archivedFeatureDir(fid), 'memory');
}

// Move a directory src -> dest with a single atomic rename when both sit on the same
// filesystem (the vault is one tree, so they do). Creates the destination parent first.
// No-op when src is absent. Refuses to clobber an existing dest (caller guards the state).
function moveDir(src, dest) {
  if (!fs.existsSync(src)) return false;
  if (fs.existsSync(dest)) throw new Error(`move target already exists: ${dest}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.renameSync(src, dest); // atomic on a single filesystem (invariant 12 spirit: no copy+delete window)
  return true;
}

// A 409 CONFLICT (distinct from a generic error / 404) — an fid is occupied on BOTH sides
// (a live feature reclaimed an archived fid). Routes map `.conflict` → HTTP 409.
class ConflictError extends Error {
  constructor(message) { super(message); this.name = 'ConflictError'; this.conflict = true; }
}

// Cascade the feature's archive state onto its MEMBER sessions, IN PLACE (sessions never move —
// they keep their `feature` field and their sessions/<id>/ home; they just gain `archived:true`
// so the active views + the vault hide them). The `archivedByFeature` marker records that THIS
// feature did the hiding, so un-archiving the feature reverses ONLY those — a session the user
// hid by hand (archived:true, no marker) stays hidden. Best-effort per session.
function cascadeSessionArchive(fid, archived) {
  const sessionsRoot = path.join(vaultRoot(), 'sessions');
  let ids;
  try { ids = fs.readdirSync(sessionsRoot); } catch { return; }
  for (const id of ids) {
    const metaPath = path.join(sessionsRoot, sanitizeSeg(id), 'meta.json');
    let meta;
    try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { continue; }
    if (!meta) continue;
    if (archived) {
      // Only flag THIS feature's not-already-archived members (don't disturb manual hides).
      if (meta.feature === fid && !meta.archived) {
        meta.archived = true; meta.archivedByFeature = fid;
        try { atomicWriteJSON(metaPath, meta); } catch { /* best-effort */ }
      }
    } else if (meta.archivedByFeature === fid) {
      // Reverse only what the feature-archive hid.
      meta.archived = false; delete meta.archivedByFeature;
      try { atomicWriteJSON(metaPath, meta); } catch { /* best-effort */ }
    }
  }
}

// Archive a feature: features/<fid>/ + memory/feature/<fid>/ -> archived/<fid>/.
// The two moves CANNOT be one atomic op (separate dirs), so the operation is made
// IDEMPOTENT-COMPLETING: re-running it after a mid-way failure finishes the remaining moves
// rather than reporting a false "done". Returns the archived meta. Throws if neither a live
// feature nor an archived bundle exists.
function archiveFeature(fid) {
  if (!fid) throw new Error('archiveFeature requires a fid');
  const liveDir = featureDir(fid);
  const destDir = archivedFeatureDir(fid);

  if (!fs.existsSync(liveDir) && !fs.existsSync(destDir)) {
    throw new Error(`archiveFeature: no such feature ${fid}`);
  }

  // 1. Move the whole feature dir (meta.json + digest.md) -> archived/<fid>/. digest.md is
  //    carried inside because the FEATURE digest is co-located with feature meta (layout.js:
  //    features/<fid>/digest.md). No-op if it was already moved (idempotent-completing).
  moveDir(liveDir, destDir);

  // 2. Move the feature's memory notes -> archived/<fid>/memory/ (only this feature's notes;
  //    project/preferences untouched). RUN UNCONDITIONALLY so a retry after a step-1-only
  //    success still relocates orphaned live notes — otherwise rebuildWebIndex would keep
  //    indexing memory/feature/<fid>/ as LIVE notes for an archived feature.
  moveDir(memoryDir('feature', fid), archivedMemoryDir(fid));

  // 3. Cascade archived:true onto the feature's member sessions (in place — never moved).
  cascadeSessionArchive(fid, true);

  // 4. Stamp archived:true + archivedAt into the MOVED meta.json (atomic).
  return stampArchived(fid, true);
}

// Un-archive a feature: archived/<fid>/ -> features/<fid>/ + memory/feature/<fid>/, clearing
// the flags. Idempotent-completing like archiveFeature. Throws if there's no archived bundle;
// throws a ConflictError (409) if a LIVE feature has reclaimed this fid (don't clobber/merge).
function unarchiveFeature(fid) {
  if (!fid) throw new Error('unarchiveFeature requires a fid');
  const destDir = archivedFeatureDir(fid);
  const liveDir = featureDir(fid);

  if (!fs.existsSync(destDir) && !fs.existsSync(liveDir)) {
    throw new Error(`unarchiveFeature: no archived feature ${fid}`);
  }
  // An archived bundle AND a live feature both claim this fid — a new feature reclaimed the
  // slug while this one was archived. Restoring would clobber/merge into an unrelated feature,
  // so refuse cleanly (the bundle is preserved; the user can rename + retry). Inv-9 holds.
  if (fs.existsSync(destDir) && fs.existsSync(liveDir)) {
    throw new ConflictError(`unarchiveFeature: fid ${fid} is already in use by an active feature`);
  }
  // Already live (no bundle) — nothing to move; just ensure the flags are cleared.
  if (!fs.existsSync(destDir)) {
    return stampArchived(fid, false);
  }

  // 1. Clear the flags on the meta INSIDE the bundle FIRST, so the meta is already clean when
  //    the dir lands back in features/<fid>/ (single settled write target).
  clearArchivedFlags(fid);

  // 2. Move the memory bundle back (it nests under the archived dir); then move the parent
  //    dir back to features/. Both no-op if already moved (idempotent-completing).
  moveDir(archivedMemoryDir(fid), memoryDir('feature', fid));
  moveDir(destDir, liveDir);

  // Restore the sessions this feature archived (manual hides keep their archived:true).
  cascadeSessionArchive(fid, false);

  // The meta now lives at features/<fid>/meta.json (cleared). Read it back as the result.
  try { return JSON.parse(fs.readFileSync(featureMetaPath(fid), 'utf8')); }
  catch { return null; }
}

// Stamp { archived, archivedAt } into the feature meta wherever it currently lives
// (archived bundle when archiving, live dir otherwise). Atomic write. Returns the meta.
function stampArchived(fid, archived) {
  const metaPath = fs.existsSync(archivedMetaPath(fid)) ? archivedMetaPath(fid) : featureMetaPath(fid);
  let meta;
  try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { meta = null; }
  if (!meta) throw new Error(`archive: unreadable feature meta for ${fid}`);
  if (archived) { meta.archived = true; meta.archivedAt = Date.now(); }
  else { meta.archived = false; meta.archivedAt = null; }
  atomicWriteJSON(metaPath, meta);
  return meta;
}

// Clear the archived flags on the meta inside the archived bundle (used pre-move on
// un-archive, so the meta is already clean when it lands back in features/<fid>/).
function clearArchivedFlags(fid) {
  const metaPath = archivedMetaPath(fid);
  let meta;
  try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { meta = null; }
  if (!meta) throw new Error(`unarchiveFeature: unreadable archived meta for ${fid}`);
  meta.archived = false;
  meta.archivedAt = null;
  atomicWriteJSON(metaPath, meta);
  return meta;
}

module.exports = {
  archiveFeature, unarchiveFeature, ConflictError,
  archivedFeatureDir, archivedMetaPath,
};
