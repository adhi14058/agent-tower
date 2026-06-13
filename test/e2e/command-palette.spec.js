// ⌘K command palette (feature-first, plan §9.2 / §12.11). The palette searches
// FEATURES + PROJECTS + SESSIONS; selecting a feature shows it, a project opens the
// Projects detail, a session activates it. Drives the REAL React build against the
// real server.js (cat PTY).
const { test, expect } = require('@playwright/test');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');

const CWD = process.cwd();
const PROJ_NAME = path.basename(CWD);
test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

test('⌘K matches a feature, a project, and a session and navigates to each', async ({ page }) => {
  const srv = await startServer();
  try {
    // A session in feature "Work" (renamed for an unambiguous query) + an empty feature "Zeta".
    const s = await (await fetch(`${srv.baseURL}/api/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: CWD, cmd: 'cat', feature: 'Work' }) })).json();
    await fetch(`${srv.baseURL}/api/sessions/${s.id}/rename`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'ZebraSession' }) });
    await fetch(`${srv.baseURL}/api/features`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Zeta' }) });

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');

    // (1) FEATURE: select "Zeta" → the tree shows it.
    await page.keyboard.press('Meta+k');
    await page.waitForSelector('[data-testid="command-palette"]');
    await page.locator('[data-testid="command-palette-input"]').fill('Zeta');
    await page.locator('[data-testid="cmdk-item"][data-kind="feature"]').first().click();
    await expect(page.locator('[data-testid="command-palette"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="tree-feature-name"]')).toContainText('Zeta');

    // (2) PROJECT: open the Projects master-detail.
    await page.keyboard.press('Meta+k');
    await page.waitForSelector('[data-testid="command-palette"]');
    await page.locator('[data-testid="command-palette-input"]').fill(PROJ_NAME);
    await page.locator('[data-testid="cmdk-item"][data-kind="project"]').first().click();
    await expect(page.locator('[data-testid="global-projects"]')).toBeVisible();
    await expect(page.locator('[data-testid="projects-page"]')).toBeVisible();

    // (3) SESSION: activate it (switches to its feature, terminal visible).
    await page.keyboard.press('Meta+k');
    await page.waitForSelector('[data-testid="command-palette"]');
    await page.locator('[data-testid="command-palette-input"]').fill('ZebraSession');
    await page.locator('[data-testid="cmdk-item"][data-kind="session"]').first().click();
    await expect(page.locator(`[data-testid="terminal-${s.id}"]`)).toHaveCSS('visibility', 'visible');
    await expect(page.locator(`[data-testid="tree-session-${s.id}"]`)).toHaveAttribute('aria-selected', 'true');
  } finally { await srv.stop(); }
});
