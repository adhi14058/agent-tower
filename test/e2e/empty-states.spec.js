// Empty-state UX (feature-first). When the SELECTED FEATURE has no sessions, the
// center shows the App empty state with "+ new session" (which prompts for a repo,
// since a feature can span repos) and a "▦ board" secondary. The tree shows an inline
// "+ session" affordance. (Feature creation moved to the rail — see dialogs.spec.)
const { test, expect } = require('@playwright/test');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');

const CWD = process.cwd();
const PROJ_NAME = path.basename(CWD);
test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

test('empty feature: center shows "+ new session"; clicking it picks a repo and spawns', async ({ page }) => {
  const srv = await startServer();
  try {
    // Register the CWD project (a session in the default feature) + create an EMPTY feature.
    await fetch(`${srv.baseURL}/api/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: CWD, cmd: 'cat' }) });
    const tf = await (await fetch(`${srv.baseURL}/api/features`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Empty' }) })).json();

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="rail"]');

    // Select the empty feature from the rail → the center empty state appears.
    await page.locator(`[data-testid="rail-feature-${tf.fid}"]`).click();
    const empty = page.locator('[data-testid="empty-state"]');
    await expect(empty).toBeVisible({ timeout: 5000 });
    const emptySession = empty.locator('button', { hasText: '+ new session' });
    await expect(emptySession).toBeVisible();
    await expect(empty.locator('button', { hasText: '▦ board' })).toBeVisible();

    // Click "+ new session" → repo picker → choose the registered repo → a terminal spawns.
    await emptySession.click();
    await expect(page.locator('[data-testid="dialog-options"]')).toBeVisible({ timeout: 5000 });
    await page.locator('[data-testid="dialog-options"] button', { hasText: PROJ_NAME }).first().click();

    // The spawn lands in this feature → the empty state clears and a live terminal shows.
    await expect(page.locator('[data-testid="empty-state"]')).toHaveCount(0, { timeout: 10000 });
    await expect(page.locator('[data-testid^="terminal-"]:not(.term-hidden)').first()).toBeVisible();
  } finally { await srv.stop(); }
});

test('empty feature tree shows an inline "+ session" button', async ({ page }) => {
  const srv = await startServer();
  try {
    const tf = await (await fetch(`${srv.baseURL}/api/features`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Empty' }) })).json();

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="rail"]');
    await page.locator(`[data-testid="rail-feature-${tf.fid}"]`).click();
    await page.waitForSelector('[data-testid="session-tree"]');

    const addBtn = page.locator('[data-testid="tree-empty-add"]');
    await expect(addBtn).toBeVisible({ timeout: 5000 });
    await expect(addBtn).toContainText('+ session');
  } finally { await srv.stop(); }
});
