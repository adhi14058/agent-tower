// Git diff UI (feature-first). The Diff tab was removed from the per-session panel
// (spec §6) and moved to the session ⋯ menu → a git-diff DRAWER (the same DiffTab
// component, rendered in the drawer). The cost UI was fully stripped in §3d (the
// CostTab + Home/Projects/Board cost displays are gone); the cost *engine* stays
// dormant and is still covered by diff-cost.spec.js (backend). So this file exercises
// the diff drawer against a REAL temp git repo wired to a session.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');

test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

async function post(baseURL, p, body) {
  const res = await fetch(`${baseURL}${p}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

function gitInit(dir) {
  const run = (args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' });
  run(['init', '-q']);
  run(['config', 'user.email', 'test@example.com']);
  run(['config', 'user.name', 'Test']);
  run(['config', 'commit.gpgsign', 'false']);
  return run;
}

// Open the app (the session created BEFORE goto auto-activates) and open the git-diff
// drawer from the session ⋯ menu.
async function openDiffDrawer(page, srv) {
  await page.goto(srv.baseURL);
  await page.waitForSelector('[data-testid="session-menu"]');
  await page.locator('[data-testid="session-menu"]').click();
  await page.locator('[data-testid="menu-diff"]').click();
  await page.waitForSelector('[data-testid="diff-drawer"]', { timeout: 8000 });
}

test('git-diff drawer: shows unstaged + untracked files, stages one, and commits', async ({ page }) => {
  const srv = await startServer();
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-repo-ui-'));
  try {
    const run = gitInit(repo);
    fs.writeFileSync(path.join(repo, 'tracked.txt'), 'one\n');
    run(['add', 'tracked.txt']);
    run(['commit', '-q', '-m', 'initial']);
    fs.writeFileSync(path.join(repo, 'tracked.txt'), 'one\ntwo\n');
    fs.writeFileSync(path.join(repo, 'untracked.txt'), 'new\n');

    const sess = await post(srv.baseURL, '/api/sessions', { path: repo, cmd: 'cat' });
    expect(sess.status).toBe(201);

    await openDiffDrawer(page, srv);

    const tracked = page.locator('[data-testid="diff-file-tracked.txt"]');
    const untracked = page.locator('[data-testid="diff-file-untracked.txt"]');
    await expect(tracked).toBeVisible({ timeout: 8000 });
    await expect(untracked).toBeVisible();
    await expect(tracked).toHaveAttribute('data-staged', 'false');
    await expect(untracked).toHaveAttribute('data-untracked', 'true');
    await expect(page.locator('[data-testid="diff-body"]').first()).toContainText('+two');

    await page.locator('[data-testid="diff-toggle-tracked.txt"]').click();
    await expect(page.locator('[data-testid="diff-group-staged"] [data-testid="diff-file-tracked.txt"]')).toHaveCount(1, { timeout: 8000 });
    await expect(page.locator('[data-testid="diff-file-tracked.txt"]')).toHaveAttribute('data-staged', 'true');

    const commitBtn = page.locator('[data-testid="diff-commit"]');
    await expect(commitBtn).toBeDisabled();
    await page.locator('[data-testid="diff-message"]').fill('add two via ui');
    await expect(commitBtn).toBeEnabled();
    await commitBtn.click();

    await expect(page.locator('[data-testid="diff-toast"]')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('[data-testid="diff-file-tracked.txt"]')).toHaveCount(0, { timeout: 8000 });

    const subject = execFileSync('git', ['-C', repo, 'log', '-1', '--pretty=%s'], { encoding: 'utf8' }).trim();
    expect(subject).toBe('add two via ui');
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    await srv.stop();
  }
});

test('git-diff drawer: a non-repo session shows the clean "not a git repo" state', async ({ page }) => {
  const srv = await startServer();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-norepo-ui-'));
  try {
    const sess = await post(srv.baseURL, '/api/sessions', { path: dir, cmd: 'cat' });
    expect(sess.status).toBe(201);
    await openDiffDrawer(page, srv);
    await expect(page.locator('[data-testid="diff-not-repo"]')).toBeVisible({ timeout: 8000 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    await srv.stop();
  }
});
