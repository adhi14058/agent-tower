const { test, expect } = require('@playwright/test');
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

    // enumerated as stopped/not-running; reserved hidden; null-transcript present
    expect(byId['sess-a']).toMatchObject({ running: false, status: 'stopped', feature: 'auth' });
    expect(byId['sess-b']).toMatchObject({ running: false, transcriptId: null });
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
