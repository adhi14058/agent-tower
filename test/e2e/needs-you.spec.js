// P12 -- NeedsYouDrawer. Verifies that the flag rail button toggles a right
// slide-in drawer (not a full-page overlay), and that the gallery overlay stays
// mounted behind it (so terminals are never disposed).
const { test, expect } = require('@playwright/test');
const { startServer } = require('../helpers/server');
const CWD = process.cwd();

async function post(b, p, body) {
  const r = await fetch(`${b}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  return { status: r.status, json: await r.json().catch(() => null) };
}

test('needs-you: the flag rail button toggles a right drawer from any view (not a full page)', async ({ page }) => {
  const srv = await startServer();
  try {
    await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat', feature: 'Auth' });
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');

    // Navigate to gallery via the rail button (hash routing is not present in this app).
    await page.locator('[data-testid="rail-global-gallery"]').click();
    await expect(page.locator('[data-testid="global-gallery"]')).toBeVisible({ timeout: 8000 });

    // Drawer should not be present initially.
    await expect(page.getByTestId('needs-you-drawer')).toHaveCount(0);

    // Click the flag rail button -- opens the drawer.
    await page.getByTestId('rail-global-inbox').click();
    await expect(page.getByTestId('needs-you-drawer')).toBeVisible({ timeout: 5000 });

    // It is a drawer, NOT a full-page replacement: the gallery overlay is still mounted
    // behind the drawer scrim.
    await expect(page.locator('[data-testid="global-gallery"]')).toBeAttached();

    // Close via the X button.
    await page.getByTestId('needs-you-close').click();
    await expect(page.getByTestId('needs-you-drawer')).toHaveCount(0);
  } finally { await srv.stop(); }
});
