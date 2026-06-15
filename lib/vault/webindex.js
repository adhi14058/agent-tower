// web.json is DERIVED, never authoritative (invariant 12): rebuilt by scanning the
// flat vault on startup, so a crash mid-write costs only un-acked in-flight work.
// It is the headline index (schemaVersion 2 — the on-disk index format version, used to
// invalidate a stale in-memory copy), keyed by scope-as-DATA: features by fid, sessions
// by id, projects by pseg, notes/artifacts by vault-relative path / "<session>/<slug>"
// (spec v4 §0.6).
const fs = require('fs');
const path = require('path');
const { VAULT_ROOT } = require('./paths');
const { atomicWriteJSON } = require('./atomic');
const { webJsonPath, memoryDir, assetsDir, artifactStoreRoot } = require('./layout');
const { readNote, parseLinks } = require('./notes');
const { readFeatureMeta, writeFeatureMeta } = require('./meta');
const { typeOf } = require('../artifacts/types');

const SCHEMA_VERSION = 2;

function emptyIndex() {
  return {
    schemaVersion: SCHEMA_VERSION,
    features: {}, sessions: {}, projects: {},
    artifacts: {}, backlinks: {}, notes: {},
  };
}

let current = emptyIndex();

function getWebIndex() {
  if (!current || current.schemaVersion !== SCHEMA_VERSION) rebuildWebIndex();
  return current;
}

function readWebJson() {
  try { return JSON.parse(fs.readFileSync(webJsonPath(), 'utf8')); }
  catch { return null; }
}

function writeWebIndex(idx) {
  atomicWriteJSON(webJsonPath(), idx || current);
}

// ── walking helpers ──────────────────────────────────────────────────────────
function listDirs(abs) {
  try { return fs.readdirSync(abs, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); }
  catch { return []; }
}
function listMdFiles(abs) {
  try {
    return fs.readdirSync(abs, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.md') && e.name !== 'digest.md')
      .map((e) => e.name);
  } catch { return []; }
}
function listFiles(abs) {
  try { return fs.readdirSync(abs, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name); }
  catch { return []; }
}

// Project a session's flat meta.json onto its web.json slice. The spread carries every
// persisted field; we additionally NORMALIZE the v6 §5c/§2e/§4e fields so a DORMANT row
// always exposes them with sane defaults (P3 writes `statusOverride`, P11 reads `starred`
// for the ★ cluster, §4e reads `livePorts` to re-offer the live chip) — even when an
// older/never-touched meta.json omits the keys. Minimal additive normalization; `running`
// is the live-registry flag (false on a cold disk scan).
function sessionSlice(meta, running) {
  return {
    ...meta,
    statusOverride: meta.statusOverride != null ? meta.statusOverride : null,
    starred: !!meta.starred,
    livePorts: Array.isArray(meta.livePorts) ? meta.livePorts : [],
    running,
  };
}

// Project a feature meta.json onto its web.json slice. Carries the persisted shape plus
// NORMALIZED v6 §9b archive markers (`archived`/`archivedAt`) so a feature ALWAYS exposes
// them — active features default to `archived:false` (active views show them; the Archived
// view filters them out), archived features come through `archived:true`. Defensive
// defaults mirror sessionSlice so an older/never-touched meta.json never breaks the index.
function featureSlice(meta) {
  return {
    id: meta.id, name: meta.name, slug: meta.slug,
    projects: Array.isArray(meta.projects) ? meta.projects : [],
    pinnedProjects: Array.isArray(meta.pinnedProjects) ? meta.pinnedProjects : [],
    nextIndex: meta.nextIndex || 1, created: meta.created || 0,
    sessionIds: [], status: 'inactive',
    archived: !!meta.archived,
    archivedAt: meta.archived ? (meta.archivedAt || null) : null,
  };
}

// The ACTIVE project set for a feature. `feature.projects` MIRRORS this (it is NOT the
// session-derived union) so the UI can derive a "disabled" lane — a project a session still
// lives in but that's no longer pinned (removed via the projects modal). Rules:
//   • 'untracked' (adhoc catch-all) has no pinned set — every project it touches is active.
//   • A pre-modal feature with NO pinnedProjects is BACKFILLED once from its session projects
//     (so existing data never starts disabled); after that pinnedProjects is authoritative and
//     this never re-adds (removal sticks).
function activeProjects(fid, derivedProjects, meta) {
  if (fid === 'untracked') return derivedProjects;
  if (meta && !Array.isArray(meta.pinnedProjects)) {
    meta.pinnedProjects = derivedProjects;
    try { writeFeatureMeta(fid, meta); } catch { /* best-effort */ }
  }
  return (meta && Array.isArray(meta.pinnedProjects)) ? meta.pinnedProjects : [];
}

// Scan the FIRST-CLASS artifact store: vault/artifacts/<id>/meta.json. Disk is truth.
function indexArtifactStore(idx) {
  const root = path.join(VAULT_ROOT, 'artifacts');
  idx.artifacts = {};
  for (const aid of listDirs(root)) {
    let meta;
    try { meta = JSON.parse(fs.readFileSync(path.join(root, aid, 'meta.json'), 'utf8')); } catch { meta = null; }
    // url artifacts are META-ONLY (no entry file), so only require id+entry for FILE types.
    const isUrl = meta && meta.type === 'url';
    if (!meta || !meta.id || (!isUrl && !meta.entry)) continue;  // skip half-written / stray dirs
    const hasThumb = fs.existsSync(path.join(root, aid, 'thumb.png'));
    idx.artifacts[meta.id] = {
      id: meta.id, key: meta.id, slug: meta.slug, entry: meta.entry,
      type: meta.type || typeOf(meta.entry),
      title: meta.title || meta.slug,
      createdBy: meta.createdBy, session: meta.createdBy,        // `session` kept = createdBy (back-compat)
      refs: Array.isArray(meta.refs) ? meta.refs : [meta.createdBy],
      features: Array.isArray(meta.features) ? meta.features : [],
      path: isUrl ? null : `artifacts/${aid}/${meta.entry}`,
      thumb: hasThumb ? 'thumb.png' : null,
      created: meta.created || 0,
      ...(isUrl ? { url: meta.url, port: meta.port, live: meta.live !== false } : {}),
    };
  }
}
function walk(dir, fn) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs, fn);
    else if (e.isFile()) fn(abs);
  }
}

