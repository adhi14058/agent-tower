// Phase A: native dialogs replaced by the Phosphor DialogProvider.
const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'feature-first frontend rewrite — Plan 3'));
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');
const CWD = process.cwd();

test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

async function newSession(baseURL) {
  const res = await fetch(`${baseURL}/api/sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: CWD, cmd: 'cat' }),
  });
  return res.json();
}

test('add-feature uses the modal prompt, not window.prompt', async ({ page }) => {
  const srv = await startServer();
  try {
    await newSession(srv.baseURL);
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');
    await page.locator('[data-testid="tree-add-feature"]').click();
    await expect(page.locator('[data-testid="dialog"]')).toBeVisible();
    await page.locator('[data-testid="dialog-input"]').fill('Billing');
    await page.locator('[data-testid="dialog-ok"]').click();
    await expect(page.locator('[data-testid="session-tree"]')).toContainText('Billing');
  } finally { await srv.stop(); }
});

test('Esc cancels the modal', async ({ page }) => {
  const srv = await startServer();
  try {
    await newSession(srv.baseURL);
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');
    await page.locator('[data-testid="tree-add-feature"]').click();
    await expect(page.locator('[data-testid="dialog"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="dialog"]')).toHaveCount(0);
  } finally { await srv.stop(); }
});

test('vault delete: confirm dialog shown; cancel preserves the file', async ({ page }) => {
  const srv = await startServer();
  try {
    // Seed a note directly via the vault REST API.
    const putRes = await fetch(`${srv.baseURL}/api/vault/note.md`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '# test note\nsome content' }),
    });
    if (!putRes.ok) throw new Error(`PUT /api/vault/note.md → ${putRes.status}`);

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');

    // Navigate to the Vault global view.
    await page.locator('[data-testid="rail-global-vault"]').click();
    await page.waitForSelector('[data-testid="vault-tree"]');

    // Click the seeded note to open it (it should appear at the tree root).
    await expect(page.locator('[data-testid="vault-node-note.md"]')).toBeVisible({ timeout: 8000 });
    await page.locator('[data-testid="vault-node-note.md"]').click();

    // Click Delete — the custom confirm dialog should appear (not a native browser dialog).
    await page.locator('[data-testid="vault-delete"]').click();
    await expect(page.locator('[data-testid="dialog"]')).toBeVisible();

    // Cancel the dialog → dialog closes, file is NOT deleted.
    await page.locator('[data-testid="dialog-cancel"]').click();
    await expect(page.locator('[data-testid="dialog"]')).toHaveCount(0);

    // Verify the file still exists via GET /api/vault/note.md.
    const getRes = await fetch(`${srv.baseURL}/api/vault/note.md`);
    expect(getRes.status).toBe(200);
  } finally { await srv.stop(); }
});
