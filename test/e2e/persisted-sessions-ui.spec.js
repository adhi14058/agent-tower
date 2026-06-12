// Browser e2e for the headline persisted-sessions UX: a STOPPED (on-disk, not running)
// session renders in the tree with the slate "stopped" status dot, and clicking the row
// resumes it — the UI click fires POST /api/sessions/:id/resume and the server spawns a
// live session.
//
// Determinism note: resume spawns `${FLEET_RESUME_CMD} <transcriptId>`. We pin
// FLEET_RESUME_CMD='cat', so the spawned cmd is `cat T-b`; `cat` with a file arg that
// doesn't exist errors and exits within milliseconds (it only blocks on stdin when given
// no args). So a "live terminal stays mounted" / API-poll-for-running assertion would be
// racy/fail. Instead we capture the resume POST response synchronously off the wire with
// page.waitForResponse — it carries `running:true` + `resumed:'spawn'` before the PTY can
// exit, proving the click → /resume → live-spawn wiring deterministically.

const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'feature-first frontend rewrite — Plan 3'));
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { startServer, REPO_ROOT } = require('../helpers/server');

test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

// Write a stopped session's meta.json into a hermetic vault (BEFORE the server boots, so
// rebuildManifest indexes it). Mirrors seedSession in persisted-sessions.spec.js.
function seedSession(vaultDir, project, feature, id, meta) {
  const dir = path.join(vaultDir, 'projects', project, 'features', feature, 'sessions', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({
    id, name: meta.name || id, name_source: 'auto', tags: [], status: 'idle',
    cost: null, cwd: meta.cwd || '/tmp/proj', transcriptId: meta.transcriptId ?? null,
    added_dirs: [], shareMemory: false, createdAt: 1, ...meta,
  }));
}

test('a stopped session renders (slate) in the tree and clicking it resumes a live session', async ({ page }) => {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-bui-'));
  const projPath = '/tmp/fleet-bui-proj';
  fs.mkdirSync(projPath, { recursive: true });
  // Seed a navigable project so GET /api/projects lists it and the UI can open it.
  fs.writeFileSync(path.join(vaultDir, 'projects.json'), JSON.stringify([{ name: 'proj', path: projPath }]));
  // Seed a stopped session under that project, cwd == the project path so projectPath matches.
  seedSession(vaultDir, 'proj', 'auth', 'bsess', { name: 'oauth spike', transcriptId: 'T-b', cwd: projPath });

  const srv = await startServer({ vaultDir, env: { FLEET_RESUME_CMD: 'cat' } });
  try {
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');

    // Boot lands on the first session's project (no running sessions → ss[0].projectPath),
    // so the stopped row should be present. If it isn't, navigate to the project via the rail.
    if (await page.getByTestId('tree-session-bsess').count() === 0) {
      await page.locator('[data-testid="rail-projects-wrap"]').hover();
      await page.locator(`[data-testid="rail-project-${projPath}"]`).click();
    }

    // (a) the stopped row renders, with the slate "stopped" status dot.
    await expect(page.getByTestId('tree-session-bsess')).toBeVisible();
    await expect(page.getByTestId('session-dot-bsess')).toHaveAttribute('data-status', 'stopped');

    // (b) clicking the row fires POST /api/sessions/bsess/resume and the server spawns a
    // live session — captured synchronously off the wire so the cat PTY's exit can't race us.
    const [resp] = await Promise.all([
      page.waitForResponse((r) =>
        r.url().includes('/api/sessions/bsess/resume') && r.request().method() === 'POST'),
      page.getByTestId('tree-session-bsess').click(),
    ]);
    expect(resp.status()).toBe(201);
    const body = await resp.json();
    expect(body.running).toBe(true);     // resume spawned a live session
    expect(body.resumed).toBe('spawn');  // a fresh spawn, not a focus of an existing live one
    expect(body.feature).toBe('auth');   // spawned in the stopped session's scope
  } finally {
    await srv.stop();
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }
});
