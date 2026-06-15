const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');
const CWD = process.cwd();

test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

async function post(b, p, body) { const r = await fetch(`${b}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, json: await r.json().catch(() => null) }; }
async function newSession(b, extra) { const r = await post(b, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) }); expect(r.status).toBe(201); return r.json; }

test('context menu: right-click a session row opens a menu; Escape dismisses it', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');
    // Wait for the session's tree row — the app auto-selects the feature on boot.
    await page.waitForSelector(`[data-testid="tree-session-${s.id}"]`, { timeout: 8000 });
    const row = page.getByTestId(`tree-session-${s.id}`);
    await row.click({ button: 'right' });
    await expect(page.getByTestId('context-menu')).toBeVisible();
    await expect(page.getByTestId('ctx-item-Rename')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('context-menu')).toHaveCount(0);
  } finally { await srv.stop(); }
});

test('context menu: Rename a session via right-click updates the tree row', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');
    await page.waitForSelector(`[data-testid="tree-session-${s.id}"]`, { timeout: 8000 });
    await page.getByTestId(`tree-session-${s.id}`).click({ button: 'right' });
    await page.getByTestId('ctx-item-Rename').click();
    await page.getByTestId('dialog-prompt-input').fill('renamed-flow');
    await page.getByTestId('dialog-ok').click();
    await expect(page.getByTestId(`tree-session-${s.id}`)).toContainText('renamed-flow');
  } finally { await srv.stop(); }
});

// §2e state-gated status menu: a `new` session offers "Mark seen → idle" + "Flag for me →
// needs-you"; choosing the flag POSTs the override and the row dot flips. A `working`
// session offers NO status options (locked).
test('context menu: §2e state-gated status — new offers flag/seen; flag → needs-you', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });   // a fresh session is `new`
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="tree-session-${s.id}"]`, { timeout: 8000 });
    const dot = page.getByTestId(`session-dot-${s.id}`);
    await expect(dot).toHaveAttribute('data-status', 'new');

    await page.getByTestId(`tree-session-${s.id}`).click({ button: 'right' });
    await expect(page.getByTestId('context-menu')).toBeVisible();
    // new → {Mark seen → idle, Flag for me → needs-you}
    await expect(page.getByTestId('ctx-item-Mark seen → idle')).toBeVisible();
    const flag = page.getByTestId('ctx-item-Flag for me → needs-you');
    await expect(flag).toBeVisible();
    await flag.click();
    await expect(dot).toHaveAttribute('data-status', 'needs-you', { timeout: 8000 });
  } finally { await srv.stop(); }
});

// §2e: while `working` (turn in flight), the status options are LOCKED (none shown). The
// rest of the vocabulary (open · star · …) is still present.
test('context menu: §2e working is locked — no status options offered', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    // first UserPromptSubmit → working (the sole entry into working).
    await post(srv.baseURL, `/api/sessions/${s.id}/prompt`, {});
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="tree-session-${s.id}"]`, { timeout: 8000 });
    await expect(page.getByTestId(`session-dot-${s.id}`)).toHaveAttribute('data-status', 'working');

    await page.getByTestId(`tree-session-${s.id}`).click({ button: 'right' });
    await expect(page.getByTestId('context-menu')).toBeVisible();
    // no soft-move options while working
    await expect(page.getByTestId('ctx-item-Flag for me → needs-you')).toHaveCount(0);
    await expect(page.getByTestId('ctx-item-Mark handled → idle')).toHaveCount(0);
    // but the standard vocabulary is still there
    await expect(page.getByTestId('ctx-item-Open')).toBeVisible();
    await expect(page.getByTestId('ctx-item-Star')).toBeVisible();
  } finally { await srv.stop(); }
});

// §5c star: starring a session floats it to the ★ Starred cluster atop the column, and
// the toggle persists (POST /api/sessions/:id/star).
test('star: starring a session floats it to the ★ cluster; unstar returns it', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="tree-session-${s.id}"]`, { timeout: 8000 });
    await expect(page.getByTestId('tree-starred')).toHaveCount(0);

    // Star via the per-row star button.
    await page.getByTestId(`session-star-${s.id}`).click();
    await expect(page.getByTestId('tree-starred')).toBeVisible({ timeout: 8000 });
    await expect(page.locator(`[data-testid="tree-starred"] [data-testid="tree-session-${s.id}"]`)).toBeVisible();

    // Unstar via the context menu → the cluster disappears again.
    await page.getByTestId(`tree-session-${s.id}`).click({ button: 'right' });
    await page.getByTestId('ctx-item-Unstar').click();
    await expect(page.getByTestId('tree-starred')).toHaveCount(0, { timeout: 8000 });
  } finally { await srv.stop(); }
});