// Six-state lifecycle model (spec §2a) — kept in lock-step with the canonical
// client table in web/src/lib/status.ts (`needs-you:5 … inactive:0`). "Worst first"
// for the feature rollup: needs-you is most actionable, then working/new, error, idle,
// inactive. Empty list defaults to `inactive` (a feature with no live sessions is dormant).
const STATUS_RANK = { 'needs-you': 5, working: 4, new: 3, error: 2, idle: 1, inactive: 0 };
function worstStatus(statuses) {
  let best = 'inactive'; let bestRank = -1;
  for (const s of statuses) {
    const r = STATUS_RANK[s] != null ? STATUS_RANK[s] : 0;
    if (r > bestRank) { bestRank = r; best = s; }
  }
  return best;
}

// ── the danger-zone vault wipe (spec §8c, the explicit inv-9 exception) ────────
// HARD-delete the vault contents to "fresh start", then restamp an empty web.json.
// This is the ONLY hard-delete of vault content — the automated memory/ops lifecycle
// stays archival (inv 9). We never `rm -rf` an unbounded path: the targets are a FIXED
// LITERAL allow-list of the vault's own top-level content dirs (resolved via layout.js
// where a resolver exists, else `path.join(VAULT_ROOT, <literal seg>)` for the few that
// have no bare-parent resolver). App CONFIG (settings.json, projects.json) is deliberately
// PRESERVED — it is configuration, not vault content (§8c "fresh start" = wipe content).
function vaultContentTargets() {
  return [
    path.join(VAULT_ROOT, 'sessions'),          // sessions/<id>/  (no bare-parent resolver)
    path.join(VAULT_ROOT, 'features'),          // features/<fid>/ (no bare-parent resolver)
    path.join(VAULT_ROOT, 'memory'),            // memory/feature|project/ (no bare-parent resolver)
    path.join(VAULT_ROOT, 'archived'),          // defensive: catch-all for any future TOP-LEVEL
                                                //   archive dir (today _archive/ nests under
                                                //   features/memory, already covered; existsSync-guarded)
    memoryDir('preferences'),                   // = vault/preferences (resolver-built)
    assetsDir(),                                 // = vault/assets       (resolver-built)
    artifactStoreRoot(),                         // = vault/artifacts    (resolver-built)
    webJsonPath(),                              // = vault/web.json     (resolver-built; restamped below)
  ];
}
function clearVault() {
  for (const abs of vaultContentTargets()) {
    // Defensive guard: never step outside the vault root, even if a resolver drifts.
    if (!abs.startsWith(VAULT_ROOT + path.sep)) continue;
    try { if (fs.existsSync(abs)) fs.rmSync(abs, { recursive: true, force: true }); } catch { /* best-effort */ }
  }
  return rebuildWebIndex();   // restamp an empty schemaVersion-2 web.json on the now-empty tree
}

