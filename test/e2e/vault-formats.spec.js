// Phase F: VaultPage renders any format — json opens in editable code view,
// html renders in a live iframe preview (not JSON). Tests the classify() fn
// and the new render branches in VaultPage.tsx.
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');
test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

async function putVault(baseURL, rel, content) {
  return fetch(`${baseURL}/api/vault/${rel}`, { method: 'PUT',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content }) });
}

test('a .json file opens in an editable code view and round-trips on save', async ({ page }) => {
  const srv = await startServer();
  try {
    await putVault(srv.baseURL, 'data/config.json', '{"a":1}');
    await page.goto(srv.baseURL);
    await page.locator('[data-testid="rail-global-vault"]').click();
    await page.waitForSelector('[data-testid="vault-tree"]');
    // Three-pane: select the parent folder (folders pane) → click the file (files pane).
    await page.locator('[data-testid="vault-folder-data"]').click();
    const fileNode = page.locator('[data-testid="vault-file-data/config.json"]');
    await expect(fileNode).toBeVisible({ timeout: 8000 });
    await fileNode.click();
    const code = page.locator('[data-testid="vault-code"]');
    await expect(code).toHaveValue('{"a":1}');
    await code.fill('{"a":2}');
    await page.locator('[data-testid="vault-save"]').click();
    await expect(page.locator('[data-testid="vault-save-state"]')).toContainText('saved', { timeout: 8000 });
    const got = await (await fetch(`${srv.baseURL}/api/vault/data/config.json`)).json();
    expect(got.content).toBe('{"a":2}');
  } finally { await srv.stop(); }
});

test('an .html file renders in the preview iframe (not JSON)', async ({ page }) => {
  const srv = await startServer();
  try {
    await putVault(srv.baseURL, 'pages/p.html', '<h1 id="x">Hi</h1>');
    await page.goto(srv.baseURL);
    await page.locator('[data-testid="rail-global-vault"]').click();
    await page.waitForSelector('[data-testid="vault-tree"]');
    // Three-pane: select the parent folder → click the file.
    await page.locator('[data-testid="vault-folder-pages"]').click();
    const fileNode = page.locator('[data-testid="vault-file-pages/p.html"]');
    await expect(fileNode).toBeVisible({ timeout: 8000 });
    await fileNode.click();
    await page.locator('[data-testid="vault-mode-preview"]').click();
    const frame = page.frameLocator('[data-testid="vault-html-iframe"]');
    await expect(frame.locator('#x')).toHaveText('Hi');
    // No stale notice when preview is clean (dirty=false).
    await expect(page.locator('[data-testid="vault-html-preview-stale"]')).not.toBeVisible();
  } finally { await srv.stop(); }
});

test('html preview shows stale notice when there are unsaved edits', async ({ page }) => {
  const srv = await startServer();
  try {
    await putVault(srv.baseURL, 'pages/q.html', '<p>original</p>');
    await page.goto(srv.baseURL);
    await page.locator('[data-testid="rail-global-vault"]').click();
    await page.waitForSelector('[data-testid="vault-tree"]');
    // Three-pane: select the parent folder → click the file.
    await page.locator('[data-testid="vault-folder-pages"]').click();
    const fileNode = page.locator('[data-testid="vault-file-pages/q.html"]');
    await expect(fileNode).toBeVisible({ timeout: 8000 });
    await fileNode.click();
    // Edit the source to make it dirty.
    const code = page.locator('[data-testid="vault-code"]');
    await expect(code).toHaveValue('<p>original</p>');
    await code.fill('<p>edited</p>');
    await expect(page.locator('[data-testid="vault-save-state"]')).toContainText('unsaved');
    // Switch to preview — stale notice must be visible.
    await page.locator('[data-testid="vault-mode-preview"]').click();
    await expect(page.locator('[data-testid="vault-html-preview-stale"]')).toBeVisible();
    // Iframe must still be present.
    await expect(page.locator('[data-testid="vault-html-iframe"]')).toBeVisible();
    // Save clears the dirty flag → notice disappears.
    await page.locator('[data-testid="vault-save"]').click();
    await expect(page.locator('[data-testid="vault-save-state"]')).toContainText('saved', { timeout: 8000 });
    await expect(page.locator('[data-testid="vault-html-preview-stale"]')).not.toBeVisible();
  } finally { await srv.stop(); }
});
