// The control-tower shell (feature-first): rail (feature avatars + global views),
// the project-grouped Session tree, ⌘K, the Artifacts·Notes·Memory panel, splitter
// persistence, the Disconnected/reconnect flow, and the no-dispose-under-overlay
// invariant. Drives the REAL React build in chromium against the REAL server.js (cat).
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');

const CWD = process.cwd();
const ACCENT = 'rgb(98, 168, 234)'; // --accent = #62a8ea (Slate)
const OK = 'rgb(108, 193, 143)';    // --ok = #6cc18f
const BG0 = 'rgb(27, 32, 39)';      // --bg-0 = #1b2027

test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

async function newSession(baseURL, cmd, extra = {}) {
  const res = await fetch(`${baseURL}/api/sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: CWD, cmd, ...extra }),
  });
  expect(res.status).toBe(201);
  return res.json();
}

test('1: top bar shows the 6 view-pills + search + Inbox + settings; rail = feature avatars + add', async ({ page }) => {
  const srv = await startServer();
  try {
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="top-bar"]');
    // v6 §5a: the 6 global views are labeled pills in the TOP BAR (testids preserved).
    for (const key of ['home', 'projects', 'gallery', 'memory', 'vault', 'ops']) {
      await expect(page.locator(`[data-testid="rail-global-${key}"]`)).toBeVisible();
    }
    // Utilities cluster (right): search → Inbox → settings.
    await expect(page.locator('[data-testid="topbar-search"]')).toBeVisible();
    await expect(page.locator('[data-testid="rail-global-inbox"]')).toBeVisible();
    await expect(page.locator('[data-testid="rail-settings"]')).toBeVisible();
    // The rail keeps only the feature spine: + (new feature) at the bottom.
    await expect(page.locator('[data-testid="rail"]')).toBeVisible();
    await expect(page.locator('[data-testid="rail-add-feature"]')).toBeVisible();

    const home = page.locator('[data-testid="rail-global-home"]');
    await expect(home).toHaveCSS('font-family', /JetBrains Mono|ui-monospace|monospace/);
    // Active pill (Home is the boot default) is the filled-accent state.
    await expect(home).toHaveAttribute('aria-current', 'page');
    // Hovering the add-feature rail button brings up the accent border.
    await page.locator('[data-testid="rail-add-feature"]').hover();
    await expect(page.locator('[data-testid="rail-add-feature"]')).toHaveCSS('border-top-color', ACCENT);
  } finally { await srv.stop(); }
});

test('2: rail shows a feature avatar per feature; the active cat session has an --ok dot', async ({ page }) => {
  const srv = await startServer();
  try {
    const a = await newSession(srv.baseURL, 'cat');                       // Unfiled (fid 'unfiled')
    await newSession(srv.baseURL, 'cat', { feature: 'Auth' });            // Auth (fid 'auth')
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');
    // Both features have a rail avatar.
    await expect(page.locator('[data-testid="rail-feature-unfiled"]')).toBeVisible();
    await expect(page.locator('[data-testid="rail-feature-auth"]')).toBeVisible();
    // Boot selected the first running session's feature (Unfiled). A freshly-spawned
    // session is `new` (§2a); its dot falls back to the --ok token (STATUS_VAR new→--ok).
    await expect(page.locator(`[data-testid="tree-session-${a.id}"]`)).toBeVisible();
    const dot = page.locator(`[data-testid="session-dot-${a.id}"]`);
    await expect(dot).toHaveAttribute('data-status', 'new');
    await expect(dot).toHaveCSS('background-color', OK);
  } finally { await srv.stop(); }
});

test('3: ⌘K (Meta+K) filter + Enter activates a session (in another feature)', async ({ page }) => {
  const srv = await startServer();
  try {
    await newSession(srv.baseURL, 'cat');
    const b = await newSession(srv.baseURL, 'cat', { feature: 'Auth' });
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');
    await fetch(`${srv.baseURL}/api/sessions/${b.id}/rename`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'ZebraTarget' }),
    });
    await page.waitForTimeout(150);

    await page.keyboard.press('Meta+k');
    await page.waitForSelector('[data-testid="command-palette"]');
    await page.locator('[data-testid="command-palette-input"]').fill('Zebra');
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-testid="command-palette"]')).toHaveCount(0);
    await expect(page.locator(`[data-testid="tree-session-${b.id}"]`)).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator(`[data-testid="terminal-${b.id}"]`)).toHaveCSS('visibility', 'visible');
  } finally { await srv.stop(); }
});

test('4: keyboard reorder of sessions persists across reload', async ({ page }) => {
  const srv = await startServer();
  try {
    const a = await newSession(srv.baseURL, 'cat'); // Unfiled
    const b = await newSession(srv.baseURL, 'cat'); // Unfiled
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="tree-session-${a.id}"]`);

    const order = async () => page.evaluate(() => Array.from(
      document.querySelectorAll('[data-testid^="tree-session-"]'),
    ).map((el) => el.getAttribute('data-testid')));
    expect(await order()).toEqual([`tree-session-${a.id}`, `tree-session-${b.id}`]);

    const rowA = page.locator(`[data-testid="tree-session-${a.id}"]`);
    await rowA.focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Space');
    await expect.poll(order).toEqual([`tree-session-${b.id}`, `tree-session-${a.id}`]);

    await page.reload();
    await page.waitForSelector(`[data-testid="tree-session-${a.id}"]`);
    await expect.poll(order).toEqual([`tree-session-${b.id}`, `tree-session-${a.id}`]);
  } finally { await srv.stop(); }
});