// ── the rebuild ──────────────────────────────────────────────────────────────
function rebuildWebIndex() {
  const idx = emptyIndex();

  // 1. discard interrupted writes (invariant 12) — never touch the snapshot.
  walk(VAULT_ROOT, (abs) => {
    if (abs.endsWith('.tmp')) { try { fs.unlinkSync(abs); } catch { /* ignore */ } }
  });

  // 2. features — ACTIVE features (features/<fid>/) and ARCHIVED features (archived/<fid>/,
  //    spec §9b). Both land in idx.features keyed by fid; an archived feature carries
  //    `archived:true` + `archivedAt` so active views filter it out while the Archived view
  //    lists it (its sessions keep their `feature` field, so the rollups below still apply).
  for (const fid of listDirs(path.join(VAULT_ROOT, 'features'))) {
    const meta = readFeatureMeta(fid);
    if (!meta || !meta.id) continue; // malformed/half-written — skip (rebuilt next pass)
    idx.features[fid] = featureSlice(meta);
  }
  for (const fid of listDirs(path.join(VAULT_ROOT, 'archived'))) {
    if (idx.features[fid]) continue; // a live feature wins over a stray archived bundle
    let meta;
    try { meta = JSON.parse(fs.readFileSync(path.join(VAULT_ROOT, 'archived', fid, 'meta.json'), 'utf8')); }
    catch { continue; }
    if (!meta || !meta.id) continue;
    // Force the archived markers on regardless of what the moved meta says — physical
    // residence under archived/ is the source of truth (disk is truth, invariant 12).
    idx.features[fid] = featureSlice({ ...meta, archived: true, archivedAt: meta.archivedAt || Date.now() });
  }

  // 3. sessions (running:false on a cold disk scan; live registry flips it)
  for (const id of listDirs(path.join(VAULT_ROOT, 'sessions'))) {
    let meta;
    try { meta = JSON.parse(fs.readFileSync(path.join(VAULT_ROOT, 'sessions', id, 'meta.json'), 'utf8')); }
    catch { continue; }
    if (!meta || !meta.id) continue;
    idx.sessions[id] = sessionSlice(meta, false);
  }

  // 4. projects registry (derived from sessions' cwd/project + added_dirs)
  for (const s of Object.values(idx.sessions)) {
    const pseg = s.project;
    if (pseg) {
      const p = idx.projects[pseg] || (idx.projects[pseg] = { pseg, path: s.cwd || null, name: pseg, featureIds: [], sessionIds: [] });
      if (!p.path && s.cwd) p.path = s.cwd;
      if (!p.sessionIds.includes(s.id)) p.sessionIds.push(s.id);
      if (s.feature && !p.featureIds.includes(s.feature)) p.featureIds.push(s.feature);
    }
  }

  // 5. recompute feature rollups (sessionIds, status) and the ACTIVE project set. `f.projects`
  //    MIRRORS the active (pinned) set — NOT the session-derived union — so the UI can show a
  //    "disabled" lane (a project a session still lives in but that's no longer pinned).
  for (const [fid, f] of Object.entries(idx.features)) {
    const own = Object.values(idx.sessions).filter((s) => s.feature === fid && !s.archived);
    f.sessionIds = own.map((s) => s.id);
    const derivedProjects = [...new Set(own.map((s) => s.project).filter(Boolean))];
    f.status = own.length ? worstStatus(own.map((s) => s.status)) : 'inactive';
    const meta = readFeatureMeta(fid);
    const active = activeProjects(fid, derivedProjects, meta);
    // persist the mirror to feature meta (server is sole structural writer; skip 'untracked'
    // whose active set is purely derived from its sessions).
    if (fid !== 'untracked' && meta && JSON.stringify(meta.projects || []) !== JSON.stringify(active)) {
      meta.projects = active;
      writeFeatureMeta(fid, meta);
    }
    f.pinnedProjects = fid === 'untracked' ? [] : active;
    f.projects = active;
  }

  // 6. notes + backlinks (feature/project/preferences; skip _archive/, proposed/)
  indexNotesUnder(idx, 'feature', path.join(VAULT_ROOT, 'memory', 'feature'));
  indexNotesUnder(idx, 'project', path.join(VAULT_ROOT, 'memory', 'project'));
  indexPreferences(idx);

  // 7. artifacts — first-class id-keyed store (Artifacts v2). Scan vault/artifacts/*/
  //    meta.json and key by artifact id. Legacy session-nested bundles are NOT migrated
  //    (fresh-start): they simply aren't scanned. Disk is truth (invariant 12).
  indexArtifactStore(idx);

  // 8. orphan reconcile (defensive — the store scan only adds entries whose meta exists,
  //    but a meta whose entry file vanished is dropped here too).
  for (const [key, a] of Object.entries(idx.artifacts)) {
    if (a.type === 'url') continue;   // url artifacts are meta-only (no entry file on disk)
    if (!fs.existsSync(path.join(VAULT_ROOT, a.path))) delete idx.artifacts[key];
  }

  current = idx;
  writeWebIndex(current);
  return current;
}

