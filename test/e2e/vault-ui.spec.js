// P8 §8e — the ▤ Vault page is a THREE-PANE SCOPE BROWSER (scope rail → adaptive tree →
// universal file viewer). This suite drives the REAL React build against the REAL server
// and asserts the SHELL behaviors P8 owns:
//   - the scope rail switches what the middle tree shows (§8e),
//   - plumbing (`pending.md`) is hidden by default and revealed by the system toggle (§8a),
//   - a sessions/<uuid> row shows the session's friendly NAME, not the raw UUID (§3c),
//   - selecting a FOLDER clears the file selection so the viewer empties (§3b).
//
// The right-pane file rendering/editing is the P9 <VaultFileViewer>'s concern (the frozen
// VaultFileViewerProps contract) — NOT asserted here. §3b is asserted via a signal the
// shell owns: the previously-selected file row loses aria-selected on a folder click.
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer, REPO_ROOT } = require('../helpers/server');

test.beforeAll(() => {
  execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' });
});

// Pre-seed a hermetic vault dir BEFORE boot so rebuildWebIndex() picks up the session
// (so /api/sessions returns a dormant row with a friendly name for the §3c assertion).
function seedVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tower-vault-p8-'));
  // A preferences note (the default scope on load).
  fs.mkdirSync(path.join(dir, 'preferences'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'preferences', 'rotate.md'), '# rotate\n');
  // A session dir whose meta.json gives it a friendly name + a plumbing pending.md.
  const sid = '11111111-2222-3333-4444-555555555555';
  const sdir = path.join(dir, 'sessions', sid);
  fs.mkdirSync(sdir, { recursive: true });
  fs.writeFileSync(path.join(sdir, 'meta.json'), JSON.stringify({
    id: sid, name: 'auth-guard-1', slug: 'auth-guard-1', feature: 'f-auth', project: 'demo',
    status: 'inactive', created: Date.now(),
  }));
  fs.writeFileSync(path.join(sdir, 'real.md'), '# real note\n');
  fs.writeFileSync(path.join(sdir, 'pending.md'), 'queued delta\n');
  return { dir, sid };
}

async function gotoVault(page, baseURL) {
  await page.goto(baseURL);
  await page.waitForSelector('[data-testid="app-shell"]');
  await page.locator('[data-testid="rail-global-vault"]').click();
  await page.waitForSelector('[data-testid="vault-page"]');
}

test('vault: three-pane shell — scope rail switches the tree; sessions/<uuid> shows the friendly name', async ({ page }) => {
  const { dir } = seedVault();
  const srv = await startServer({ vaultDir: dir });
  try {
    await gotoVault(page, srv.baseURL);

    // The three panes are present.
    await expect(page.getByTestId('vault-scope-rail')).toBeVisible();
    await expect(page.getByTestId('vault-tree-pane')).toBeVisible();
    await expect(page.getByTestId('vault-pane-viewer')).toBeVisible();

    // Default scope = preferences → the seeded note shows in the tree (rows are anchored
    // at the scope root, so its rel path is `preferences/rotate.md`).
    await expect(page.getByTestId('vault-file-preferences/rotate.md')).toBeVisible({ timeout: 8000 });

    // Switch the scope rail to Sessions → the tree shows the session dir BY ITS NAME (§3c),
    // not the raw UUID, with the UUID kept as the row's title tooltip.
    await page.getByTestId('vault-scope-sessions').click();
    const sessionRow = page.getByTestId('vault-folder-sessions/11111111-2222-3333-4444-555555555555');
    await expect(sessionRow).toBeVisible({ timeout: 8000 });
    await expect(sessionRow).toContainText('auth-guard-1');
    await expect(sessionRow).not.toContainText('11111111-2222');
    await expect(sessionRow).toHaveAttribute('title', /11111111-2222-3333/);

    // The preferences note is no longer in the (sessions) tree.
    await expect(page.getByTestId('vault-file-preferences/rotate.md')).toHaveCount(0);
  } finally { await srv.stop(); }
});

test('vault: §8a plumbing (pending.md) hidden by default, revealed by the system toggle', async ({ page }) => {
  const { dir, sid } = seedVault();
  const sref = `sessions/${sid}`; // rows are anchored at the scope root
  const srv = await startServer({ vaultDir: dir });
  try {
    await gotoVault(page, srv.baseURL);

    // Drill into the session dir (Sessions scope → expand the session row).
    await page.getByTestId('vault-scope-sessions').click();
    await page.getByTestId(`vault-folder-${sref}`).click();

    // The real file shows; the plumbing pending.md is hidden by default.
    await expect(page.getByTestId(`vault-file-${sref}/real.md`)).toBeVisible({ timeout: 8000 });
    await expect(page.getByTestId(`vault-file-${sref}/pending.md`)).toHaveCount(0);

    // Flip the system toggle → pending.md appears.
    await page.getByTestId('vault-system-toggle').click();
    await page.getByTestId(`vault-folder-${sref}`).click(); // re-expand to reload children with ?system=1
    const pendingRow = page.getByTestId(`vault-file-${sref}/pending.md`);
    await expect(pendingRow).toBeVisible({ timeout: 8000 });
    // §8a: the revealed pending.md row carries an explanatory tooltip.
    await expect(pendingRow).toHaveAttribute('title', /delta inbox/i);
  } finally { await srv.stop(); }
});

test('vault: §3b — selecting a folder clears the file selection (viewer empties)', async ({ page }) => {
  const { dir, sid } = seedVault();
  const sref = `sessions/${sid}`;
  const srv = await startServer({ vaultDir: dir });
  try {
    await gotoVault(page, srv.baseURL);

    // Open a FILE → its row is selected.
    await page.getByTestId('vault-scope-sessions').click();
    await page.getByTestId(`vault-folder-${sref}`).click();
    const fileRow = page.getByTestId(`vault-file-${sref}/real.md`);
    await fileRow.click();
    await expect(fileRow).toHaveAttribute('aria-selected', 'true', { timeout: 8000 });

    // Now select a FOLDER → §3b: the file selection clears (the viewer empties). The
    // shell signal we own: the file row loses aria-selected.
    await page.getByTestId(`vault-folder-${sref}`).click();
    await expect(fileRow).toHaveAttribute('aria-selected', 'false', { timeout: 8000 });
  } finally { await srv.stop(); }
});

test('vault page: empty vault shows an empty state (no crash)', async ({ page }) => {
  const srv = await startServer();
  try {
    await gotoVault(page, srv.baseURL);
    // Nothing seeded → the default (preferences) tree is empty; the page renders without
    // crashing and shows its empty state.
    await expect(page.getByTestId('vault-page')).toBeVisible();
    await expect(page.getByTestId('vault-tree-empty')).toBeVisible({ timeout: 8000 });
  } finally { await srv.stop(); }
});
