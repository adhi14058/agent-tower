// Feature board (plan §7 / §12.9): project swimlanes × status columns. A needs-you
// session card sits in the needs-you column of its repo row; clicking a card jumps to
// the session; the page tabs (Board · Memory · Artifacts) switch and a fixture
// artifact renders in the Artifacts tab via the shared viewer. REAL build + server.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');
const { connect } = require('../helpers/ws');

const CWD = process.cwd();
test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

async function post(baseURL, p, body) {
  const res = await fetch(`${baseURL}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function newSession(baseURL, extra = {}) {
  const r = await post(baseURL, '/api/sessions', { path: CWD, cmd: 'cat', ...extra });
  expect(r.status).toBe(201);
  return r.json;
}

test('board: swimlanes × status; a needs-you card sits in its column; card click jumps', async ({ page }) => {
  const srv = await startServer();
  try {
    const a = await newSession(srv.baseURL, { feature: 'Auth' });
    await newSession(srv.baseURL, { feature: 'Auth' });
    await post(srv.baseURL, `/api/sessions/${a.id}/status`, { status: 'needs-you' });

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');
    await page.locator('[data-testid="tree-open-board"]').click();
    await expect(page.locator('[data-testid="feature-board"]')).toBeVisible();

    // The repo swimlane + the needs-you column hold session a's card.
    const pseg = a.project;
    await expect(page.locator(`[data-testid="board-row-${pseg}"]`)).toBeVisible();
    await expect(page.locator(`[data-testid="board-cell-${pseg}-needs-you"] [data-testid="board-card-${a.id}"]`)).toHaveCount(1);

    // Clicking the card jumps to the session (board closes, its terminal shows).
    await page.locator(`[data-testid="board-card-${a.id}"]`).click();
    await expect(page.locator('[data-testid="feature-board"]')).toHaveCount(0);
    await expect(page.locator(`[data-testid="terminal-${a.id}"]`)).toHaveCSS('visibility', 'visible');
  } finally { await srv.stop(); }
});

test('board: page tabs switch; a fixture artifact renders in the Artifacts tab', async ({ page }) => {
  const srv = await startServer();
  try {
    const a = await newSession(srv.baseURL, { feature: 'Auth' });
    const dir = path.join(srv.vaultDir, 'sessions', a.id, 'artifacts', 'demo');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<h1>fixture-board</h1>');
    await post(srv.baseURL, '/api/artifacts', { project: a.project, feature: a.feature, session: a.id, slug: 'demo', title: 'Demo One' });

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');
    await page.locator('[data-testid="tree-open-board"]').click();
    await expect(page.locator('[data-testid="feature-board"]')).toBeVisible();

    // Board is the default tab; switch to Memory then Artifacts.
    await page.locator('[data-testid="board-tab-memory"]').click();
    await expect(page.locator('[data-testid="board-memory"]')).toBeVisible();

    await page.locator('[data-testid="board-tab-artifacts"]').click();
    await page.locator('[data-testid="board-artifact-pill-demo"]').click();
    // Plan 4: the pill opens the shared overlay drawer (one <ArtifactViewer> reused
    // everywhere) rather than rendering inline. Scope to the drawer panel — the always-
    // mounted per-session panel also renders an artifact-iframe.
    await expect(page.locator('[data-testid="artifact-drawer"]')).toHaveCount(1);
    const frame = page.locator('[data-testid="artifact-drawer-panel"]').frameLocator('[data-testid="artifact-iframe"]');
    await expect(frame.locator('h1')).toContainText('fixture-board', { timeout: 8000 });
  } finally { await srv.stop(); }
});

test('board card: shows a last-message snippet + a last-active stamp (spec §7.1)', async ({ page }) => {
  const srv = await startServer();
  try {
    const a = await newSession(srv.baseURL, { feature: 'Auth' });

    // Pre-seed the session's server-owned ring buffer with a known line via the ws
    // (cat echoes it). The first /api/sessions fetch then carries the snippet — no
    // reload race, since summarize() reads the live buffer.
    const c = connect(srv.wsURL);
    await c.open();
    c.send({ type: 'attach', sessionId: a.id });
    c.send({ type: 'input', sessionId: a.id, data: 'BOARDSNIP-77\n' });
    await c.waitForOutput(a.id, 'BOARDSNIP-77');
    await c.close();

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');
    await page.locator('[data-testid="tree-open-board"]').click();
    await expect(page.locator('[data-testid="feature-board"]')).toBeVisible();

    await expect(page.locator(`[data-testid="board-card-${a.id}"]`)).toBeVisible();
    // The card surfaces the last buffer line (control-stripped) …
    await expect(page.locator(`[data-testid="board-card-snippet-${a.id}"]`)).toContainText('BOARDSNIP-77');
    // … and a relative "last active" stamp (text varies — assert presence by testid).
    await expect(page.locator(`[data-testid="board-card-lastactive-${a.id}"]`)).toBeVisible();
  } finally { await srv.stop(); }
});
