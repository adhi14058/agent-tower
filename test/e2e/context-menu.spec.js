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
