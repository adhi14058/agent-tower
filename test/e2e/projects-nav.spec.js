const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'feature-first frontend rewrite — Plan 3'));
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');
const CWD = process.cwd();
test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

test('Projects icon: hover flyout lists projects; click opens the grid', async ({ page }) => {
  const srv = await startServer();
  try {
    await fetch(`${srv.baseURL}/api/sessions`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: CWD, cmd: 'cat' }) });
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="rail-projects"]');
    // hover -> flyout reveals a project circle
    await page.locator('[data-testid="rail-projects-wrap"]').hover();
    await expect(page.locator(`[data-testid="rail-project-${CWD}"]`)).toBeVisible();
    // click the icon -> the grid page
    await page.locator('[data-testid="rail-projects"]').click();
    await expect(page.locator('[data-testid="projects-page"]')).toBeVisible();
    await expect(page.locator(`[data-testid="project-card-${CWD}"]`)).toBeVisible();
    // Open -> leaves the grid for that project's tree
    await page.locator(`[data-testid="project-open-${CWD}"]`).click();
    await expect(page.locator('[data-testid="projects-page"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="session-tree"]')).toBeVisible();
  } finally { await srv.stop(); }
});
