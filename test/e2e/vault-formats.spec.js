// §8d/§8b — the universal, type-aware vault file viewer (P9). Each file type renders
// (or degrades to download); the JSON editor validates-on-save / formats / toggles
// tree⇄raw; a [[wikilink]] click does not crash (§3a). These drive the P8 three-pane
// shell (vault-tree → vault-folder-<rel> → vault-file-<rel>) and the P9 viewer in the
// right pane, so they run at the WAVE BOUNDARY (the shell test-ids land when P8 merges).
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');
test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

async function putVault(baseURL, rel, content) {
  return fetch(`${baseURL}/api/vault/${rel}`, { method: 'PUT',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content }) });
}

// Open a vault file in the three-pane shell: select its folder, click the file row.
async function openFile(page, baseURL, dir, rel) {
  await page.goto(baseURL);
  await page.locator('[data-testid="rail-global-vault"]').click();
  await page.waitForSelector('[data-testid="vault-tree"]');
  await page.locator(`[data-testid="vault-folder-${dir}"]`).click();
  const fileNode = page.locator(`[data-testid="vault-file-${rel}"]`);
  await expect(fileNode).toBeVisible({ timeout: 8000 });
  await fileNode.click();
}

test('a .json file opens in the JSON editor and round-trips on save', async ({ page }) => {
  const srv = await startServer();
  try {
    await putVault(srv.baseURL, 'data/config.json', '{"a":1}');
    await openFile(page, srv.baseURL, 'data', 'data/config.json');
    await expect(page.locator('[data-testid="json-editor"]')).toBeVisible({ timeout: 8000 });
    const code = page.locator('[data-testid="vault-code"]');
    await expect(code).toHaveValue('{"a":1}');
    await code.fill('{"a":2}');
    await page.locator('[data-testid="vault-save"]').click();
    await expect(page.locator('[data-testid="vault-save-state"]')).toContainText('saved', { timeout: 8000 });
    const got = await (await fetch(`${srv.baseURL}/api/vault/data/config.json`)).json();
    expect(got.content).toBe('{"a":2}');
  } finally { await srv.stop(); }
});

test('§8b — invalid JSON BLOCKS the save with a located error (no corrupt write)', async ({ page }) => {
  const srv = await startServer();
  try {
    await putVault(srv.baseURL, 'data/cfg.json', '{"ok":true}');
    await openFile(page, srv.baseURL, 'data', 'data/cfg.json');
    const code = page.locator('[data-testid="vault-code"]');
    await code.fill('{"ok": tru');             // corrupt
    await page.locator('[data-testid="vault-save"]').click();
    await expect(page.locator('[data-testid="json-error"]')).toContainText('invalid JSON', { timeout: 8000 });
    // The on-disk file is UNCHANGED — the corrupt write was blocked.
    const got = await (await fetch(`${srv.baseURL}/api/vault/data/cfg.json`)).json();
    expect(got.content).toBe('{"ok":true}');
  } finally { await srv.stop(); }
});

