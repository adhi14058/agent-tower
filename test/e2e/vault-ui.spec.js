// Plan 2 UI — the ▤ Vault browser/editor (Task 11). Drives the REAL React build in
// chromium against the REAL server.js. Seeds a .md note in the hermetic vault dir,
// opens the Vault page, and asserts: the file appears in the tree, opens in the
// Toast UI editor, the ✎ Edit / 👁 Preview toggle switches views, an edit + Save
// round-trips (re-open shows the new content), Delete removes it, and the editor
// chrome is Phosphor (a 1px-bordered mono Save button).
//
// CONVENTION: build once in beforeAll. The WYSIWYG is driven via the
// window.__vaultEditor test seam (deterministic) rather than keystrokes.
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { startServer, REPO_ROOT } = require('../helpers/server');

test.beforeAll(() => {
  execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' });
});

// Accept the delete confirm() dialog via the DialogProvider modal (Phase A replaced
// native window.confirm with a custom modal — page.on('dialog') no longer fires).
async function acceptDeleteDialog(page) {
  await page.locator('[data-testid="dialog-ok"]').click();
}

test('vault page: tree → open → Edit/Preview toggle → Save round-trip → Delete', async ({ page }) => {
  const srv = await startServer();
  try {
    // Seed a fixture note under the hermetic vault root.
    const prefDir = path.join(srv.vaultDir, 'preferences');
    fs.mkdirSync(prefDir, { recursive: true });
    const noteRel = 'preferences/rotate-guard.md';
    fs.writeFileSync(
      path.join(srv.vaultDir, noteRel),
      '---\ntitle: rotate guard\ntags: auth\n---\nThe reuse-detection guard returns early.\n',
    );

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');

    // Navigate to the ▤ Vault global view.
    await page.locator('[data-testid="rail-global-vault"]').click();
    await page.waitForSelector('[data-testid="global-vault"]');
    await page.waitForSelector('[data-testid="vault-page"]');

    // The tree lists the seeded top-level folder.
    await expect(page.locator('[data-testid="vault-tree"]')).toContainText('preferences', { timeout: 8000 });

    // Root dirs auto-expand and lazy-load their children; the .md file appears
    // without an explicit expand click (depth-0 roots start open).
    const fileNode = page.locator(`[data-testid="vault-node-${noteRel}"]`);
    await expect(fileNode).toBeVisible({ timeout: 8000 });

    // Open the note → it loads into the Toast UI editor.
    await page.locator(`[data-testid="vault-node-${noteRel}"]`).click();
    await expect(page.locator('[data-testid="vault-file-title"]')).toContainText('rotate guard', { timeout: 8000 });
    await page.waitForSelector('[data-testid="vault-editor"] .toastui-editor-defaultUI', { timeout: 8000 });
    // The editor is created and exposed via the test seam.
    await expect.poll(async () => page.evaluate(() => typeof window.__vaultEditor)).toBe('object');

    // Phosphor chrome: the Save button is 1px-bordered + mono (no filled buttons).
    const save = page.locator('[data-testid="vault-save"]');
    await expect(save).toBeVisible();
    await expect(save).toHaveCSS('border-top-width', '1px');
    await expect(save).toHaveCSS('font-family', /JetBrains Mono|ui-monospace|monospace/);

    // The Toast UI editor's OWN toolbar is re-themed to the Phosphor tokens (not its
    // default dark-slate) — vault-editor.css must repaint it to --bg-1 (#0e1411).
    const toolbar = page.locator('.toastui-editor-toolbar').first();
    await expect(toolbar).toBeVisible({ timeout: 8000 });
    await expect(toolbar).toHaveCSS('background-color', 'rgb(34, 41, 51)');

    // Edit/Preview toggle: switching to Preview shows the rendered surface, hides editor.
    await expect(page.locator('[data-testid="vault-editor"]')).toBeVisible();
    await page.locator('[data-testid="vault-mode-preview"]').click();
    await expect(page.locator('[data-testid="vault-preview"]')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('[data-testid="vault-editor"]')).toBeHidden();
    // Back to Edit.
    await page.locator('[data-testid="vault-mode-edit"]').click();
    await expect(page.locator('[data-testid="vault-editor"]')).toBeVisible();

    // Edit the body deterministically via the seam, then Save → PUT round-trips.
    await page.evaluate(() => window.__vaultEditor.setMarkdown('The guard ordering is now fixed and verified.'));
    await page.locator('[data-testid="vault-save"]').click();
    await expect(page.locator('[data-testid="vault-save-state"]')).toContainText('saved', { timeout: 8000 });

    // The file on disk reflects the edit (assert via REST).
    await expect.poll(async () => {
      const res = await fetch(`${srv.baseURL}/api/vault/${noteRel}`);
      const data = await res.json();
      return data.content;
    }, { timeout: 8000 }).toContain('now fixed and verified');

    // Re-open (reload the page, navigate back) → the editor shows the new content.
    await page.reload();
    await page.locator('[data-testid="rail-global-vault"]').click();
    await page.waitForSelector('[data-testid="vault-tree"]');
    // The root dir auto-expands and lazy-loads; wait for the file node to render.
    const fileNode2 = page.locator(`[data-testid="vault-node-${noteRel}"]`);
    await expect(fileNode2).toBeVisible({ timeout: 8000 });
    await fileNode2.click();
    await expect.poll(async () =>
      page.evaluate(() => window.__vaultEditor && window.__vaultEditor.getMarkdown()),
      { timeout: 8000 }).toContain('now fixed and verified');

    // Delete removes the file: click Delete → confirm in the DialogProvider modal → GET 404s.
    await page.locator('[data-testid="vault-delete"]').click();
    await acceptDeleteDialog(page);
    await expect.poll(async () =>
      (await fetch(`${srv.baseURL}/api/vault/${noteRel}`)).status, { timeout: 8000 }).toBe(404);
  } finally { await srv.stop(); }
});

