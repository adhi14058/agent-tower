// Browser e2e for the headline persisted-sessions UX (feature-first, flat vault): a
// DORMANT (on-disk, not running) session rehydrates into the tree with the slate
// "stopped" dot, and clicking the row resumes it — the UI click fires POST
// /api/sessions/:id/resume and the server spawns a live session.
//
// We produce the dormant session the real way: spawn it on one server (which writes
// the flat vault + feature), stop the server (the PTY dies), then boot a SECOND server
// on the SAME vault — the session rehydrates as dormant. (Hand-seeding flat meta would
// duplicate the migrator's job; spawning is the durable contract.)
//
// Determinism: resume spawns `${FLEET_RESUME_CMD}` (pinned to 'cat', which blocks on
// stdin and stays alive). We capture the resume POST off the wire with
// page.waitForResponse — it carries running:true + resumed:'spawn' deterministically.
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { startServer, REPO_ROOT } = require('../helpers/server');

const CWD = process.cwd();
test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

test('a dormant session renders (slate) in the tree and clicking it resumes a live session', async ({ page }) => {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-bui-'));

  // Server 1: spawn a session in feature "Auth" (fid 'auth'), then stop so it goes dormant.
  const srv1 = await startServer({ vaultDir });
  const s = await (await fetch(`${srv1.baseURL}/api/sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: CWD, cmd: 'cat', feature: 'Auth' }),
  })).json();
  expect(s.feature).toBe('auth');
  await srv1.stop();

  // Server 2: same vault → the session rehydrates dormant.
  const srv = await startServer({ vaultDir, env: { FLEET_RESUME_CMD: 'cat' } });
  try {
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');

    // Boot lands on the (only) session's feature 'auth'; if not, select it from the rail.
    if (await page.getByTestId(`tree-session-${s.id}`).count() === 0) {
      await page.locator('[data-testid="rail-feature-auth"]').click();
    }

    // (a) the dormant row renders, with the slate "stopped" status dot + dormant marker.
    await expect(page.getByTestId(`tree-session-${s.id}`)).toBeVisible();
    await expect(page.getByTestId(`session-dot-${s.id}`)).toHaveAttribute('data-status', 'dormant');
    await expect(page.getByTestId(`tree-session-${s.id}`)).toHaveAttribute('data-dormant', 'true');

    // (b) clicking the row fires POST /api/sessions/:id/resume → a live spawn (201).
    const [resp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes(`/api/sessions/${s.id}/resume`) && r.request().method() === 'POST'),
      page.getByTestId(`tree-session-${s.id}`).click(),
    ]);
    expect(resp.status()).toBe(201);
    const body = await resp.json();
    expect(body.running).toBe(true);
    expect(body.resumed).toBe('spawn');
    expect(body.feature).toBe('auth'); // spawned in the dormant session's scope
  } finally {
    await srv.stop();
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }
});
