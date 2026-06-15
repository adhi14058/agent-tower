// Import inbox (cross-project) — global discovery of raw ~/.claude transcripts + bulk adopt.
// Backed by GET /api/transcripts/groups (cheap accordion headers), GET /api/transcripts?dir=
// (lazy per-project rows, traversal-guarded), and POST /api/sessions/adopt-bulk (server derives
// each item's pseg from its cwd; cross-project selections allowed). The Claude projects dir is
// pointed at a hermetic fixture via TOWER_CLAUDE_PROJECTS_DIR; the vault is the helper's temp dir
// (passed explicitly so the test knows the internal/ops project's cwd to assert it's excluded).
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');

const enc = (p) => p.replace(/\//g, '-'); // the lossy ~/.claude/projects encoding

// Write a raw transcript for `cwd` under the fixture Claude-projects dir; returns its abs path.
function writeTranscript(claudeDir, cwd, name, prompt) {
  const dir = path.join(claudeDir, enc(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const tid = path.join(dir, `${name}.jsonl`);
  fs.writeFileSync(tid, JSON.stringify({ type: 'user', cwd, message: { role: 'user', content: prompt } }) + '\n');
  return tid;
}
function touch(file, secAgo) { const t = Date.now() / 1000 - secAgo; fs.utimesSync(file, t, t); }

async function get(baseURL, p) {
  const r = await fetch(`${baseURL}${p}`);
  return { status: r.status, body: r.ok ? await r.json() : null };
}
async function post(baseURL, p, body) {
  const r = await fetch(`${baseURL}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: r.status === 204 ? null : await r.json() };
}

// One fixture tree shared by the REST assertions: alpha (2 transcripts, newest), beta (1, older),
// gamma (1 — pre-imported so it's excluded), and a synthetic "internal" group whose cwd is the
// vault root (must be excluded). Returns the handles a test needs.
function makeFixture() {
  const claudeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tower-claude-'));
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tower-vault-'));
  const ALPHA = '/tower-imp-e2e/alpha';
  const BETA = '/tower-imp-e2e/beta';
  const GAMMA = '/tower-imp-e2e/gamma';
  const a1 = writeTranscript(claudeDir, ALPHA, 'a1', 'fix the alpha bug'); touch(a1, 1);
  const a2 = writeTranscript(claudeDir, ALPHA, 'a2', 'add an alpha feature'); touch(a2, 2);
  const b1 = writeTranscript(claudeDir, BETA, 'b1', 'why does beta 500'); touch(b1, 100);
  const g1 = writeTranscript(claudeDir, GAMMA, 'g1', 'gamma rewrite'); touch(g1, 50);
  // A transcript whose cwd IS the vault root — the reserved internal/ops project. Must not surface.
  const int1 = writeTranscript(claudeDir, vaultDir, 'int1', 'ops consolidate'); touch(int1, 5);
  return { claudeDir, vaultDir, ALPHA, BETA, GAMMA, a1, a2, b1, g1, int1 };
}

test('import inbox: groups exclude fully-imported + internal, sorted newest-first; lazy rows + traversal guard', async () => {
  const fx = makeFixture();
  const srv = await startServer({ vaultDir: fx.vaultDir, env: { TOWER_CLAUDE_PROJECTS_DIR: fx.claudeDir } });
  try {
    // Pre-import gamma so it counts as already-imported (excluded from the inbox).
    const adopted = await post(srv.baseURL, '/api/sessions/adopt', { feature: 'untracked', transcriptId: fx.g1, cwd: fx.GAMMA });
    expect(adopted.status).toBe(201);

    const groups = (await get(srv.baseURL, '/api/transcripts/groups')).body.groups;
    const names = groups.map((g) => g.projectName);
    expect(names).toContain('alpha');
    expect(names).toContain('beta');
    expect(names).not.toContain('gamma');                 // fully imported → hidden
    expect(groups.some((g) => g.projectPath === fx.vaultDir)).toBe(false); // internal/vault → excluded
    // newest-first: alpha (latest 1s ago) before beta (100s ago)
    expect(names.indexOf('alpha')).toBeLessThan(names.indexOf('beta'));
    const alpha = groups.find((g) => g.projectName === 'alpha');
    expect(alpha.count).toBe(2);
    expect(alpha.unimported).toBe(2);

    // Lazy per-project rows carry firstPrompt.
    const rows = (await get(srv.baseURL, `/api/transcripts?dir=${encodeURIComponent(alpha.dir)}`)).body.transcripts;
    expect(rows.length).toBe(2);
    expect(rows.map((r) => r.firstPrompt).join(' ')).toContain('alpha');

    // Traversal / bad dir guards → 400.
    expect((await get(srv.baseURL, '/api/transcripts?dir=..')).status).toBe(400);
    expect((await get(srv.baseURL, `/api/transcripts?dir=${encodeURIComponent('a/b')}`)).status).toBe(400);
    expect((await get(srv.baseURL, '/api/transcripts')).status).toBe(400);
  } finally {
    await srv.stop();
    fs.rmSync(fx.claudeDir, { recursive: true, force: true });
    fs.rmSync(fx.vaultDir, { recursive: true, force: true });
  }
});

test('import inbox: adopt-bulk spanning two projects creates dormant sessions, tracks both, widens feature', async () => {
  const fx = makeFixture();
  const srv = await startServer({ vaultDir: fx.vaultDir, env: { TOWER_CLAUDE_PROJECTS_DIR: fx.claudeDir } });
  try {
    // Import one alpha transcript + the beta transcript into Untracked in a single call.
    const res = await post(srv.baseURL, '/api/sessions/adopt-bulk', {
      feature: 'untracked',
      items: [{ transcriptId: fx.a1, cwd: fx.ALPHA }, { transcriptId: fx.b1, cwd: fx.BETA }],
    });
    expect(res.status).toBe(201);
    expect(res.body.created.length).toBe(2);

    // Both surface as dormant (not-running) sessions bound to their transcripts.
    const sessions = (await get(srv.baseURL, '/api/sessions')).body;
    const sa = sessions.find((s) => s.transcriptId === fx.a1);
    const sb = sessions.find((s) => s.transcriptId === fx.b1);
    expect(sa && sa.running).toBe(false);
    expect(sb && sb.running).toBe(false);
    expect([sa.project, sb.project].sort()).toEqual(['alpha', 'beta']);

    // Both source projects are now tracked, and Untracked's derived project set widened to both.
    const projects = (await get(srv.baseURL, '/api/projects')).body.map((p) => p.name);
    expect(projects).toEqual(expect.arrayContaining(['alpha', 'beta']));
    const untracked = (await get(srv.baseURL, '/api/features')).body.find((f) => f.id === 'untracked');
    expect(untracked.projects).toEqual(expect.arrayContaining(['alpha', 'beta']));

    // The imported transcripts drop off the inbox: beta (its only one) disappears; alpha shows 1 left.
    const groups2 = (await get(srv.baseURL, '/api/transcripts/groups')).body.groups;
    expect(groups2.some((g) => g.projectName === 'beta')).toBe(false);
    const alpha2 = groups2.find((g) => g.projectName === 'alpha');
    expect(alpha2.unimported).toBe(1);
  } finally {
    await srv.stop();
    fs.rmSync(fx.claudeDir, { recursive: true, force: true });
    fs.rmSync(fx.vaultDir, { recursive: true, force: true });
  }
});

test.describe('import inbox UI', () => {
  test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

  test('Import pill opens the inbox and lists project groups', async ({ page }) => {
    const fx = makeFixture();
    const srv = await startServer({ vaultDir: fx.vaultDir, env: { TOWER_CLAUDE_PROJECTS_DIR: fx.claudeDir } });
    try {
      await page.goto(srv.baseURL);
      await page.getByTestId('rail-global-import').click();
      await expect(page.getByTestId('import-page')).toBeVisible();
      // alpha + beta + gamma render; the internal/vault group is excluded → 3, not 4.
      await expect(page.getByTestId('import-group')).toHaveCount(3);
      await expect(page.getByText('alpha')).toBeVisible();
    } finally {
      await srv.stop();
      fs.rmSync(fx.claudeDir, { recursive: true, force: true });
      fs.rmSync(fx.vaultDir, { recursive: true, force: true });
    }
  });
});
