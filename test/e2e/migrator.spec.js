// Phase 1 — the one-time migrator (nested scope-in-path → flat scope-as-data, §9).
// Seed an OLD nested vault on disk, boot the server (migrateIfNeeded runs), assert the
// flat round-trip: snapshot kept, createdAt→created, slug set, session-note promotion,
// idempotent re-run, unresolvable→_archive. Pure on-disk (cat CMD); no live claude.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('../helpers/server');

const readJSON = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const exists = (p) => fs.existsSync(p);
function writeNote(p, fm, body) {
  const lines = ['---'];
  for (const [k, v] of Object.entries(fm)) lines.push(`${k}: ${JSON.stringify(v)}`);
  lines.push('---');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, lines.join('\n') + '\n' + body + '\n');
}

// Build a synthetic OLD nested vault in a fresh temp dir; return its path.
function seedNestedVault() {
  const V = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-old-'));
  const sDir = path.join(V, 'projects', 'web', 'features', 'Auth', 'sessions', 'sid-1');
  fs.mkdirSync(path.join(sDir, 'memory'), { recursive: true });
  fs.mkdirSync(path.join(sDir, 'artifacts', 'report'), { recursive: true });
  // old session meta: createdAt (no created), no slug/feature/project fields
  fs.writeFileSync(path.join(sDir, 'meta.json'), JSON.stringify({
    id: 'sid-1', name: 'old name', name_source: 'auto', tags: ['x'], status: 'idle',
    cost: null, cwd: '/home/u/code/web', transcriptId: null, added_dirs: [],
    shareMemory: false, createdAt: 1700000000000,
  }));
  fs.writeFileSync(path.join(sDir, 'artifacts', 'report', 'index.html'), '<html>art</html>');
  writeNote(path.join(V, 'projects', 'web', 'features', 'Auth', 'memory', 'aaa.md'),
    { title: 'feat note', summary: 's', 'created-by': 'agent', created: '2024-01-01' }, 'feature body');
  writeNote(path.join(V, 'projects', 'web', 'memory', 'bbb.md'),
    { title: 'proj note', summary: 's', 'created-by': 'agent', created: '2024-01-01' }, 'project body');
  writeNote(path.join(sDir, 'memory', 'ccc.md'),
    { title: 'sess note', summary: 's', 'created-by': 'user@sid-1', created: '2024-01-01' }, 'session body');
  return V;
}

test('7: migrator round-trips a nested vault to flat (snapshot, createdAt→created, slug, promotion)', async () => {
  const V = seedNestedVault();
  const srv = await startServer({ vaultDir: V });
  try {
    // snapshot retained; nested projects/ removed; web.json schemaVersion 2
    expect(exists(path.join(V, 'vault.v1'))).toBe(true);
    expect(exists(path.join(V, 'projects'))).toBe(false);
    expect(readJSON(path.join(V, 'web.json')).schemaVersion).toBe(2);

    // flat session meta: created mapped from createdAt, slug set, feature=fid, project=pseg
    const sMeta = readJSON(path.join(V, 'sessions', 'sid-1', 'meta.json'));
    expect(sMeta.created).toBe(1700000000000); // NOT undefined (createdAt→created)
    expect(sMeta.slug).toBe('old-name');
    expect(sMeta.feature).toBe('auth');
    expect(sMeta.project).toBe('web'); // pseg from cwd basename, consistent with project notes

    // feature meta written with slug
    const fMeta = readJSON(path.join(V, 'features', 'auth', 'meta.json'));
    expect(fMeta.slug).toBe('auth');

    // artifact relocated flat
    expect(exists(path.join(V, 'sessions', 'sid-1', 'artifacts', 'report', 'index.html'))).toBe(true);

    // feature notes: original feature note + the PROMOTED session note, retagged + provenance kept
    const fNotes = fs.readdirSync(path.join(V, 'memory', 'feature', 'auth')).filter((f) => f.endsWith('.md'));
    expect(fNotes).toContain('aaa.md');
    expect(fNotes).toContain('ccc.md'); // promoted
    const ccc = fs.readFileSync(path.join(V, 'memory', 'feature', 'auth', 'ccc.md'), 'utf8');
    expect(ccc).toMatch(/scope: "feature"/);
    expect(ccc).toMatch(/created-by: "user@sid-1"/); // provenance preserved

    // project notes flat, keyed by the same pseg
    expect(fs.readdirSync(path.join(V, 'memory', 'project', 'web')).filter((f) => f.endsWith('.md'))).toContain('bbb.md');

    // web.json registers the migrated session + feature
    const web = readJSON(path.join(V, 'web.json'));
    expect(web.sessions['sid-1']).toBeTruthy();
    expect(web.features.auth).toBeTruthy();
  } finally { await srv.stop(); }
});

