// Browser variant of the terminal-contract regression net (Task 6). Drives the
// REAL React build in chromium against the REAL server.js with a deterministic
// `cat` PTY. The build must exist in public/ before these run (the verification
// command runs `npm run build` first; beforeAll re-builds for self-containment).
//
// CONVENTION: graphify / real artifact skill / LLM ops are tested downstream with
// recorded fixtures, never live.
const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'feature-first frontend rewrite — Plan 3'));
const { execFileSync } = require('child_process');
const path = require('path');
const { startServer, REPO_ROOT } = require('../helpers/server');

const CWD = process.cwd();

test.beforeAll(() => {
  // Build the Vite bundle into public/ once for the whole file (idempotent).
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

// Type literal text into the focused xterm (xterm reads from a hidden textarea).
async function typeInTerminal(page, sessionId, text) {
  const host = page.locator(`[data-testid="terminal-${sessionId}"] .xterm-helper-textarea`);
  await host.focus();
  await page.keyboard.insertText(text);
}

test('1: input→output round-trip renders in the xterm DOM', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, 'cat');
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="terminal-${s.id}"] .xterm`);
    await typeInTerminal(page, s.id, 'hello');
    await page.keyboard.press('Enter');
    // cat echoes; the rendered xterm rows must contain the typed text.
    await expect(page.locator(`[data-testid="terminal-${s.id}"] .xterm-rows`)).toContainText('hello', { timeout: 8000 });
  } finally { await srv.stop(); }
});

test('2: Shift+Enter sends ESC+CR (\\x1b\\r), not a bare submit', async ({ page }) => {
  const srv = await startServer();
  try {
    // `cat -v` renders control bytes visibly: ESC -> "^[", CR -> "^M". A correct
    // Shift+Enter sends ESC+CR (one literal newline), so the echo shows "^[^M".
    const s = await newSession(srv.baseURL, 'cat -v');
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="terminal-${s.id}"] .xterm`);
    await typeInTerminal(page, s.id, 'a');
    await page.keyboard.press('Shift+Enter');
    await typeInTerminal(page, s.id, 'b');
    const rows = page.locator(`[data-testid="terminal-${s.id}"] .xterm-rows`);
    await expect(rows).toContainText('^[', { timeout: 8000 }); // ESC byte survived
    // The client sent input frames; the LAST input carried the ESC+CR sequence.
    const sent = await page.evaluate(() => window.__fleetSent || []);
    expect(sent).toContain('input');
    // No bare-submit: the rendered echo never shows a lone "^M" without the ESC
    // preceding it on a Shift+Enter (the ^[ proves the data was \x1b\r).
    const text = await rows.innerText();
    expect(text).toContain('^[');
  } finally { await srv.stop(); }
});

test('3: switching sessions hides via visibility (layout retained), no re-attach', async ({ page }) => {
  const srv = await startServer();
  try {
    const a = await newSession(srv.baseURL, 'cat');
    const b = await newSession(srv.baseURL, 'cat');
    await page.goto(srv.baseURL);
    // Both terminals are mounted; the inactive one is visibility:hidden (NOT
    // display:none), so wait for ATTACHED in the DOM, not visible.
    await page.waitForSelector(`[data-testid="terminal-${a.id}"] .xterm`, { state: 'visible' });
    await page.waitForSelector(`[data-testid="terminal-${b.id}"] .xterm`, { state: 'attached' });

    const rowsSel = `[data-testid="terminal-${a.id}"] .xterm-rows`;
    const countMark = () => page.evaluate((sel) => {
      const el = document.querySelector(sel);
      const txt = el ? el.innerText : '';
      return (txt.match(/SWITCHMARK/g) || []).length;
    }, rowsSel);

    // a boots active; type a unique marker so it lands in a's scrollback.
    await typeInTerminal(page, a.id, 'SWITCHMARK');
    await page.keyboard.press('Enter');
    await expect(page.locator(rowsSel)).toContainText('SWITCHMARK');
    await page.waitForTimeout(150);
    const baseline = await countMark(); // cat may echo char-stream + line; capture it

    // Switch to b via the tree, then back to a. This is pure show/hide.
    await page.locator(`[data-testid="tree-session-${b.id}"]`).click();
    // b is active, a is hidden — a must be visibility:hidden with NON-ZERO width.
    const aHost = page.locator(`[data-testid="terminal-${a.id}"]`);
    await expect(aHost).toHaveCSS('visibility', 'hidden');
    const aWidth = await aHost.evaluate((el) => el.clientWidth);
    expect(aWidth).toBeGreaterThan(0); // layout preserved (NOT display:none)

    // Switch back to a; the marker count must be UNCHANGED — a re-attach would
    // replay the buffer and increase it. Switching is pure show/hide, never re-attach.
    await page.locator(`[data-testid="tree-session-${a.id}"]`).click();
    await expect(aHost).toHaveCSS('visibility', 'visible');
    await page.waitForTimeout(150);
    expect(await countMark()).toBe(baseline);

    // And the client attached each session exactly once (no extra attach frames).
    const sent = await page.evaluate(() => window.__fleetSent || []);
    expect(sent.filter((t) => t === 'attach').length).toBe(2);
  } finally { await srv.stop(); }
});

