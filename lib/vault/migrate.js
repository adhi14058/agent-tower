// One-time migrator: nested scope-in-path vault → flat scope-as-data vault (spec §9).
// Gated on web.json.schemaVersion. Reads from an immutable vault.v1/ SNAPSHOT and
// writes flat homes into VAULT_ROOT, so a mid-migration crash re-runs cleanly. The
// nested projects/ tree is removed only at finalize. Deterministic: the walk is
// sorted so fid/pseg collision-suffixing reproduces across filesystems. Nothing is
// ever deleted (the snapshot retains every original — invariant 9).
const fs = require('fs');
const path = require('path');
const { VAULT_ROOT, slugify, psegFor } = require('./paths');
const { sessionDir, featureDir, memoryDir, archiveDir } = require('./layout');
const { atomicWrite } = require('./atomic');
const { writeSessionMeta, writeFeatureMeta, defaultFeatureMeta } = require('./meta');
const { readNote, renderNote } = require('./notes');
const { rebuildWebIndex, readWebJson, writeWebIndex, emptyIndex } = require('./webindex');

const SNAPSHOT = path.join(VAULT_ROOT, 'vault.v1');

function exists(p) { try { fs.accessSync(p); return true; } catch { return false; } }
function listDirs(abs) {
  try { return fs.readdirSync(abs, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(); }
  catch { return []; }
}
function listMd(abs) {
  try { return fs.readdirSync(abs, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.md')).map((e) => e.name).sort(); }
  catch { return []; }
}
function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name); const d = path.join(dst, e.name);
    if (e.isDirectory()) copyTree(s, d);
    else if (e.isFile()) { fs.mkdirSync(path.dirname(d), { recursive: true }); fs.copyFileSync(s, d); }
  }
}
function rmTree(p) { try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* ignore */ } }

// Gate: run the migrator only when the vault is a pre-schema nested vault.
function migrateIfNeeded() {
  const web = readWebJson();
  if (web && web.schemaVersion >= 2) return false; // already migrated
  const hasNested = exists(path.join(VAULT_ROOT, 'projects'));
  const hasFlat = exists(path.join(VAULT_ROOT, 'sessions')) || exists(path.join(VAULT_ROOT, 'features'));
  if (!hasNested && !hasFlat) {
    // brand-new / empty vault — just stamp an empty web.json
    fs.mkdirSync(VAULT_ROOT, { recursive: true });
    writeWebIndex(emptyIndex());
    return false;
  }
  if (!hasNested) return false; // already flat but no schema stamp — rebuild handles it
  migrateVault();
  return true;
}

// Re-render an old note into the flat home, retagging scope/key, preserving provenance.
function migrateNote(srcAbs, scope, key, sessionId) {
  const parsed = readNote(srcAbs);
  if (!parsed) return;
  const fm = parsed.fm || {};
  const out = {
    title: fm.title || path.basename(srcAbs, '.md'),
    summary: fm.summary || '',
    'created-by': fm['created-by'] || 'agent',
    session: fm.session || sessionId || null,
    scope, key,
    created: fm.created || new Date().toISOString(),
    links: Array.isArray(fm.links) ? fm.links : [],
    tags: Array.isArray(fm.tags) ? fm.tags : [],
    ...(fm.supersedes ? { supersedes: fm.supersedes } : {}),
    ...(fm['superseded-by'] ? { 'superseded-by': fm['superseded-by'] } : {}),
  };
  const destDir = memoryDir(scope, key);
  fs.mkdirSync(destDir, { recursive: true });
  atomicWrite(path.join(destDir, path.basename(srcAbs)), renderNote(out, parsed.body || '', path.basename(srcAbs, '.md')));
}

