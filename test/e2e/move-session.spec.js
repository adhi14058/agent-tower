// Move a session to another feature via the ⋯ menu. Feature-first: the picker lists
// features by name and POSTs the chosen FEATURE ID (fid) to /api/sessions/:id/move
// (Plan-1 §0.6a). The tree shows ONE feature at a time, so we verify the move via the
// API and by navigating to the target feature's rail avatar.
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');
const CWD = process.cwd();
test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

test('move a session to another feature via the ⋯ menu', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await (await fetch(`${srv.baseURL}/api/sessions`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: CWD, cmd: 'cat' }) })).json();
    // Pre-create a target feature; capture its fid (the move body is an existing fid).
    const tf = await (await fetch(`${srv.baseURL}/api/features`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Auth' }) })).json();
    const fid = tf.fid;
    expect(fid).toBeTruthy();

    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="tree-session-${s.id}"]`);
    await page.locator(`[data-testid="tree-session-${s.id}"]`).click();
    await page.locator('[data-testid="session-menu"]').click();
    await page.locator('[data-testid="menu-move"]').click();
    // The picker keys options off the fid (value), labelled by the feature name.
    await page.locator(`[data-testid="dialog-option-${fid}"]`).click();

    // The session's feature is now the target fid (server truth).
    await expect.poll(async () =>
      (await (await fetch(`${srv.baseURL}/api/sessions`)).json()).find((x) => x.id === s.id).feature
    ).toBe(fid);

    // Navigating to the target feature avatar shows the moved session in its tree.
    await page.locator(`[data-testid="rail-feature-${fid}"]`).click();
    await expect(page.locator('[data-testid="tree-feature-name"]')).toContainText('Auth');
    await expect(page.locator(`[data-testid="tree-session-${s.id}"]`)).toBeVisible();
  } finally { await srv.stop(); }
});
