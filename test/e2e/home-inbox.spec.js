// Plan 5 Home dashboard + Needs-you inbox UI. Drives the REAL React build in
// chromium against the real server.js. Seeds session/op/conflict/preference state,
// then asserts: Home counters reflect it; the conflicts "resolve →" NAVIGATES to
// the graph Conflicts section and fires NO resolve/op POST (human-gated, invariant
// 9); the ⚑ Inbox lists the seeded items and the rail shows the count badge.
const { test, expect } = require('@playwright/test');
const path = require('path');
const { startServer, REPO_ROOT } = require('../helpers/server');
const { execFileSync } = require('child_process');

const CWD = process.cwd();

test.beforeAll(() => {
  execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' });
});

async function post(baseURL, p, body) {
  const res = await fetch(`${baseURL}${p}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function get(baseURL, p) {
  const res = await fetch(`${baseURL}${p}`);
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function waitOp(baseURL, id, pred, timeout = 14000) {
  const start = Date.now();
  for (;;) {
    const { json } = await get(baseURL, '/api/ops');
    const all = [...(json.running || []), ...(json.queue || []), ...(json.recent || [])];
    const op = all.find((o) => o.id === id);
    if (op && pred(op)) return op;
    if (Date.now() - start > timeout) throw new Error(`waitOp timeout for ${id}`);
    await new Promise((r) => setTimeout(r, 80));
  }
}

// Seed a session-scope conflict via the real memory bus.
async function seedConflict(baseURL, sid) {
  const r1 = await post(baseURL, '/api/memory', { sessionId: sid, scope: 'feature', text: 'Tokens expire after 30 minutes.' });
  const loserBase = path.basename(r1.json.notePath);
  await post(baseURL, '/api/memory', {
    sessionId: sid, scope: 'feature', text: 'Correction: tokens expire after 15 minutes.', supersedes: loserBase,
  });
}

test('Home: counters reflect seeded state; conflicts "resolve →" navigates to the graph WITHOUT auto-firing', async ({ page }) => {
  const srv = await startServer();
  try {
    // A needs-you session.
    const sess = await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat' });
    const sid = sess.json.id;
    await post(srv.baseURL, `/api/sessions/${sid}/status`, { status: 'needs-you' });
    // A conflict in that session.
    await seedConflict(srv.baseURL, sid);

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');
    await page.locator('[data-testid="rail-global-home"]').click();
    await expect(page.locator('[data-testid="home-page"]')).toBeVisible({ timeout: 8000 });

    // Landing on Home with items waiting auto-peeks the needs-you drawer (spec §4.2).
    // Dismiss it so its scrim stops intercepting clicks on the Home content below.
    await expect(page.locator('[data-testid="needs-you-drawer"]')).toBeVisible({ timeout: 8000 });
    await page.locator('[data-testid="needs-you-close"]').click();
    await expect(page.locator('[data-testid="needs-you-drawer"]')).toHaveCount(0);

    // Counters reflect the seeded state (needs-you sessions-only; conflicts in its tile).
    await expect(page.locator('[data-testid="home-count-needs-you"]')).toHaveText('1');
    await expect(page.locator('[data-testid="home-count-conflicts"]')).toHaveText('1');

    // The §9.1 equal-tile grid is present (needs-you · working · idle · today · conflicts)…
    // (the cost / project tile was removed in §3d — cost UI is stripped, backend left dormant).
    await expect(page.locator('[data-testid="home-grid"]')).toBeVisible();
    for (const t of ['needs-you', 'working', 'idle', 'today', 'conflicts']) {
      await expect(page.locator(`[data-testid="home-tile-${t}"]`)).toBeVisible();
    }
    // …and the needs-you session row is in the needs-you tile (a session jump).
    await expect(page.locator(`[data-testid="home-tile-needs-you"] [data-testid="home-jump-session-${sid}"]`)).toBeVisible();

    // The conflicts callout is present; clicking "resolve →" must NAVIGATE only.
    const callout = page.locator('[data-testid="home-conflicts-callout"]');
    await expect(callout).toBeVisible();

    // Track that NO resolve POST and NO ops POST fire as a result of the click.
    let autoFired = false;
    page.on('request', (req) => {
      const m = req.method();
      const u = req.url();
      if (m === 'POST' && (u.includes('/resolve') || u.endsWith('/api/ops'))) autoFired = true;
    });

    await page.locator('[data-testid="home-resolve-conflicts"]').click();

    // It navigated to the ◔ Memory graph page, scrolled to the # conflicts section.
    await expect(page.locator('[data-testid="graph-page"]')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('[data-testid="conflicts-section"]')).toBeVisible();
    // Give any (erroneous) auto-fire a beat to appear, then assert it didn't.
    await page.waitForTimeout(300);
    expect(autoFired).toBe(false);
  } finally {
    await srv.stop();
  }
});

test('Home: a session-row feature chip jumps to the feature (spec §9.1 "every row jumps")', async ({ page }) => {
  const srv = await startServer();
  try {
    const sess = await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat', feature: 'Auth' });
    const sid = sess.json.id;
    // Drive the session into `working` (first UserPromptSubmit) so it lands in the working
    // tile (a fresh session is `new` under §2a, which buckets with idle).
    await post(srv.baseURL, `/api/sessions/${sid}/prompt`, {});

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');
    await page.locator('[data-testid="rail-global-home"]').click();
    await expect(page.locator('[data-testid="home-page"]')).toBeVisible({ timeout: 8000 });

    // The working session sits in the working tile, with a session jump + a feature chip.
    await expect(page.locator(`[data-testid="home-tile-working"] [data-testid="home-jump-session-${sid}"]`)).toBeVisible();
    const chip = page.locator(`[data-testid="home-jump-feature-${sid}"]`);
    await expect(chip).toBeVisible();

    // Clicking the feature chip jumps to the feature: the Home overlay unmounts and the
    // feature's first running session becomes the visible terminal.
    await chip.click();
    await expect(page.locator('[data-testid="home-page"]')).toHaveCount(0);
    await expect(page.locator(`[data-testid="terminal-${sid}"]`)).toHaveCSS('visibility', 'visible');
  } finally {
    await srv.stop();
  }
});

// §5e Home session-card context menu: right-click a Home session card → open · star · close.
test('Home: right-click a session card opens the standardized menu (open · star · close)', async ({ page }) => {
  const srv = await startServer();
  try {
    const sess = await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat' });
    const sid = sess.json.id;
    await post(srv.baseURL, `/api/sessions/${sid}/status`, { status: 'needs-you' });

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');
    await page.locator('[data-testid="rail-global-home"]').click();
    await expect(page.locator('[data-testid="home-page"]')).toBeVisible({ timeout: 8000 });
    // Dismiss the auto-peek drawer so it doesn't intercept the right-click.
    await expect(page.locator('[data-testid="needs-you-drawer"]')).toBeVisible({ timeout: 8000 });
    await page.locator('[data-testid="needs-you-close"]').click();
    await expect(page.locator('[data-testid="needs-you-drawer"]')).toHaveCount(0);

    const card = page.locator(`[data-testid="home-card-${sid}"]`).first();
    await expect(card).toBeVisible();
    await card.click({ button: 'right' });
    await expect(page.locator('[data-testid="context-menu"]')).toBeVisible();
    await expect(page.locator('[data-testid="ctx-item-Open"]')).toBeVisible();
    await expect(page.locator('[data-testid="ctx-item-Star"]')).toBeVisible();
    await expect(page.locator('[data-testid="ctx-item-Close"]')).toBeVisible();
    await page.keyboard.press('Escape');
  } finally { await srv.stop(); }
});

test('Inbox: lists seeded needs-you items with the rail count badge', async ({ page }) => {
  const srv = await startServer();
  try {
    // (1) a needs-you session.
    const sess = await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat' });
    const sid = sess.json.id;
    await post(srv.baseURL, `/api/sessions/${sid}/status`, { status: 'needs-you' });
    // (2) a proposed preference.
    await post(srv.baseURL, '/api/preferences/proposed', { sessionId: sid, text: 'Prefer tabs over spaces' });
    // (3) a failed/needs-you op (archive with bad args exhausts retries → needs-you).
    const op = await post(srv.baseURL, '/api/ops', { name: 'archive', scope: 'x', args: {} });
    await waitOp(srv.baseURL, op.json.id, (o) => o.state === 'needs-you' || o.state === 'failed');

    // The full inbox count from the API (sessions + op + preference + conflict).
    const inbox = await get(srv.baseURL, '/api/inbox');
    const count = inbox.json.count;
    expect(count).toBeGreaterThanOrEqual(3);

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');

    // The ⚑ rail badge shows the inbox count.
    const badge = page.locator('[data-testid="needs-you-badge"]');
    await expect(badge).toBeVisible({ timeout: 8000 });
    await expect(badge).toHaveText(count > 9 ? '9+' : String(count));

    // Open the inbox; the seeded items render, grouped by kind.
    await page.locator('[data-testid="rail-global-inbox"]').click();
    await expect(page.locator('[data-testid="inbox-page"]')).toBeVisible({ timeout: 8000 });

    await expect(page.locator(`[data-testid="inbox-item-${sid}"]`)).toBeVisible();
    await expect(page.locator(`[data-testid="inbox-item-${op.json.id}"]`)).toBeVisible();
    // The session group + ops group are present.
    await expect(page.locator('[data-testid="inbox-group-session"]')).toBeVisible();
    await expect(page.locator('[data-testid="inbox-group-op"]')).toBeVisible();

    // The failed op row is retryable → a retry action that POSTs /retry.
    const retry = page.locator(`[data-testid="inbox-retry-${op.json.id}"]`);
    await expect(retry).toBeVisible();
    const reqP = page.waitForRequest((req) =>
      req.url().includes(`/api/ops/${op.json.id}/retry`) && req.method() === 'POST', { timeout: 8000 });
    await retry.click();
    await reqP;

    // Clicking a session row navigates to that session (the terminal layer reveals).
    await page.locator(`[data-testid="inbox-jump-${sid}"]`).click();
    await expect(page.locator(`[data-testid="terminal-${sid}"]`)).toBeAttached({ timeout: 8000 });
  } finally {
    await srv.stop();
  }
});