function migrateVault() {
  // 1. snapshot (skip if it already exists — re-runnable against the snapshot)
  if (!exists(SNAPSHOT)) {
    const tmp = SNAPSHOT + '.partial';
    rmTree(tmp);
    // copy everything except an in-progress snapshot
    fs.mkdirSync(tmp, { recursive: true });
    for (const e of fs.readdirSync(VAULT_ROOT, { withFileTypes: true })) {
      if (e.name === 'vault.v1' || e.name === 'vault.v1.partial') continue;
      const s = path.join(VAULT_ROOT, e.name); const d = path.join(tmp, e.name);
      if (e.isDirectory()) copyTree(s, d);
      else if (e.isFile()) fs.copyFileSync(s, d);
    }
    fs.renameSync(tmp, SNAPSHOT);
  }

  const nameToFid = new Map();        // feature display name -> fid (one fid per name this run)
  const featureSessionCount = new Map();
  const takenPsegPaths = {};          // pseg -> abs path, for deterministic psegFor

  function fidFor(name) {
    if (nameToFid.has(name)) return nameToFid.get(name);
    const base = slugify(name);
    let fid = base; let n = 2;
    while ([...nameToFid.values()].includes(fid)) fid = `${base}-${n++}`;
    nameToFid.set(name, fid);
    return fid;
  }
  function psegForCwd(cwd) {
    const seg = psegFor(cwd || '', takenPsegPaths);
    if (cwd && !takenPsegPaths[seg]) takenPsegPaths[seg] = cwd;
    return seg;
  }

  const projectsRoot = path.join(SNAPSHOT, 'projects');

  // 2. walk the snapshot (sorted) → flat
  for (const p of listDirs(projectsRoot)) {
    const projDir = path.join(projectsRoot, p);
    const featuresRoot = path.join(projDir, 'features');

    // The project's pseg must be derived from a REAL session cwd (not the folder name),
    // so project notes and the sessions under this project share the same pseg. Find a
    // representative cwd from any session under this project, then claim the pseg once.
    let repCwd = null;
    for (const f of listDirs(featuresRoot)) {
      for (const s of listDirs(path.join(featuresRoot, f, 'sessions'))) {
        try { const m = JSON.parse(fs.readFileSync(path.join(featuresRoot, f, 'sessions', s, 'meta.json'), 'utf8')); if (m.cwd) { repCwd = m.cwd; break; } } catch { /* ignore */ }
      }
      if (repCwd) break;
    }
    const projPseg = psegForCwd(repCwd || p);

    // project-scope notes → memory/project/<projPseg>/
    const projNotesDir = path.join(projDir, 'memory');
    for (const f of listMd(projNotesDir)) migrateNote(path.join(projNotesDir, f), 'project', projPseg, null);

    for (const f of listDirs(featuresRoot)) {
      const featDir = path.join(featuresRoot, f);
      const fid = fidFor(f);
      fs.mkdirSync(featureDir(fid), { recursive: true });

      // feature-scope notes → memory/feature/<fid>/
      const featNotesDir = path.join(featDir, 'memory');
      for (const nf of listMd(featNotesDir)) migrateNote(path.join(featNotesDir, nf), 'feature', fid, null);

      const sessionsRoot = path.join(featDir, 'sessions');
      for (const s of listDirs(sessionsRoot)) {
        const sDir = path.join(sessionsRoot, s);
        let oldMeta = {};
        try { oldMeta = JSON.parse(fs.readFileSync(path.join(sDir, 'meta.json'), 'utf8')); } catch { /* ignore */ }
        const pseg = psegForCwd(oldMeta.cwd);
        // flat session meta (createdAt → created; set slug; feature=fid; project=pseg)
        const newMeta = {
          id: oldMeta.id || s,
          name: oldMeta.name || `${slugify(f)}-1`,
          name_source: oldMeta.name_source || 'default',
          slug: slugify(oldMeta.name || `${slugify(f)}-1`),
          feature: fid,
          project: pseg,
          cwd: oldMeta.cwd || '',
          added_dirs: Array.isArray(oldMeta.added_dirs) ? oldMeta.added_dirs : [],
          tags: Array.isArray(oldMeta.tags) ? oldMeta.tags : [],
          status: 'stopped',
          cost: oldMeta.cost ?? null,
          transcriptId: oldMeta.transcriptId ?? null,
          shareMemory: !!oldMeta.shareMemory,
          archived: !!oldMeta.archived,
          memCursor: {},
          created: oldMeta.created ?? oldMeta.createdAt ?? Date.now(),
        };
        // sessions under the reserved 'internal' ops project stay hidden after migration
        // (so old ops sessions don't surface as dormant user rows — persisted.ts filters this).
        if (p === 'internal') newMeta.reserved = true;
        fs.mkdirSync(sessionDir(s), { recursive: true });
        writeSessionMeta(s, newMeta);
        featureSessionCount.set(fid, (featureSessionCount.get(fid) || 0) + 1);

        // session artifacts → flat sessions/<s>/artifacts/
        const oldArtifacts = path.join(sDir, 'artifacts');
        if (exists(oldArtifacts)) copyTree(oldArtifacts, path.join(sessionDir(s), 'artifacts'));

        // session-scope notes → PROMOTE to the owning feature's memory (retag scope:feature).
        // The feature is always the session's folder ancestor (fid), so promotion always
        // resolves; the catch is a defensive inv-9 backstop — on ANY write failure the note is
        // archived under the same feature's _archive/ rather than dropped.
        const sNotesDir = path.join(sDir, 'memory');
        for (const nf of listMd(sNotesDir)) {
          try {
            migrateNote(path.join(sNotesDir, nf), 'feature', fid, newMeta.id);
          } catch {
            const parsed = readNote(path.join(sNotesDir, nf));
            if (parsed) {
              fs.mkdirSync(archiveDir('feature', fid), { recursive: true });
              atomicWrite(path.join(archiveDir('feature', fid), nf), renderNote(parsed.fm, parsed.body, path.basename(nf, '.md')));
            }
          }
        }
      }

      // feature meta (nextIndex = session count + 1)
      writeFeatureMeta(fid, defaultFeatureMeta({
        name: f, fid,
        nextIndex: (featureSessionCount.get(fid) || 0) + 1,
      }));
    }
  }

  // preferences notes (preferences/*.md and preferences/memory/*.md) → flat preferences/
  for (const dir of [path.join(SNAPSHOT, 'preferences'), path.join(SNAPSHOT, 'preferences', 'memory')]) {
    for (const f of listMd(dir)) migrateNote(path.join(dir, f), 'preferences', '', null);
  }

  // 3. finalize: derive web.json (schemaVersion:2), then remove the live nested tree
  rebuildWebIndex();
  rmTree(path.join(VAULT_ROOT, 'projects'));
  rmTree(path.join(VAULT_ROOT, 'manifest.json'));
}

module.exports = { migrateIfNeeded, migrateVault };
