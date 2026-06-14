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
const { webJsonPath } = require('./layout');
const { readNote, parseLinks } = require('./notes');
const { readFeatureMeta, writeFeatureMeta } = require('./meta');
const { typeOf } = require('../artifacts/types');

const SCHEMA_VERSION = 2;

// Plan 1 indexed index.html artifacts only; Plan 4 widens to a multi-type dir-scan +
// entry-pick (see pickEntry). ARTIFACT_DIR_RE matches an artifact SLUG DIR (not a file);
// the entry inside it is chosen by pickEntry. ARTIFACT_RE is kept as a back-compat alias.
const ARTIFACT_DIR_RE = /sessions\/([^/]+)\/artifacts\/([^/]+)\/$/;
const ARTIFACT_RE = ARTIFACT_DIR_RE;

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

// Pick the registered entry for an artifact slug dir (Plan 4 §1.2). Precedence:
// (a) the entry persisted in the prior web.json (idempotent rebuild for mixed-type slugs
//     — a registered report.md must not flip to a stray index.html on a cold rebuild),
// (b) the transient registration hint (the entry just POSTed this turn),
// (c) index.html, (d) the first supported file — ALWAYS excluding thumb.png (the cached
// thumbnail is never the entry). Returns null for an empty / thumb-only slug dir.
function pickEntry(absDir, priorEntry, hintEntry) {
  const files = listFiles(absDir);
  const present = (n) => !!n && files.includes(n) && !!typeOf(n);
  if (present(priorEntry)) return priorEntry;
  if (present(hintEntry)) return hintEntry;
  if (files.includes('index.html')) return 'index.html';
  for (const f of [...files].sort()) {
    if (f === 'thumb.png') continue;
    if (typeOf(f)) return f;
  }
  return null;
}

