// v6 §5b — the rail hover-expand ANIMATES ITS OWN WIDTH open (no second overlay strip):
// on hover-intent (a configurable dwell), the rail widens so each avatar's label slides
// in beside the icon; leaving collapses it; pin keeps it open. The main-area to its right
// is pushed (the rail is a flex sibling, not absolute) — that's expected for a width-open.
const { test, expect } = require('@playwright/test');
const { startServer } = require('../helpers/server');
const CWD = process.cwd();

test('rail: hovering animates the width open (labels appear); pin keeps it open', async ({ page }) => {
  const srv = await startServer();
  try {
    await fetch(`${srv.baseURL}/api/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: CWD, cmd: 'cat', feature: 'Auth' }) });
    await page.goto(`${srv.baseURL}/`);
    const rail = page.getByTestId('rail');
    await expect(rail).toBeVisible();

    // Collapsed by default (data-expanded="false"); the feature label is not yet visible.
    await expect(rail).toHaveAttribute('data-expanded', 'false');
    const collapsedW = (await rail.boundingBox()).width;

    // Hover the rail → after the hover-intent dwell, it expands (wider) and labels slide in.
    await rail.hover();
    await expect(rail).toHaveAttribute('data-expanded', 'true', { timeout: 5000 });
    await expect.poll(async () => (await rail.boundingBox()).width).toBeGreaterThan(collapsedW + 40);
    // The feature label is now visible inside the rail (one row: avatar + name).
    await expect(rail).toContainText('Auth');

    // Pin keeps it open after the mouse leaves the rail.
    await page.getByTestId('rail-pin').click();
    await page.getByTestId('main-area').hover();
    await expect(rail).toHaveAttribute('data-expanded', 'true');
  } finally { await srv.stop(); }
});
