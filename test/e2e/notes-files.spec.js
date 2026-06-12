const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'feature-first frontend rewrite — Plan 3'));
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');
test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

async function newSession(baseURL) {
  const r = await fetch(`${baseURL}/api/sessions`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: REPO_ROOT, cmd: 'cat' }) });
  return r.json();
}

test('Notes tab saves to the session vault dir and persists', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="tabbed-panel"]');
    await page.locator('[data-testid="tab-notes"]').click();
    await page.locator('[data-testid="notes-textarea"]').fill('remember the milk');
    await page.locator('[data-testid="notes-save"]').click();
    await expect(page.locator('[data-testid="notes-tab"]')).toContainText('saved');
    // Round-trips through the vault REST.
    const vp = `projects/${s.project}/features/${s.feature}/sessions/${s.id}/notes.md`;
    const got = await (await fetch(`${srv.baseURL}/api/vault/${vp}`)).json();
    expect(got.content).toContain('remember the milk');
  } finally { await srv.stop(); }
});

test('Files tab lists the session cwd and opens a file', async ({ page }) => {
  const srv = await startServer();
  try {
    await newSession(srv.baseURL);
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="tabbed-panel"]');
    await page.locator('[data-testid="tab-files"]').click();
    // CWD is the repo root; package.json is present.
    await expect(page.locator('[data-testid="files-node-package.json"]')).toBeVisible();
    await page.locator('[data-testid="files-node-package.json"]').click();
    await expect(page.locator('[data-testid="files-viewer"]')).toContainText('"name"');
  } finally { await srv.stop(); }
});

test('Files API returns 4xx (not 500) for nonexistent directory path', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    const r = await fetch(`${srv.baseURL}/api/sessions/${s.id}/files?path=does-not-exist`);
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
  } finally { await srv.stop(); }
});

test('Files API returns 4xx (not 500) for nonexistent file path', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    const r = await fetch(`${srv.baseURL}/api/sessions/${s.id}/file?path=nope.txt`);
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
  } finally { await srv.stop(); }
});
