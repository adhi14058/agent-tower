// Regression guard for the Toast UI Editor toolbar CSS bug:
// Tailwind Preflight's `button { background-color: transparent; background-image: none }`
// was being beaten by our own vault-editor.css rule that used the `background` SHORTHAND
// with `!important`, which resets background-image to none and strips the icon sprites.
//
// Fix: vault-editor.css now uses `background-color` (longhand) so the sprite survives.
// This spec guards the regression — if the shorthand ever comes back, the toolbar icons
// will disappear and this test will catch it.
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { startServer, REPO_ROOT } = require('../helpers/server');

test.beforeAll(() => {
  execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' });
});

test('vault editor: Toast toolbar icons have visible background-image sprite (not stripped by CSS reset)', async ({ page }) => {
  const srv = await startServer();
  try {
    // Seed an .md note so the Toast editor mounts. Root-level files have no render
    // home in the three-pane layout, so seed under a folder (mkdir required because
    // this spec seeds via fs.writeFileSync directly, not the parent-creating PUT route).
    const noteRel = 'notes/note.md';
    fs.mkdirSync(path.join(srv.vaultDir, 'notes'), { recursive: true });
    fs.writeFileSync(
      path.join(srv.vaultDir, noteRel),
      '# Hello\n\nSome markdown content here.\n',
    );

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');

    // Navigate to Vault and open the .md file.
    await page.locator('[data-testid="rail-global-vault"]').click();
    await page.waitForSelector('[data-testid="vault-page"]');

    // Three-pane: select the parent folder (folders pane) → click the file (files pane).
    await page.locator('[data-testid="vault-folder-notes"]').click();
    const fileNode = page.locator(`[data-testid="vault-file-${noteRel}"]`);
    await expect(fileNode).toBeVisible({ timeout: 8000 });
    await fileNode.click();

    // Wait for the editor to mount.
    await page.waitForSelector('[data-testid="vault-editor"] .toastui-editor-defaultUI', { timeout: 8000 });
    await expect.poll(() => page.evaluate(() => typeof window.__vaultEditor)).toBe('object');

    // The toolbar must be visible and have non-zero height.
    const toolbar = page.locator('.toastui-editor-toolbar').first();
    await expect(toolbar).toBeVisible({ timeout: 8000 });
    const toolbarHeight = await toolbar.evaluate((el) => el.getBoundingClientRect().height);
    expect(toolbarHeight).toBeGreaterThan(0);

    // A toolbar icon button must be non-zero sized AND carry the data-URI sprite as its
    // background-image (not 'none'). This is the property that was being stripped.
    const iconStyles = await page.evaluate(() => {
      const btn = document.querySelector('.toastui-editor-toolbar-icons');
      if (!btn) return null;
      const cs = getComputedStyle(btn);
      return {
        width: btn.getBoundingClientRect().width,
        height: btn.getBoundingClientRect().height,
        backgroundImage: cs.backgroundImage,
      };
    });

    expect(iconStyles).not.toBeNull();
    // Size — buttons must be rendered (not collapsed to 0).
    expect(iconStyles.width).toBeGreaterThan(10);
    expect(iconStyles.height).toBeGreaterThan(10);
    // The icon sprite must survive — background-image must be a data-URI, not 'none'.
    expect(iconStyles.backgroundImage).not.toBe('none');
    expect(iconStyles.backgroundImage).toContain('url(');
  } finally {
    await srv.stop();
  }
});
