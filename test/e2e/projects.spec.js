// add-dir auto-track via the real REST path: attaching a dir to a session records it in
// the session meta AND upserts it into the tracked-projects registry (trackProject), so it
// surfaces in GET /api/projects. (The old GET/POST /api/features assertions that lived here
// were superseded by flat-vault.spec — features now return Feature objects — and removed.)
//
// Also: "+ session" button spawns a real session; project context menu (right-click row).
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');

const CWD = process.cwd();

test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

async function post(baseURL, p, body) {
  const r = await fetch(`${baseURL}${p}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

test('add-dir auto-tracks the dir as a project and records it in meta', async () => {
  const srv = await startServer();
  try {
    const added = fs.mkdtempSync(path.join(os.tmpdir(), 'added-proj-'));
    const s = (await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat' })).json;
    const r = await post(srv.baseURL, `/api/sessions/${s.id}/add-dir`, { dir: added });
    expect(r.status).toBe(200);
    expect(r.json.added_dirs).toContain(added);
    const projects = await (await fetch(`${srv.baseURL}/api/projects`)).json();
    expect(projects.some((p) => p.path === added)).toBe(true);
    fs.rmSync(added, { recursive: true, force: true });
  } finally { await srv.stop(); }
});

test('projects: "+ session" spawns a real session in the repo (into a chosen feature)', async ({ page }) => {
  const srv = await startServer();
  try {
    // Seed a session so the project appears in the list, and create a feature.
    const s = (await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat', feature: 'Auth' })).json;
    const pseg = s.project;

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');
    // Navigate to the Projects page.
    await page.locator('[data-testid="rail-global-projects"]').click();
    await expect(page.locator('[data-testid="projects-page"]')).toBeVisible();
    // Select the project row.
    await page.locator(`[data-testid="project-row-${pseg}"]`).click();

    const before = (await (await fetch(`${srv.baseURL}/api/sessions`)).json()).length;
    await page.locator('[data-testid="project-add-session"]').click();

    // A feature picker appears — choose the existing "Auth" feature.
    await expect(page.locator('[data-testid="dialog-option-Auth"]')).toBeVisible({ timeout: 5000 });
    await page.locator('[data-testid="dialog-option-Auth"]').click();

    await expect.poll(
      async () => (await (await fetch(`${srv.baseURL}/api/sessions`)).json()).length,
      { timeout: 8000 }
    ).toBe(before + 1);
  } finally { await srv.stop(); }
});

test('projects: right-click a repo row offers New session here + Adopt transcript...', async ({ page }) => {
  const srv = await startServer();
  try {
    // Seed a session so the project shows up.
    const s = (await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat', feature: 'Auth' })).json;
    const pseg = s.project;

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');
    await page.locator('[data-testid="rail-global-projects"]').click();
    await expect(page.locator('[data-testid="projects-page"]')).toBeVisible();

    // Right-click the project row to open its context menu.
    await page.locator(`[data-testid="project-row-${pseg}"]`).click({ button: 'right' });
    await expect(page.getByTestId('context-menu')).toBeVisible();
    await expect(page.getByTestId('ctx-item-New session here')).toBeVisible();
    await expect(page.getByTestId('ctx-item-Adopt transcript...')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('context-menu')).toHaveCount(0);
  } finally { await srv.stop(); }
});
