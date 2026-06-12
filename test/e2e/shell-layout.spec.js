// The control-tower shell (Task 7): rail, Feature▸Session tree, command palette,
// panel tab stubs, splitter persistence, and the Disconnected/reconnect flow.
// Drives the REAL React build in chromium against the REAL server.js (cat PTYs).
//
// CONVENTION: graphify / real artifact skill / LLM ops are tested downstream with
// recorded fixtures, never live.
const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'feature-first frontend rewrite — Plan 3'));
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');

const CWD = process.cwd();
const ACCENT = 'rgb(74, 222, 128)'; // --accent / --ok = #4ade80
const TEXT_3 = 'rgb(92, 117, 103)'; // --text-3 = #5c7567

test.beforeAll(() => {
  execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' });
});

async function newSession(baseURL, cmd, extra = {}) {
  const res = await fetch(`${baseURL}/api/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: CWD, cmd, ...extra }),
  });
  expect(res.status).toBe(201);
  return res.json();
}

test('1: rail shows 5 global icons + add-project + settings; 1px borders; hover → accent', async ({ page }) => {
  const srv = await startServer();
  try {
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="rail"]');
    for (const key of ['home', 'memory', 'vault', 'ops', 'inbox']) {
      await expect(page.locator(`[data-testid="rail-global-${key}"]`)).toBeVisible();
    }
    await expect(page.locator('[data-testid="rail-add-project"]')).toBeVisible();
    await expect(page.locator('[data-testid="rail-settings"]')).toBeVisible();

    const home = page.locator('[data-testid="rail-global-home"]');
    // Mono font on nav.
    await expect(home).toHaveCSS('font-family', /JetBrains Mono|ui-monospace|monospace/);
    // 1px bordered (no filled buttons).
    await expect(home).toHaveCSS('border-top-width', '1px');
    // Hover turns the border accent.
    await page.locator('[data-testid="rail-add-project"]').hover();
    await expect(page.locator('[data-testid="rail-add-project"]')).toHaveCSS('border-top-color', ACCENT);
  } finally { await srv.stop(); }
});

test('2: tree shows Feature▸Session with an --ok dot for an active cat session', async ({ page }) => {
  const srv = await startServer();
  try {
    // Two features, a session under each (Unfiled + a named feature).
    const a = await newSession(srv.baseURL, 'cat');                       // Unfiled
    const b = await newSession(srv.baseURL, 'cat', { feature: 'Auth' });  // Auth
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');
    // Both features render in the tree.
    await expect(page.locator('[data-testid="session-tree"]')).toContainText('Unfiled');
    await expect(page.locator('[data-testid="session-tree"]')).toContainText('Auth');
    // Each session row is present.
    await expect(page.locator(`[data-testid="tree-session-${a.id}"]`)).toBeVisible();
    await expect(page.locator(`[data-testid="tree-session-${b.id}"]`)).toBeVisible();
    // The active cat session shows an --ok (green) status dot.
    const dot = page.locator(`[data-testid="session-dot-${a.id}"]`);
    await expect(dot).toHaveAttribute('data-status', 'active');
    await expect(dot).toHaveCSS('background-color', ACCENT);
  } finally { await srv.stop(); }
});

test('3: ⌘K (Meta+K) filter + Enter activates a session', async ({ page }) => {
  const srv = await startServer();
  try {
    const a = await newSession(srv.baseURL, 'cat');
    const b = await newSession(srv.baseURL, 'cat', { feature: 'Auth' });
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');
    // Rename b so the palette query is unambiguous.
    await fetch(`${srv.baseURL}/api/sessions/${b.id}/rename`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'ZebraTarget' }),
    });
    await page.waitForTimeout(150); // let the renamed broadcast land

    await page.keyboard.press('Meta+k');
    await page.waitForSelector('[data-testid="command-palette"]');
    await page.locator('[data-testid="command-palette-input"]').fill('Zebra');
    await page.keyboard.press('Enter');
    // The palette closes and b becomes the active session (tree row selected).
    await expect(page.locator('[data-testid="command-palette"]')).toHaveCount(0);
    await expect(page.locator(`[data-testid="tree-session-${b.id}"]`)).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator(`[data-testid="terminal-${b.id}"]`)).toHaveCSS('visibility', 'visible');
    void a;
  } finally { await srv.stop(); }
});

test('4: keyboard reorder of sessions persists across reload', async ({ page }) => {
  const srv = await startServer();
  try {
    const a = await newSession(srv.baseURL, 'cat'); // Unfiled · S1
    const b = await newSession(srv.baseURL, 'cat'); // Unfiled · S2
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="tree-session-${a.id}"]`);

    const order = async () => page.evaluate(() => Array.from(
      document.querySelectorAll('[data-testid^="tree-session-"]'),
    ).map((el) => el.getAttribute('data-testid')));
    const before = await order();
    expect(before).toEqual([`tree-session-${a.id}`, `tree-session-${b.id}`]);

    // Keyboard equivalent of drag: focus a, Space to grab, ArrowDown to move, Space to drop.
    const rowA = page.locator(`[data-testid="tree-session-${a.id}"]`);
    await rowA.focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Space');
    await expect.poll(order).toEqual([`tree-session-${b.id}`, `tree-session-${a.id}`]);

    // Persisted to localStorage → survives reload.
    await page.reload();
    await page.waitForSelector(`[data-testid="tree-session-${a.id}"]`);
    await expect.poll(order).toEqual([`tree-session-${b.id}`, `tree-session-${a.id}`]);
  } finally { await srv.stop(); }
});

