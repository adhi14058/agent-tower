const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'manifest.json → web.json; superseded by flat-vault.spec'));
const fs = require('fs');
const path = require('path');
const os = require('os');
const { startServer } = require('../helpers/server');

// Write a stopped session's meta.json into a hermetic vault (BEFORE the server boots, so
// rebuildManifest indexes it).
function seedSession(vaultDir, project, feature, id, meta) {
  const dir = path.join(vaultDir, 'projects', project, 'features', feature, 'sessions', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({
    id, name: meta.name || id, name_source: 'auto', tags: [], status: 'idle',
    cost: null, cwd: meta.cwd || '/tmp/proj', transcriptId: meta.transcriptId ?? null,
    added_dirs: [], shareMemory: false, createdAt: 1, ...meta,
  }));
}

test('persisted sessions enumerate as stopped; reserved hidden; archive hides (file kept); resume spawns live', async ({ request }) => {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-persist-'));
  seedSession(vaultDir, 'proj', 'auth', 'sess-a', { name: 'oauth spike', transcriptId: 'T-a', cwd: '/tmp/proj' });
  seedSession(vaultDir, 'proj', 'auth', 'sess-b', { name: 'no transcript', transcriptId: null, cwd: '/tmp/proj' });
  seedSession(vaultDir, 'internal', 'Unfiled', 'sess-x', { name: 'reserved', transcriptId: 'T-x' });

  const srv = await startServer({ vaultDir, env: { FLEET_RESUME_CMD: 'cat' } });
  try {
    let list = await (await request.get(`${srv.baseURL}/api/sessions`)).json();
    const byId = Object.fromEntries(list.map((s) => [s.id, s]));

    // enumerated as stopped/not-running; reserved hidden; empty (null-transcript) hidden
    expect(byId['sess-a']).toMatchObject({ running: false, status: 'stopped', feature: 'auth' });
    expect(byId['sess-b']).toBeUndefined(); // null transcript → non-resumable → hidden
    expect(byId['sess-x']).toBeUndefined();

    // archive hides it; meta.json still on disk (never deleted); idempotent
    let resp = await request.post(`${srv.baseURL}/api/sessions/sess-a/archive`, { data: {} });
    expect(resp.ok()).toBeTruthy();
    const resp2 = await request.post(`${srv.baseURL}/api/sessions/sess-a/archive`, { data: {} });
    expect(resp2.ok()).toBeTruthy(); // idempotent
    list = await (await request.get(`${srv.baseURL}/api/sessions`)).json();
    expect(list.find((s) => s.id === 'sess-a')).toBeUndefined();
    const metaPath = path.join(vaultDir, 'projects/proj/features/auth/sessions/sess-a/meta.json');
    expect(fs.existsSync(metaPath)).toBeTruthy();
    expect(JSON.parse(fs.readFileSync(metaPath, 'utf8')).archived).toBe(true);

    // resume spawns a live session in the right scope (deterministic cat, no real claude)
    resp = await request.post(`${srv.baseURL}/api/sessions/sess-a/resume`, {
      data: { transcriptId: 'T-resume', path: '/tmp/proj', project: 'proj', feature: 'auth' },
    });
    expect(resp.status()).toBe(201);
    const fresh = await resp.json();
    expect(fresh).toMatchObject({ running: true, feature: 'auth' });
  } finally {
    await srv.stop();
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }
});

test('a persisted row whose transcript goes live is deduped (live wins, by transcriptId)', async ({ request }) => {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-dedup-'));
  // Seed a ghost BEFORE boot so it is genuinely in the manifest.
  seedSession(vaultDir, 'proj', 'Unfiled', 'ghost', { transcriptId: 'T-dup', cwd: '/tmp/proj' });
  const srv = await startServer({ vaultDir, env: { FLEET_RESUME_CMD: 'cat' } });
  try {
    // ghost is listed as a stopped row at first
    let list = await (await request.get(`${srv.baseURL}/api/sessions`)).json();
    expect(list.find((s) => s.id === 'ghost')).toMatchObject({ running: false, transcriptId: 'T-dup' });

    // bring a LIVE session online and claim transcript T-dup (different id)
    const created = await (await request.post(`${srv.baseURL}/api/sessions`, { data: { path: '/tmp', name: 'proj' } })).json();
    await request.post(`${srv.baseURL}/api/sessions/${created.id}/transcript`, { data: { transcriptId: 'T-dup' } });

    // now the ghost (same transcript, different id) must be deduped out — exactly one T-dup row, live
    list = await (await request.get(`${srv.baseURL}/api/sessions`)).json();
    const dup = list.filter((s) => s.transcriptId === 'T-dup');
    expect(dup.length).toBe(1);
    expect(dup[0].running).toBe(true);
    expect(list.find((s) => s.id === 'ghost')).toBeUndefined();
  } finally {
    await srv.stop();
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }
});