function indexNotesUnder(idx, scope, baseDir) {
  for (const key of listDirs(baseDir)) {
    const memDir = path.join(baseDir, key);
    for (const name of listMdFiles(memDir)) {
      const abs = path.join(memDir, name);
      registerNote(idx, scope, key, abs);
    }
  }
}
function indexPreferences(idx) {
  const dir = path.join(VAULT_ROOT, 'preferences');
  for (const name of listMdFiles(dir)) {
    registerNote(idx, 'preferences', '', path.join(dir, name));
  }
}
function registerNote(idx, scope, key, abs) {
  const parsed = readNote(abs);
  if (!parsed) return;
  const rel = path.relative(VAULT_ROOT, abs).split(path.sep).join('/');
  const fm = parsed.fm || {};
  const supersededBy = fm['superseded-by'] || null;
  idx.notes[rel] = {
    title: fm.title || path.basename(abs, '.md'),
    summary: fm.summary || '',
    scope, key,
    session: fm.session || null,
    superseded: !!supersededBy,
    supersededBy,
    created: fm.created || null,
  };
  idx.backlinks[rel] = parseLinks(parsed.body || '');
}

// Re-derive one memory scope subtree into the live index (no full walk).
function reindexScope({ scope, key }) {
  const idx = getWebIndex();
  if (scope === 'preferences') indexPreferences(idx);
  else {
    const memDir = path.join(VAULT_ROOT, 'memory', scope, String(key || ''));
    // drop stale entries for this scope/key, then re-add
    for (const rel of Object.keys(idx.notes)) {
      if (idx.notes[rel].scope === scope && String(idx.notes[rel].key || '') === String(key || '')) {
        delete idx.notes[rel]; delete idx.backlinks[rel];
      }
    }
    for (const name of listMdFiles(memDir)) registerNote(idx, scope, key, path.join(memDir, name));
  }
  writeWebIndex(idx);
  return idx;
}

