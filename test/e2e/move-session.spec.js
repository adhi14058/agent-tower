const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'feature-first frontend rewrite — Plan 3'));
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');
const CWD = process.cwd();
test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

test('move a session to another feature via the ⋯ menu', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await (await fetch(`${srv.baseURL}/api/sessions`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: CWD, cmd: 'cat' }) })).json();
    // pre-create a target feature
    await fetch(`${srv.baseURL}/api/features`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project: s.project, name: 'Auth' }) });
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="tree-session-${s.id}"]`);
    await page.locator(`[data-testid="tree-session-${s.id}"]`).click();
    await page.locator('[data-testid="session-menu"]').click();
    await page.locator('[data-testid="menu-move"]').click();
    await page.locator('[data-testid="dialog-option-Auth"]').click();
    // The tree refreshes (tree broadcast) and the session now sits under Auth.
    await expect(page.locator('[data-testid="session-tree"]')).toContainText('Auth');
    await expect.poll(async () =>
      (await (await fetch(`${srv.baseURL}/api/sessions`)).json()).find((x) => x.id === s.id).feature
    ).toBe('Auth');
  } finally { await srv.stop(); }
});