test('resume passes the UUID (not the .jsonl path) to claude --resume, and archives the source row (no cascade)', async ({ request }) => {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-resume-'));
  // A real transcript file so the row is shown (not hidden as empty); transcriptId is its PATH,
  // exactly as the hooks store it (…/<uuid>.jsonl).
  const uuid = 'c52a6ee1-5f21-466b-97c3-c3c6e40a78f4';
  const tdir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-tx-'));
  const tpath = path.join(tdir, `${uuid}.jsonl`);
  fs.writeFileSync(tpath, 'x'.repeat(500)); // >=200 bytes so it counts as a usable transcript
  seedSession(vaultDir, 'proj', 'auth', 'realsess', { name: 'real convo', transcriptId: tpath, cwd: '/tmp' });

  const srv = await startServer({ vaultDir, env: { FLEET_RESUME_CMD: 'cat' } });
  try {
    let list = await (await request.get(`${srv.baseURL}/api/sessions`)).json();
    expect(list.find((s) => s.id === 'realsess')).toMatchObject({ running: false, status: 'stopped' });

    // resume it the way the UI does (transcriptId = the path + scope)
    const resp = await request.post(`${srv.baseURL}/api/sessions/realsess/resume`, {
      data: { transcriptId: tpath, path: '/tmp', project: 'proj', feature: 'auth' },
    });
    expect(resp.status()).toBe(201);
    const fresh = await resp.json();
    expect(fresh.running).toBe(true);
    // the spawned command must use the bare UUID, NOT the .jsonl path
    expect(fresh.cmd).toContain(uuid);
    expect(fresh.cmd).not.toContain('.jsonl');
    expect(fresh.cmd).not.toContain(tpath);

    // the source row is archived → it no longer appears (clicking it again can't re-spawn)
    list = await (await request.get(`${srv.baseURL}/api/sessions`)).json();
    expect(list.find((s) => s.id === 'realsess')).toBeUndefined();
    const metaPath = path.join(vaultDir, 'projects/proj/features/auth/sessions/realsess/meta.json');
    expect(JSON.parse(fs.readFileSync(metaPath, 'utf8')).archived).toBe(true);
  } finally {
    await srv.stop();
    fs.rmSync(vaultDir, { recursive: true, force: true });
    fs.rmSync(tdir, { recursive: true, force: true });
  }
});

test('empty/orphaned persisted sessions are hidden (null transcript or missing .jsonl)', async ({ request }) => {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-empty-'));
  seedSession(vaultDir, 'proj', 'Unfiled', 'nulltx', { transcriptId: null });
  seedSession(vaultDir, 'proj', 'Unfiled', 'missingtx', { transcriptId: '/tmp/does-not-exist-9c1f2.jsonl' });
  seedSession(vaultDir, 'proj', 'Unfiled', 'realtx', { transcriptId: 'bare-usable-id' }); // non-path id → usable
  const srv = await startServer({ vaultDir, env: { FLEET_RESUME_CMD: 'cat' } });
  try {
    const list = await (await request.get(`${srv.baseURL}/api/sessions`)).json();
    expect(list.find((s) => s.id === 'nulltx')).toBeUndefined();
    expect(list.find((s) => s.id === 'missingtx')).toBeUndefined();
    expect(list.find((s) => s.id === 'realtx')).toMatchObject({ running: false, status: 'stopped' });
  } finally {
    await srv.stop();
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }
});

test('a closed (DELETEd) session stays closed across a server restart (archived, not resurfaced)', async ({ request }) => {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-restart-'));
  let srv = await startServer({ vaultDir });
  let createdId;
  try {
    const created = await (await request.post(`${srv.baseURL}/api/sessions`, { data: { path: '/tmp', name: 'proj' } })).json();
    createdId = created.id;
    const del = await request.delete(`${srv.baseURL}/api/sessions/${createdId}`);
    expect(del.status()).toBe(204);
    const list = await (await request.get(`${srv.baseURL}/api/sessions`)).json();
    expect(list.find((s) => s.id === createdId)).toBeUndefined();
  } finally {
    await srv.stop();
  }
  // restart against the SAME vault — the closed session must NOT reappear as 'stopped'
  srv = await startServer({ vaultDir });
  try {
    const list = await (await request.get(`${srv.baseURL}/api/sessions`)).json();
    expect(list.find((s) => s.id === createdId)).toBeUndefined();
  } finally {
    await srv.stop();
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }
});