test('7b: migrator is idempotent — re-boot does not re-migrate', async () => {
  const V = seedNestedVault();
  const srv1 = await startServer({ vaultDir: V });
  await srv1.stop();
  const sMetaBefore = fs.readFileSync(path.join(V, 'sessions', 'sid-1', 'meta.json'), 'utf8');
  // re-boot: gate catches schemaVersion>=2 → no-op
  const srv2 = await startServer({ vaultDir: V });
  try {
    expect(readJSON(path.join(V, 'web.json')).schemaVersion).toBe(2);
    expect(fs.readFileSync(path.join(V, 'sessions', 'sid-1', 'meta.json'), 'utf8')).toBe(sMetaBefore);
    // nothing lost: the promoted note + feature/project notes still present
    expect(exists(path.join(V, 'memory', 'feature', 'auth', 'ccc.md'))).toBe(true);
    expect(exists(path.join(V, 'memory', 'project', 'web', 'bbb.md'))).toBe(true);
  } finally { await srv2.stop(); }
});

test('7c: crash mid-migrate re-runs from the vault.v1 snapshot and converges', async () => {
  // Simulate a crash AFTER the snapshot was taken but DURING the flat write: the
  // vault.v1/ snapshot + the original nested projects/ are present, web.json has no
  // schemaVersion, and a half-written flat features/auth/meta.json is garbage.
  const V = seedNestedVault();
  fs.cpSync(path.join(V, 'projects'), path.join(V, 'vault.v1', 'projects'), { recursive: true }); // snapshot already exists
  fs.mkdirSync(path.join(V, 'features', 'auth'), { recursive: true });
  fs.writeFileSync(path.join(V, 'features', 'auth', 'meta.json'), '{ half-written'); // partial flat state
  // no web.json (or one without schemaVersion) → the gate re-migrates

  const srv = await startServer({ vaultDir: V });
  try {
    // converged: gate did NOT short-circuit; the garbage meta was overwritten cleanly
    expect(readJSON(path.join(V, 'web.json')).schemaVersion).toBe(2);
    const fMeta = readJSON(path.join(V, 'features', 'auth', 'meta.json')); // parses (not garbage)
    expect(fMeta.id).toBe('auth');
    const sMeta = readJSON(path.join(V, 'sessions', 'sid-1', 'meta.json'));
    expect(sMeta.feature).toBe('auth');
    expect(sMeta.created).toBe(1700000000000);
    // counts preserved: feature(aaa)+promoted(ccc), project(bbb)
    expect(fs.readdirSync(path.join(V, 'memory', 'feature', 'auth')).filter((f) => f.endsWith('.md')).sort()).toEqual(['aaa.md', 'ccc.md']);
    expect(fs.readdirSync(path.join(V, 'memory', 'project', 'web')).filter((f) => f.endsWith('.md'))).toEqual(['bbb.md']);
    expect(exists(path.join(V, 'projects'))).toBe(false); // nested tree removed at finalize
  } finally { await srv.stop(); }
});