// Regression: reordering WHILE A FILTER is active must not drop the filtered-out sessions
// from the persisted order (the saved order is merged, not overwritten with the visible ids).
test('4b: reordering while filtered preserves filtered-out sessions in saved order', async ({ page }) => {
  const srv = await startServer();
  try {
    const a = await newSession(srv.baseURL, 'cat');
    const b = await newSession(srv.baseURL, 'cat');
    const c = await newSession(srv.baseURL, 'cat');
    // Distinct names so the filter targets exactly a/c and excludes b.
    for (const [s, name] of [[a, 'keep-one'], [b, 'other-two'], [c, 'keep-three']]) {
      await fetch(`${srv.baseURL}/api/sessions/${s.id}/rename`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }),
      });
    }
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="tree-session-${a.id}"]`);
    await page.waitForTimeout(200);

    // Filter to the two that contain "keep" (a, c) — b ("other-two") is filtered OUT.
    await page.getByTestId('tree-filter').fill('keep');
    await expect(page.getByTestId(`tree-session-${b.id}`)).toHaveCount(0);
    await expect(page.getByTestId(`tree-session-${a.id}`)).toBeVisible();

    // Reorder the visible pair (move alpha down past gamma).
    const rowA = page.getByTestId(`tree-session-${a.id}`);
    await rowA.focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Space');

    // Clear the filter — beta must still be present (NOT dropped from the order / list).
    await page.getByTestId('tree-filter').fill('');
    await expect(page.getByTestId(`tree-session-${b.id}`)).toBeVisible();
    const allThree = await page.evaluate(() => Array.from(
      document.querySelectorAll('[data-testid^="tree-session-"]'),
    ).map((el) => el.getAttribute('data-testid')));
    expect(allThree).toContain(`tree-session-${a.id}`);
    expect(allThree).toContain(`tree-session-${b.id}`);
    expect(allThree).toContain(`tree-session-${c.id}`);
  } finally { await srv.stop(); }
});

test('5: right panel tab set is Artifacts·Notes·Memory (Diff/Cost/Files absent); Notes renders', async ({ page }) => {
  const srv = await startServer();
  try {
    await newSession(srv.baseURL, 'cat');
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="tabbed-panel"]');
    for (const k of ['artifacts', 'notes', 'memory']) {
      await expect(page.locator(`[data-testid="tab-${k}"]`)).toBeVisible();
    }
    for (const k of ['diff', 'cost', 'files']) {
      await expect(page.locator(`[data-testid="tab-${k}"]`)).toHaveCount(0);
    }
    await page.locator('[data-testid="tab-notes"]').click();
    await expect(page.locator('[data-testid="notes-tab"]')).toBeVisible();
  } finally { await srv.stop(); }
});

test('6: dragging a splitter persists the size across reload', async ({ page }) => {
  const srv = await startServer();
  try {
    await newSession(srv.baseURL, 'cat');
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');

    const treeW = async () => page.evaluate(() =>
      document.querySelector('[data-testid="session-tree"]').parentElement.getBoundingClientRect().width);
    const before = await treeW();

    const splitter = page.locator('[data-testid="splitter"]').first();
    const box = await splitter.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 90, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();

    await expect.poll(treeW).toBeGreaterThan(before + 30);
    const stored = await page.evaluate(() => Number(localStorage.getItem('tower.layout.treeW')));
    expect(stored).toBeGreaterThan(before + 30);

    await page.reload();
    await page.waitForSelector('[data-testid="session-tree"]');
    await expect.poll(treeW).toBeGreaterThan(before + 20);
  } finally { await srv.stop(); }
});

test('7: socket kill → Disconnected pill, then reconnect (resume) clears it', async ({ page }) => {
  const srv = await startServer();
  try {
    await newSession(srv.baseURL, 'cat');
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');
    await expect.poll(async () => page.locator('[data-testid="conn-pill"]').innerText(), { timeout: 8000 }).toContain('live');

    const before = await page.evaluate(() => (window.__towerSent || []).length);
    await page.evaluate(() => { window.__towerDropWS && window.__towerDropWS(); });
    await expect(page.locator('[data-testid="disconnected"]')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('[data-testid="disconnected"]')).toHaveCount(0, { timeout: 8000 });
    const sent = await page.evaluate((n) => (window.__towerSent || []).slice(n), before);
    expect(sent).toContain('resume');
  } finally { await srv.stop(); }
});

test('8: global views are opaque full-width; the feature shell is hidden behind', async ({ page }) => {
  const srv = await startServer();
  try {
    await newSession(srv.baseURL, 'cat');
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');
    await page.locator('[data-testid="rail-global-home"]').click();
    const overlay = page.locator('[data-testid="global-home"]');
    await expect(overlay).toBeVisible();
    await expect(overlay).toHaveCSS('background-color', BG0); // --bg-0 (Slate)
    const box = await overlay.boundingBox();
    const main = await page.locator('[data-testid="main-area"]').boundingBox();
    expect(Math.round(box.width)).toBe(Math.round(main.width));
  } finally { await srv.stop(); }
});

// GUARDRAIL: the feature shell must stay MOUNTED behind the overlay (no dispose →
// no re-attach → no double scrollback). Round-trip through Home and assert the
// terminal DOM node was never removed.
test('9: switching through a global view does NOT re-attach the terminal', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, 'cat');
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="terminal-${s.id}"]`);
    await page.waitForTimeout(200);

    const handle = await page.$(`[data-testid="terminal-${s.id}"]`);
    expect(handle).not.toBeNull();
    const countAttaches = () => page.evaluate(() => (window.__towerSent || []).filter((m) => m === 'attach').length);
    const before = await countAttaches();
    expect(before).toBeGreaterThan(0);

    await page.locator('[data-testid="rail-global-home"]').click();
    await expect(page.locator('[data-testid="global-home"]')).toBeVisible();
    await page.locator('[data-testid="rail-global-vault"]').click();
    await page.locator('[data-testid="rail-global-home"]').click();

    // Return to the feature shell via the feature rail avatar (the tree row is behind
    // the opaque overlay).
    await page.locator(`[data-testid="rail-feature-${s.feature}"]`).click();
    await page.waitForTimeout(200);

    const stillConnected = await handle.evaluate((el) => el.isConnected);
    expect(stillConnected).toBe(true);
    const after = await countAttaches();
    expect(after).toBe(before);
  } finally { await srv.stop(); }
});

test('10: Esc closes the ⋯ session menu', async ({ page }) => {
  const srv = await startServer();
  try {
    await newSession(srv.baseURL, 'cat');
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-menu"]');
    await page.locator('[data-testid="session-menu"]').click();
    await expect(page.locator('[role="menu"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[role="menu"]')).toHaveCount(0);
  } finally { await srv.stop(); }
});