test('5: Notes and Files tabs render their real components (not stubs)', async ({ page }) => {
  const srv = await startServer();
  try {
    await newSession(srv.baseURL, 'cat');
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="tabbed-panel"]');
    // NOTE: all six tabs now have real components — no tab should show a stub label.
    // Phase E replaced the notes + files stubs with NotesTab / FilesTab.
    await page.locator('[data-testid="tab-notes"]').click();
    await expect(page.locator('[data-testid="notes-tab"]')).toBeVisible();
    await page.locator('[data-testid="tab-files"]').click();
    await expect(page.locator('[data-testid="files-tab"]')).toBeVisible();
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

    // Drag the first splitter (the tree splitter) to widen the tree.
    const splitter = page.locator('[data-testid="splitter"]').first();
    const box = await splitter.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 90, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();

    await expect.poll(treeW).toBeGreaterThan(before + 30);
    const widened = await treeW();
    const stored = await page.evaluate(() => Number(localStorage.getItem('fleet.layout.treeW')));
    expect(stored).toBeGreaterThan(before + 30);

    await page.reload();
    await page.waitForSelector('[data-testid="session-tree"]');
    await expect.poll(treeW).toBeGreaterThan(before + 20);
    void widened;
  } finally { await srv.stop(); }
});

test('7: socket kill → Disconnected pill, then reconnect (resume) clears it', async ({ page }) => {
  const srv = await startServer();
  try {
    await newSession(srv.baseURL, 'cat');
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');
    // Live: no Disconnected overlay, pill reads "live".
    await expect.poll(async () =>
      page.locator('[data-testid="conn-pill"]').innerText(), { timeout: 8000 }).toContain('live');

    // Drop the socket; the Disconnected overlay + reconnecting pill appear.
    const before = await page.evaluate(() => (window.__fleetSent || []).length);
    await page.evaluate(() => { window.__fleetDropWS && window.__fleetDropWS(); });
    await expect(page.locator('[data-testid="disconnected"]')).toBeVisible({ timeout: 8000 });

    // Reconnect happens automatically (via resume); the overlay clears.
    await expect(page.locator('[data-testid="disconnected"]')).toHaveCount(0, { timeout: 8000 });
    const sent = await page.evaluate((n) => (window.__fleetSent || []).slice(n), before);
    expect(sent).toContain('resume');
  } finally { await srv.stop(); }
});