// Re-derive one session's meta + its feature/project rollups + its artifacts into the
// live index (so a spawn/adopt/exit keeps web.json consistent without a full rebuild).
function reindexSession(id, hint) {
  const idx = getWebIndex();
  if (!id) { writeWebIndex(idx); return idx; }
  let meta;
  try { meta = JSON.parse(fs.readFileSync(path.join(VAULT_ROOT, 'sessions', id, 'meta.json'), 'utf8')); }
  catch { meta = null; }
  if (meta && meta.id) idx.sessions[id] = sessionSlice(meta, (idx.sessions[id] || {}).running || false);

  // ensure + recompute this session's feature rollup
  if (meta && meta.feature) {
    const fid = meta.feature;
    if (!idx.features[fid]) {
      const fMeta = readFeatureMeta(fid);
      if (fMeta && fMeta.id) idx.features[fid] = featureSlice({ ...fMeta, projects: [] });
    }
    const f = idx.features[fid];
    if (f) {
      const own = Object.values(idx.sessions).filter((s) => s.feature === fid && !s.archived);
      f.sessionIds = own.map((s) => s.id);
      const derived = [...new Set(own.map((s) => s.project).filter(Boolean))];
      const fMeta = readFeatureMeta(fid);
      const active = activeProjects(fid, derived, fMeta);
      f.pinnedProjects = fid === 'untracked' ? [] : active;
      f.projects = active;   // mirror the active (pinned) set — see activeProjects()
      f.status = own.length ? worstStatus(own.map((s) => s.status)) : 'inactive';
    }
  }
  // ensure the project registry entry
  if (meta && meta.project) {
    const p = idx.projects[meta.project] || (idx.projects[meta.project] = { pseg: meta.project, path: meta.cwd || null, name: meta.project, featureIds: [], sessionIds: [] });
    if (!p.path && meta.cwd) p.path = meta.cwd;
    if (!p.sessionIds.includes(id)) p.sessionIds.push(id);
    if (meta.feature && !p.featureIds.includes(meta.feature)) p.featureIds.push(meta.feature);
  }

  // Artifacts are first-class id-keyed entities now (Artifacts v2) — sessions no longer
  // own them, so a session reindex never touches idx.artifacts. reindexArtifact handles
  // the per-artifact slice; the store scan handles the cold rebuild.
  writeWebIndex(idx);
  return idx;
}

// Refresh ONE artifact's web.json slice from its meta.json (incremental, post-register).
function reindexArtifact(aid) {
  const idx = getWebIndex();
  let meta;
  try { meta = JSON.parse(fs.readFileSync(path.join(VAULT_ROOT, 'artifacts', aid, 'meta.json'), 'utf8')); }
  catch { meta = null; }
  if (!meta || !meta.id) { delete idx.artifacts[aid]; writeWebIndex(idx); return idx; }
  const isUrl = meta.type === 'url';
  const hasThumb = fs.existsSync(path.join(VAULT_ROOT, 'artifacts', aid, 'thumb.png'));
  idx.artifacts[meta.id] = {
    id: meta.id, key: meta.id, slug: meta.slug, entry: meta.entry,
    type: meta.type || typeOf(meta.entry), title: meta.title || meta.slug,
    createdBy: meta.createdBy, session: meta.createdBy,
    refs: Array.isArray(meta.refs) ? meta.refs : [meta.createdBy],
    features: Array.isArray(meta.features) ? meta.features : [],
    path: isUrl ? null : `artifacts/${meta.id}/${meta.entry}`,
    thumb: hasThumb ? 'thumb.png' : null, created: meta.created || 0,
    ...(isUrl ? { url: meta.url, port: meta.port, live: meta.live !== false } : {}),
  };
  writeWebIndex(idx);
  return idx;
}

module.exports = {
  SCHEMA_VERSION,
  getWebIndex, rebuildWebIndex, writeWebIndex, readWebJson, clearVault,
  reindexScope, reindexSession, reindexArtifact, indexArtifactStore, emptyIndex,
};