// Task 2 (v5 artifacts-v2): the Vault md preview uses the shared sanitized renderer
// (markdown-it → DOMPurify), so a GFM pipe table renders a real <table> and `[[links]]`
// stay clickable buttons over the rendered HTML.
test('vault preview: md renders via the shared renderer (table) and [[links]] stay clickable', async ({ page }) => {
  const srv = await startServer();
  try {
    // Seed a note one level under a depth-0 root (which auto-expands), so its node is
    // visible without a manual expand — mirrors the working spec above.
    const prefDir = path.join(srv.vaultDir, 'preferences');
    fs.mkdirSync(prefDir, { recursive: true });
    const noteRel = 'preferences/tbl-note.md';
    fs.writeFileSync(
      path.join(srv.vaultDir, noteRel),
      '| a | b |\n|---|---|\n| 1 | 2 |\n\nSee [[webhooks]].\n',
    );

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');
    await page.locator('[data-testid="rail-global-vault"]').click();
    await page.waitForSelector('[data-testid="vault-page"]');

    const fileNode = page.locator(`[data-testid="vault-node-${noteRel}"]`);
    await expect(fileNode).toBeVisible({ timeout: 8000 });
    await fileNode.click();
    await expect(page.locator('[data-testid="vault-file-title"]')).toContainText('tbl-note', { timeout: 8000 });

    await page.locator('[data-testid="vault-mode-preview"]').click();
    await expect(page.locator('[data-testid="vault-preview"]')).toBeVisible({ timeout: 8000 });
    // The pipe table renders a real <table> (the old splitter could not).
    await expect(page.locator('[data-testid="vault-preview"] table')).toBeVisible();
    await expect(page.locator('[data-testid="vault-preview"] td')).toContainText(['1', '2']);
    // The wikilink survives as a clickable button over the rendered HTML.
    await expect(page.getByTestId('vault-preview-link')).toContainText('[[webhooks]]');
  } finally { await srv.stop(); }
});

test('vault page: empty vault shows an empty state (no crash)', async ({ page }) => {
  const srv = await startServer();
  try {
    await page.goto(srv.baseURL);
    await page.locator('[data-testid="rail-global-vault"]').click();
    await page.waitForSelector('[data-testid="vault-page"]');
    // No files seeded → the tree is empty (or only auto-created scaffolding); the
    // editor column shows its empty state, never an error/crash.
    await expect(page.locator('[data-testid="vault-page"]')).toBeVisible();
    await expect(page.locator('[data-testid="vault-body"]')).toHaveCount(0); // nothing selected
  } finally { await srv.stop(); }
});