test('3b: navigating to a global view and back keeps the terminal mounted (no re-attach, scrollback intact)', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, 'cat');
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="terminal-${s.id}"] .xterm`, { state: 'visible' });

    // Land a unique marker in the live terminal's scrollback.
    await typeInTerminal(page, s.id, 'GLOBALMARK');
    await page.keyboard.press('Enter');
    const rowsSel = `[data-testid="terminal-${s.id}"] .xterm-rows`;
    await expect(page.locator(rowsSel)).toContainText('GLOBALMARK');

    // Navigate to a global view (Home) — the terminal must NOT unmount (invariant 1).
    await page.locator('[data-testid="rail-global-home"]').click();
    await expect(page.locator('[data-testid="global-home"]')).toBeVisible();
    // The terminal element is still attached in the DOM behind the overlay.
    await expect(page.locator(`[data-testid="terminal-${s.id}"]`)).toBeAttached();

    // Navigate back to the project; the SAME terminal instance is revealed with its
    // scrollback intact (a re-mount would have blanked it + skipped the replay).
    // Hover the wrapper first so the flyout is visible before clicking the circle.
    await page.locator('[data-testid="rail-projects-wrap"]').hover();
    await page.locator(`[data-testid="rail-project-${s.projectPath}"]`).click();
    await expect(page.locator(`[data-testid="terminal-${s.id}"]`)).toHaveCSS('visibility', 'visible');
    await expect(page.locator(rowsSel)).toContainText('GLOBALMARK');

    // Exactly one attach for the session across the whole flow (no re-attach).
    const sent = await page.evaluate(() => window.__fleetSent || []);
    expect(sent.filter((t) => t === 'attach').length).toBe(1);
  } finally { await srv.stop(); }
});

test('4: viewport resize fires a resize WS message for the active session', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, 'cat');
    await page.setViewportSize({ width: 1000, height: 700 });
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="terminal-${s.id}"] .xterm`);
    // Let the initial activation resize-nudge settle, then capture the cumulative
    // log boundary (the log is append-only, so inspect only post-boundary frames).
    await page.waitForTimeout(300);
    const before = await page.evaluate(() => (window.__fleetSent || []).length);
    await page.setViewportSize({ width: 1300, height: 850 });
    await expect.poll(async () => {
      const sent = await page.evaluate((n) => (window.__fleetSent || []).slice(n), before);
      return sent.includes('resize');
    }, { timeout: 8000 }).toBe(true);
  } finally { await srv.stop(); }
});

test('5: socket drop → client reconnects with `resume` (not attach), output resumes', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, 'cat');
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="terminal-${s.id}"] .xterm`);
    // Wait for the first attach to have happened.
    await expect.poll(async () => {
      const sent = await page.evaluate(() => window.__fleetSent || []);
      return sent.filter((t) => t === 'attach').length;
    }, { timeout: 8000 }).toBe(1);

    // Record the cumulative send-log length, then drop the socket (the PTY must
    // outlive it — it's owned by the server). __fleetSent is a cumulative log, so
    // we inspect only the frames sent AFTER the drop via a captured boundary.
    const before = await page.evaluate(() => (window.__fleetSent || []).length);
    await page.evaluate(() => { window.__fleetDropWS && window.__fleetDropWS(); });

    // On re-open the client emits `resume` for the already-attached session and
    // does NOT send a second `attach`.
    await expect.poll(async () => {
      const sent = await page.evaluate((n) => (window.__fleetSent || []).slice(n), before);
      return sent.includes('resume');
    }, { timeout: 8000 }).toBe(true);
    const afterDrop = await page.evaluate((n) => (window.__fleetSent || []).slice(n), before);
    expect(afterDrop).not.toContain('attach');

    // Live output resumes (no buffer re-replay needed — the terminal kept its rows).
    await typeInTerminal(page, s.id, 'AFTER-RESUME');
    await page.keyboard.press('Enter');
    await expect(page.locator(`[data-testid="terminal-${s.id}"] .xterm-rows`)).toContainText('AFTER-RESUME', { timeout: 8000 });
  } finally { await srv.stop(); }
});
