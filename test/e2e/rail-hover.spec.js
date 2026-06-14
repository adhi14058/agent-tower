const { test, expect } = require('@playwright/test');
const { startServer } = require('../helpers/server');
const CWD = process.cwd();

test('rail: hovering expands an overlay with labels; pin keeps it open; content does not shift', async ({ page }) => {
  const srv = await startServer();
  try {
    await fetch(`${srv.baseURL}/api/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: CWD, cmd: 'cat', feature: 'Auth' }) });
    await page.goto(`${srv.baseURL}/`);
    // Get the main-area bounding box before any hover (baseline for shift check).
    const mainBefore = await page.getByTestId('main-area').boundingBox();
    // Overlay must not exist before hovering the rail.
    await expect(page.getByTestId('rail-expanded')).toHaveCount(0);
    // Hover the rail — expanded overlay should appear.
    await page.getByTestId('rail').hover();
    await expect(page.getByTestId('rail-expanded')).toBeVisible();
    // The overlay must contain a label from the global views (Gallery is a reliable one).
    await expect(page.getByTestId('rail-expanded')).toContainText('Gallery');
    // Content did not shift (overlay is absolute, not in flow).
    const mainAfter = await page.getByTestId('main-area').boundingBox();
    expect(Math.abs(mainAfter.x - mainBefore.x)).toBeLessThan(2);
    // Pin keeps the overlay open after the mouse leaves the rail.
    await page.getByTestId('rail-pin').click();
    await page.getByTestId('main-area').hover();
    await expect(page.getByTestId('rail-expanded')).toBeVisible();
  } finally { await srv.stop(); }
});
