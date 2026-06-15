// v6 §4a — artifact rehydration after a server restart (repro-first regression guard).
//
// Root cause confirmed during P5: the on-disk path is sound. `promoteBundle` renames the
// WHOLE staging dir into the first-class id-keyed store (vault/artifacts/<id>/), the
// artifact's meta.json carries refs:[session], and boot's rebuildWebIndex() rescans that
// store (indexArtifactStore) — so a REGISTERED artifact deterministically reappears after a
// restart, against a STABLE dormant session id. This test locks that round-trip.
//
// (The one loss path is a NEVER-registered staging bundle — POST + the PostToolUse hook
// both failed — which was never in web.json even pre-restart, so it's a delivery gap, not
// §4a's "linked before, gone after" symptom. See the P5 progress REVIEW-ME.)
//
// Fixture-based: we drop a fixture on disk + POST /api/artifacts (never the live skill),
// stop the server, restart against the SAME vault dir, and re-fetch.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('../helpers/server');

const CWD = process.cwd();

async function post(baseURL, p, body) {
  const res = await fetch(`${baseURL}${p}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function get(baseURL, p) {
  const res = await fetch(`${baseURL}${p}`);
  return { status: res.status, json: await res.json().catch(() => null) };
}
function seedFile(vaultDir, id, slug, name, content) {
  const dir = path.join(vaultDir, 'sessions', id, 'artifacts', slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), content);
}

test('§4a: a promoted artifact rehydrates after a server restart (create → restart → reopen)', async () => {
  // Own the vault dir so it survives the first server's stop() (createdVault=false path).
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tower-rehydrate-'));
  try {
    // ── boot 1: create a session, seed + promote an artifact ──────────────────
    let srv = await startServer({ cmd: 'cat', vaultDir });
    const s = (await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat', feature: 'Auth' })).json;
    expect(s && s.id).toBeTruthy();

    seedFile(vaultDir, s.id, 'demo', 'index.html', '<h1>fixture-one</h1>');
    const reg = await post(srv.baseURL, '/api/artifacts', {
      project: s.project, feature: s.feature, session: s.id, slug: 'demo', title: 'Demo One',
    });
    expect(reg.status).toBe(200);
    const aid = reg.json.id;

    // present before the restart (the right panel reads this exact endpoint)
    const before = await get(srv.baseURL, `/api/artifacts?session=${encodeURIComponent(s.id)}`);
    expect(before.json.artifacts.map((a) => a.id)).toContain(aid);
    // promotion moved the whole bundle into the first-class store
    expect(fs.existsSync(path.join(vaultDir, 'artifacts', aid, 'meta.json'))).toBe(true);

    await srv.stop();

    // ── boot 2: SAME vault → the session is dormant, the artifact rehydrates ───
    srv = await startServer({ cmd: 'cat', vaultDir });
    try {
      // the dormant session keeps its id (rehydrated from web.json). The §4a deliverable is
      // artifact PRESENCE keyed to that stable id — the dormant status itself is P3's
      // concern, so we only assert the row survives, not its specific status.
      const sessions = await get(srv.baseURL, '/api/sessions');
      const row = (sessions.json || []).find((x) => x.id === s.id);
      expect(row).toBeTruthy();

      // the artifact reappears in the right-panel feed, keyed to the SAME stable session id
      const after = await get(srv.baseURL, `/api/artifacts?session=${encodeURIComponent(s.id)}`);
      const found = after.json.artifacts.find((a) => a.id === aid);
      expect(found).toBeTruthy();
      expect(found.slug).toBe('demo');
      expect(found.title).toBe('Demo One');
      expect(found.refs).toContain(s.id);

      // and its bytes still serve from the id-keyed store
      const fileRes = await fetch(`${srv.baseURL}/api/artifacts/file/${encodeURIComponent(aid)}/index.html`);
      expect(fileRes.status).toBe(200);
      expect(await fileRes.text()).toContain('fixture-one');
    } finally {
      await srv.stop();
    }
  } finally {
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }
});