test('§8b — format pretty-prints, and tree⇄raw toggles', async ({ page }) => {
  const srv = await startServer();
  try {
    await putVault(srv.baseURL, 'data/min.json', '{"a":1,"b":[2,3]}');
    await openFile(page, srv.baseURL, 'data', 'data/min.json');
    const code = page.locator('[data-testid="vault-code"]');
    await page.locator('[data-testid="json-format"]').click();
    await expect(code).toHaveValue(/\{\n  "a": 1/);          // pretty-printed
    // tree view shows a node; raw view shows the textarea again.
    await page.locator('[data-testid="json-view-tree"]').click();
    await expect(page.locator('[data-testid="json-tree"]')).toBeVisible();
    await page.locator('[data-testid="json-view-raw"]').click();
    await expect(code).toBeVisible();
  } finally { await srv.stop(); }
});

test('an .html file renders in the preview iframe (not JSON)', async ({ page }) => {
  const srv = await startServer();
  try {
    await putVault(srv.baseURL, 'pages/p.html', '<h1 id="x">Hi</h1>');
    await openFile(page, srv.baseURL, 'pages', 'pages/p.html');
    await page.locator('[data-testid="vault-mode-preview"]').click();
    const frame = page.frameLocator('[data-testid="vault-html-iframe"]');
    await expect(frame.locator('#x')).toHaveText('Hi');
    await expect(page.locator('[data-testid="vault-html-preview-stale"]')).not.toBeVisible();
  } finally { await srv.stop(); }
});

test('html preview shows stale notice when there are unsaved edits', async ({ page }) => {
  const srv = await startServer();
  try {
    await putVault(srv.baseURL, 'pages/q.html', '<p>original</p>');
    await openFile(page, srv.baseURL, 'pages', 'pages/q.html');
    const code = page.locator('[data-testid="vault-code"]');
    await expect(code).toHaveValue('<p>original</p>');
    await code.fill('<p>edited</p>');
    await expect(page.locator('[data-testid="vault-save-state"]')).toContainText('unsaved');
    await page.locator('[data-testid="vault-mode-preview"]').click();
    await expect(page.locator('[data-testid="vault-html-preview-stale"]')).toBeVisible();
    await expect(page.locator('[data-testid="vault-html-iframe"]')).toBeVisible();
    await page.locator('[data-testid="vault-save"]').click();
    await expect(page.locator('[data-testid="vault-save-state"]')).toContainText('saved', { timeout: 8000 });
    await expect(page.locator('[data-testid="vault-html-preview-stale"]')).not.toBeVisible();
  } finally { await srv.stop(); }
});

test('a .csv file renders as a table (lazy papaparse)', async ({ page }) => {
  const srv = await startServer();
  try {
    await putVault(srv.baseURL, 'data/rows.csv', 'name,age\nAda,36\nLin,41');
    await openFile(page, srv.baseURL, 'data', 'data/rows.csv');
    const tbl = page.locator('[data-testid="vault-csv"] table');
    await expect(tbl).toBeVisible({ timeout: 8000 });
    await expect(tbl.locator('th')).toContainText(['name', 'age']);
    await expect(tbl.locator('td')).toContainText(['Ada', '36']);
  } finally { await srv.stop(); }
});

test('a .svg file renders inline and toggles to source', async ({ page }) => {
  const srv = await startServer();
  try {
    await putVault(srv.baseURL, 'img/dot.svg', '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>');
    await openFile(page, srv.baseURL, 'img', 'img/dot.svg');
    await expect(page.locator('[data-testid="vault-svg"] svg')).toBeVisible({ timeout: 8000 });
    await page.locator('[data-testid="vault-svg-source-toggle"]').click();
    await expect(page.locator('[data-testid="vault-svg-source"]')).toContainText('<circle');
  } finally { await srv.stop(); }
});

test('a code file (.ts) syntax-highlights and is editable + savable', async ({ page }) => {
  const srv = await startServer();
  try {
    await putVault(srv.baseURL, 'src/x.ts', 'const a = 1;\n');
    await openFile(page, srv.baseURL, 'src', 'src/x.ts');
    const code = page.locator('[data-testid="vault-code"]');
    await expect(code).toHaveValue('const a = 1;\n', { timeout: 8000 });
    await code.fill('const a = 2;\n');
    await page.locator('[data-testid="vault-save"]').click();
    await expect(page.locator('[data-testid="vault-save-state"]')).toContainText('saved', { timeout: 8000 });
    const got = await (await fetch(`${srv.baseURL}/api/vault/src/x.ts`)).json();
    expect(got.content).toBe('const a = 2;\n');
  } finally { await srv.stop(); }
});

test('an image renders inline via the raw endpoint', async ({ page }) => {
  const srv = await startServer();
  try {
    // a 1x1 transparent gif, written as raw bytes through PUT is awkward (string body),
    // so write a tiny SVG-less placeholder PNG path and assert the <img> src wiring.
    await putVault(srv.baseURL, 'img/pic.png', 'PNGPLACEHOLDER');
    await openFile(page, srv.baseURL, 'img', 'img/pic.png');
    const img = page.locator('[data-testid="vault-image"]');
    // toBeAttached (not toBeVisible): a deliberately-invalid PNG has an unreliable
    // bounding box in headless Chromium; the src wiring is what actually matters.
    await expect(img).toBeAttached({ timeout: 8000 });
    await expect(img).toHaveAttribute('src', /\/api\/vault\/img\/pic\.png\?raw=1/);
  } finally { await srv.stop(); }
});

test('an unknown/binary file degrades to a download link (nothing a dead end)', async ({ page }) => {
  const srv = await startServer();
  try {
    await putVault(srv.baseURL, 'blobs/data.bin', 'rawbytes');
    await openFile(page, srv.baseURL, 'blobs', 'blobs/data.bin');
    const dl = page.locator('[data-testid="vault-download"] a[download]');
    await expect(dl).toBeVisible({ timeout: 8000 });
    await expect(dl).toHaveAttribute('href', /\/api\/vault\/blobs\/data\.bin\?raw=1/);
  } finally { await srv.stop(); }
});

test('a .pdf file uses the native embed with a download fallback', async ({ page }) => {
  const srv = await startServer();
  try {
    await putVault(srv.baseURL, 'docs/a.pdf', '%PDF-1.4 stub');
    await openFile(page, srv.baseURL, 'docs', 'docs/a.pdf');
    await expect(page.locator('[data-testid="vault-pdf"]')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('[data-testid="vault-pdf"]')).toHaveAttribute('type', 'application/pdf');
  } finally { await srv.stop(); }
});

test('§3a — clicking a [[wikilink]] in a rendered note does not crash (no null-deref)', async ({ page }) => {
  const srv = await startServer();
  try {
    // A note whose preview contains a wikilink to a sibling note that exists.
    await putVault(srv.baseURL, 'notes/target.md', '# Target\n\nlanded.');
    await putVault(srv.baseURL, 'notes/index.md', 'See [[target]] for details.');
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await openFile(page, srv.baseURL, 'notes', 'notes/index.md');
    await page.locator('[data-testid="vault-mode-preview"]').click();
    const link = page.locator('[data-testid="vault-preview-link"]').first();
    await expect(link).toBeVisible({ timeout: 8000 });
    await link.click();
    // §3a: the old bug threw "Cannot read properties of null (reading '1')" on click.
    await page.waitForTimeout(200);
    expect(errors.join('\n')).not.toMatch(/Cannot read properties of null/);
    // The shell's onLink resolved & opened the target note.
    await expect(page.locator('[data-testid="vault-file-title"], [data-testid="vault-viewer-title"]'))
      .toContainText('target', { timeout: 8000 });
  } finally { await srv.stop(); }
});