// Scan the FIRST-CLASS artifact store: vault/artifacts/<id>/meta.json. Disk is truth.
function indexArtifactStore(idx) {
  const root = path.join(VAULT_ROOT, 'artifacts');
  idx.artifacts = {};
  for (const aid of listDirs(root)) {
    let meta;
    try { meta = JSON.parse(fs.readFileSync(path.join(root, aid, 'meta.json'), 'utf8')); } catch { meta = null; }
    if (!meta || !meta.id || !meta.entry) continue;             // skip half-written / stray dirs
    const hasThumb = fs.existsSync(path.join(root, aid, 'thumb.png'));
    idx.artifacts[meta.id] = {
      id: meta.id, key: meta.id, slug: meta.slug, entry: meta.entry,
      type: meta.type || typeOf(meta.entry),
      title: meta.title || meta.slug,
      createdBy: meta.createdBy, session: meta.createdBy,        // `session` kept = createdBy (back-compat)
      refs: Array.isArray(meta.refs) ? meta.refs : [meta.createdBy],
      features: Array.isArray(meta.features) ? meta.features : [],
      path: `artifacts/${aid}/${meta.entry}`,
      thumb: hasThumb ? 'thumb.png' : null,
      created: meta.created || 0,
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

const STATUS_RANK = { 'needs-you': 6, working: 5, active: 4, idle: 3, stopped: 2, exited: 1 };
function worstStatus(statuses) {
  let best = null; let bestRank = -1;
  for (const s of statuses) {
    const r = STATUS_RANK[s] || 0;
    if (r > bestRank) { bestRank = r; best = s; }
  }
  return best || 'idle';
}

// ── the rebuild ──────────────────────────────────────────────────────────────
function rebuildWebIndex() {
  const idx = emptyIndex();

  // 1. discard interrupted writes (invariant 12) — never touch the snapshot.
  walk(VAULT_ROOT, (abs) => {
    if (abs.endsWith('.tmp')) { try { fs.unlinkSync(abs); } catch { /* ignore */ } }
  });

  // 2. features
  for (const fid of listDirs(path.join(VAULT_ROOT, 'features'))) {
    const meta = readFeatureMeta(fid);
    if (!meta || !meta.id) continue; // malformed/half-written — skip (rebuilt next pass)
    idx.features[fid] = {
      id: meta.id, name: meta.name, slug: meta.slug,
      projects: Array.isArray(meta.projects) ? meta.projects : [],
      pinnedProjects: Array.isArray(meta.pinnedProjects) ? meta.pinnedProjects : [],
      nextIndex: meta.nextIndex || 1, created: meta.created || 0,
      sessionIds: [], status: 'idle',
    };
  }

  // 3. sessions (running:false on a cold disk scan; live registry flips it)
  for (const id of listDirs(path.join(VAULT_ROOT, 'sessions'))) {
    let meta;
    try { meta = JSON.parse(fs.readFileSync(path.join(VAULT_ROOT, 'sessions', id, 'meta.json'), 'utf8')); }
    catch { continue; }
    if (!meta || !meta.id) continue;
    idx.sessions[id] = { ...meta, running: false };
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

  // 5. recompute feature rollups (sessionIds, projects[], status) and persist drift
  for (const [fid, f] of Object.entries(idx.features)) {
    const own = Object.values(idx.sessions).filter((s) => s.feature === fid && !s.archived);
    f.sessionIds = own.map((s) => s.id);
    const derivedProjects = [...new Set(own.map((s) => s.project).filter(Boolean))];
    const projects = [...new Set([...derivedProjects, ...(f.pinnedProjects || [])])];
    f.status = own.length ? worstStatus(own.map((s) => s.status)) : 'idle';
    // write back drift to feature meta (server is sole structural writer)
    const meta = readFeatureMeta(fid);
    if (meta && JSON.stringify(meta.projects || []) !== JSON.stringify(projects)) {
      meta.projects = projects;
      writeFeatureMeta(fid, meta);
    }
    f.projects = projects;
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
  if (meta && meta.id) idx.sessions[id] = { ...meta, running: (idx.sessions[id] || {}).running || false };

  // ensure + recompute this session's feature rollup
  if (meta && meta.feature) {
    const fid = meta.feature;
    if (!idx.features[fid]) {
      const fMeta = readFeatureMeta(fid);
      if (fMeta && fMeta.id) idx.features[fid] = {
        id: fMeta.id, name: fMeta.name, slug: fMeta.slug,
        projects: [], pinnedProjects: Array.isArray(fMeta.pinnedProjects) ? fMeta.pinnedProjects : [],
        nextIndex: fMeta.nextIndex || 1, created: fMeta.created || 0, sessionIds: [], status: 'idle',
      };
    }
    const f = idx.features[fid];
    if (f) {
      const own = Object.values(idx.sessions).filter((s) => s.feature === fid && !s.archived);
      f.sessionIds = own.map((s) => s.id);
      const derived = [...new Set(own.map((s) => s.project).filter(Boolean))];
      f.projects = [...new Set([...derived, ...(f.pinnedProjects || [])])];
      f.status = own.length ? worstStatus(own.map((s) => s.status)) : 'idle';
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
  const hasThumb = fs.existsSync(path.join(VAULT_ROOT, 'artifacts', aid, 'thumb.png'));
  idx.artifacts[meta.id] = {
    id: meta.id, key: meta.id, slug: meta.slug, entry: meta.entry,
    type: meta.type || typeOf(meta.entry), title: meta.title || meta.slug,
    createdBy: meta.createdBy, session: meta.createdBy,
    refs: Array.isArray(meta.refs) ? meta.refs : [meta.createdBy],
    features: Array.isArray(meta.features) ? meta.features : [],
    path: `artifacts/${meta.id}/${meta.entry}`,
    thumb: hasThumb ? 'thumb.png' : null, created: meta.created || 0,
  };
  writeWebIndex(idx);
  return idx;
}

module.exports = {
  SCHEMA_VERSION, ARTIFACT_RE, ARTIFACT_DIR_RE,
  getWebIndex, rebuildWebIndex, writeWebIndex, readWebJson,
  reindexScope, reindexSession, reindexArtifact, indexArtifactStore, emptyIndex,
};