test('8: global views are opaque full-width; tree + panel are hidden behind', async ({ page }) => {
  const srv = await startServer();
  try {
    await fetch(`${srv.baseURL}/api/sessions`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: CWD, cmd: 'cat' }) });
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');
    await page.locator('[data-testid="rail-global-home"]').click();
    const overlay = page.locator('[data-testid="global-home"]');
    await expect(overlay).toBeVisible();
    // Opaque: solid bg-bg-0 (#0a0e0c = rgb(10, 14, 12)) covers the full main area.
    await expect(overlay).toHaveCSS('background-color', 'rgb(10, 14, 12)'); // --bg-0
    const box = await overlay.boundingBox();
    const main = await page.locator('[data-testid="main-area"]').boundingBox();
    expect(Math.round(box.width)).toBe(Math.round(main.width));
  } finally { await srv.stop(); }
});

// GUARDRAIL: the project layout must stay MOUNTED behind the overlay. If the
// executor makes it conditional ({!showGlobalView && <layout>}), switching
// through a global view unmounts <Terminals> → re-attach → double scrollback.
// Round-trip through Home and assert the terminal DOM node was never removed.
test('9: switching through a global view does NOT re-attach the terminal', async ({ page }) => {
  const srv = await startServer();
  try {
    const res = await fetch(`${srv.baseURL}/api/sessions`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: CWD, cmd: 'cat' }) });
    const s = await res.json();
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="terminal-${s.id}"]`);
    await page.waitForTimeout(200); // let the initial attach land

    // Capture the live terminal element handle BEFORE navigating.
    // IMPORTANT: use page.$() (ElementHandle), NOT page.locator() — a locator
    // re-resolves at evaluation time and would find the freshly remounted node in
    // the broken case, defeating the probe entirely.
    const handle = await page.$(`[data-testid="terminal-${s.id}"]`);
    expect(handle).not.toBeNull();

    // Defense-in-depth: also snapshot attach count before the round-trip.
    // NOTE: this count check is insufficient alone — attachedSessions is a
    // module-level singleton Set that is NEVER cleared, making attach()
    // idempotent: even after a remount the count would NOT increase. The
    // isConnected check below is the real guard.
    // window.__fleetSent is a string[] of message types (obj.type only).
    const countAttaches = () => page.evaluate(() => (window.__fleetSent || []).filter((m) => m === 'attach').length);
    const before = await countAttaches();
    expect(before).toBeGreaterThan(0); // sanity: attach happened at least once

    // Navigate away through a few global views.
    await page.locator('[data-testid="rail-global-home"]').click();
    await expect(page.locator('[data-testid="global-home"]')).toBeVisible();
    await page.locator('[data-testid="rail-global-vault"]').click();
    await page.locator('[data-testid="rail-global-home"]').click();

    // Return to the project view via the rail project circle (not tree row — it's
    // behind the opaque overlay and can't be clicked while Home is showing).
    // Hover the wrapper first so the flyout is visible before clicking the circle.
    await page.locator('[data-testid="rail-projects-wrap"]').hover();
    await page.locator(`[data-testid="rail-project-${s.projectPath}"]`).click();
    await page.waitForTimeout(200);

    // The ORIGINAL element must still be connected to the document. If the layout
    // were made conditional, React would have removed this node → isConnected false.
    // This is the real guard — see the attach-count note above.
    const stillConnected = await handle.evaluate((el) => el.isConnected);
    expect(stillConnected).toBe(true);

    // Defense-in-depth: no new attaches should have occurred during the round-trip.
    const after = await countAttaches();
    expect(after).toBe(before); // no new attach — terminal never unmounted
  } finally { await srv.stop(); }
});

test('10: Esc closes the ⋯ session menu (small-UI sweep, issue 11)', async ({ page }) => {
  const srv = await startServer();
  try {
    await newSession(srv.baseURL, 'cat');
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-menu"]');
    await page.locator('[data-testid="session-menu"]').click();
    // Menu is open.
    await expect(page.locator('[role="menu"]')).toBeVisible();
    // Esc should close it without navigating.
    await page.keyboard.press('Escape');
    await expect(page.locator('[role="menu"]')).toHaveCount(0);
  } finally { await srv.stop(); }
});
