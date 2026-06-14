// Phase A: native dialogs replaced by the Phosphor DialogProvider.
const { test, expect } = require('@playwright/test');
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
    await page.locator('[data-testid="rail-add-feature"]').click();
    await expect(page.locator('[data-testid="dialog"]')).toBeVisible();
    await page.locator('[data-testid="dialog-prompt-input"]').fill('Billing');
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
    await page.locator('[data-testid="rail-add-feature"]').click();
    await expect(page.locator('[data-testid="dialog"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-testid="dialog"]')).toHaveCount(0);
  } finally { await srv.stop(); }
});

test('vault delete: confirm dialog shown; cancel preserves the file', async ({ page }) => {
  const srv = await startServer();
  try {
    // Seed a note directly via the vault REST API (the PUT creates parent dirs
    // server-side, so seeding under scratch/ needs no extra mkdir). Root-level files
    // have no render home in the three-pane layout, so seed under a folder.
    const putRes = await fetch(`${srv.baseURL}/api/vault/scratch/note.md`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '# test note\nsome content' }),
    });
    if (!putRes.ok) throw new Error(`PUT /api/vault/scratch/note.md → ${putRes.status}`);

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');

    // Navigate to the Vault global view.
    await page.locator('[data-testid="rail-global-vault"]').click();
    await page.waitForSelector('[data-testid="vault-tree"]');

    // Three-pane: select the parent folder (folders pane) → click the file (files pane).
    await page.locator('[data-testid="vault-folder-scratch"]').click();
    const fileNode = page.locator('[data-testid="vault-file-scratch/note.md"]');
    await expect(fileNode).toBeVisible({ timeout: 8000 });
    await fileNode.click();

    // Click Delete — the custom confirm dialog should appear (not a native browser dialog).
    await page.locator('[data-testid="vault-delete"]').click();
    await expect(page.locator('[data-testid="dialog"]')).toBeVisible();

    // Cancel the dialog → dialog closes, file is NOT deleted.
    await page.locator('[data-testid="dialog-cancel"]').click();
    await expect(page.locator('[data-testid="dialog"]')).toHaveCount(0);

    // Verify the file still exists via GET /api/vault/scratch/note.md.
    const getRes = await fetch(`${srv.baseURL}/api/vault/scratch/note.md`);
    expect(getRes.status).toBe(200);
  } finally { await srv.stop(); }
});
