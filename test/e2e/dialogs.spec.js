// Phase A: native dialogs replaced by the Phosphor DialogProvider.
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');
const CWD = process.cwd();

test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

async function newSession(baseURL) {
  const res = await fetch(`${baseURL}/api/sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: CWD, cmd: 'cat' }),
  });
  return res.json();
}

test('add-feature uses the modal prompt, not window.prompt', async ({ page }) => {
  const srv = await startServer();
  try {
    await newSession(srv.baseURL);
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');
    await page.locator('[data-testid="tree-add-feature"]').click();
    await expect(page.locator('[data-testid="dialog"]')).toBeVisible();
    await page.locator('[data-testid="dialog-input"]').fill('Billing');
    await page.locator('[data-testid="dialog-ok"]').click();
    await expect(page.locator('[data-testid="session-tree"]')).toContainText('Billing');
  } finally { await srv.stop(); }
});

test('Esc cancels the modal', async ({ page }) => {
  const srv = await startServer();
  try {
    await newSession(srv.baseURL);
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');
    await page.locator('[data-testid="tree-add-feature"]').click();
    await expect(page.locator('[data-testid="dialog"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="dialog"]')).toHaveCount(0);
  } finally { await srv.stop(); }
});
