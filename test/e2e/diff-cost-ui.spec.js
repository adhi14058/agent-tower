// Plan 5 Diff + Cost tab UI. Drives the REAL React build in chromium against the
// real server.js. The Diff tab operates a REAL temp git repo wired to a session as
// its cwd; the Cost tab prices a fixture transcript and degrades to "unavailable"
// for a no-usage one. No real Claude run.
const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'feature-first frontend rewrite — Plan 3'));
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');

test.beforeAll(() => {
  execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' });
});

async function post(baseURL, p, body) {
  const res = await fetch(`${baseURL}${p}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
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

// Open the app (the session created BEFORE goto auto-activates as the first session)
// and switch the tabbed panel to a given tab key.
async function openTab(page, srv, key) {
  await page.goto(srv.baseURL);
  await page.waitForSelector('[data-testid="app-shell"]');
  await page.locator(`[data-testid="tab-${key}"]`).click();
  await page.waitForSelector(`[data-testid="panel-${key}"]`, { timeout: 8000 });
}

test('Diff tab: shows unstaged + untracked files, stages one, and commits with a message', async ({ page }) => {
  const srv = await startServer();
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-repo-ui-'));
  try {
    const run = gitInit(repo);
    fs.writeFileSync(path.join(repo, 'tracked.txt'), 'one\n');
    run(['add', 'tracked.txt']);
    run(['commit', '-q', '-m', 'initial']);
    fs.writeFileSync(path.join(repo, 'tracked.txt'), 'one\ntwo\n');
    fs.writeFileSync(path.join(repo, 'untracked.txt'), 'new\n');

    // Wire a session whose cwd is the repo (created before goto → first/active session).
    const sess = await post(srv.baseURL, '/api/sessions', { path: repo, cmd: 'cat' });
    expect(sess.status).toBe(201);

    await openTab(page, srv, 'diff');

    // The modified (unstaged) file and the untracked file render.
    const tracked = page.locator('[data-testid="diff-file-tracked.txt"]');
    const untracked = page.locator('[data-testid="diff-file-untracked.txt"]');
    await expect(tracked).toBeVisible({ timeout: 8000 });
    await expect(untracked).toBeVisible();
    await expect(tracked).toHaveAttribute('data-staged', 'false');
    await expect(untracked).toHaveAttribute('data-untracked', 'true');
    // The unified diff shows the added line.
    await expect(page.locator('[data-testid="diff-body"]').first()).toContainText('+two');

    // Stage tracked.txt → it moves into the # staged group (data-staged flips true).
    await page.locator('[data-testid="diff-toggle-tracked.txt"]').click();
    await expect(page.locator('[data-testid="diff-group-staged"] [data-testid="diff-file-tracked.txt"]'))
      .toHaveCount(1, { timeout: 8000 });
    await expect(page.locator('[data-testid="diff-file-tracked.txt"]')).toHaveAttribute('data-staged', 'true');

    // Commit is enabled once there is a staged file + a message; commit creates a commit.
    const commitBtn = page.locator('[data-testid="diff-commit"]');
    await expect(commitBtn).toBeDisabled(); // no message yet
    await page.locator('[data-testid="diff-message"]').fill('add two via ui');
    await expect(commitBtn).toBeEnabled();
    await commitBtn.click();

    // Success toast + the file list clears (back to just the untracked file).
    await expect(page.locator('[data-testid="diff-toast"]')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('[data-testid="diff-file-tracked.txt"]')).toHaveCount(0, { timeout: 8000 });

    // Assert via git -C in the test that the commit landed with the message.
    const subject = execFileSync('git', ['-C', repo, 'log', '-1', '--pretty=%s'], { encoding: 'utf8' }).trim();
    expect(subject).toBe('add two via ui');
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    await srv.stop();
  }
});

test('Diff tab: a non-repo session shows the clean "not a git repo" state', async ({ page }) => {
  const srv = await startServer();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-norepo-ui-'));
  try {
    const sess = await post(srv.baseURL, '/api/sessions', { path: dir, cmd: 'cat' });
    expect(sess.status).toBe(201);
    await openTab(page, srv, 'diff');
    await expect(page.locator('[data-testid="diff-not-repo"]')).toBeVisible({ timeout: 8000 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    await srv.stop();
  }
});

// Each Cost case gets its own server boot with a single session, so the session
// under test is always the auto-activated first session (this app routes the
// tabbed panel to the active session; switching the active session reliably needs
// a known-discovered project in the rail, which a fresh temp dir may not have yet).
test('Cost tab: shows token usage + computed cost from a fixture transcript', async ({ page }) => {
  const srv = await startServer();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-cost-ui-'));
  try {
    // Usage transcript (summed input 1000, output 500, cacheRead 200, cacheWrite 100,
    // model claude-sonnet-4-0) — mirrors diff-cost.spec.js so the price is known.
    const withUsage = path.join(dir, 'usage.jsonl');
    fs.writeFileSync(withUsage, [
      JSON.stringify({ type: 'assistant', message: { role: 'assistant', model: 'claude-sonnet-4-0', usage: { input_tokens: 600, output_tokens: 300, cache_read_input_tokens: 200, cache_creation_input_tokens: 100 } } }),
      JSON.stringify({ type: 'assistant', message: { role: 'assistant', model: 'claude-sonnet-4-0', usage: { input_tokens: 400, output_tokens: 200 } } }),
    ].join('\n'));

    const sess = await post(srv.baseURL, '/api/sessions', { path: dir, cmd: 'cat' });
    await post(srv.baseURL, `/api/sessions/${sess.json.id}/transcript`, { transcriptId: withUsage });

    await openTab(page, srv, 'cost');

    await expect(page.locator('[data-testid="cost-tab"]')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('[data-testid="cost-model"]')).toHaveText('claude-sonnet-4-0');
    const usage = page.locator('[data-testid="cost-usage"]');
    await expect(usage).toContainText('1,000'); // summed input
    await expect(usage).toContainText('500');   // summed output
    await expect(page.locator('[data-testid="cost-total"]')).toContainText('$');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    await srv.stop();
  }
});

test('Cost tab: a no-usage transcript shows the "unavailable" panel', async ({ page }) => {
  const srv = await startServer();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-cost-ui2-'));
  try {
    const noUsage = path.join(dir, 'nousage.jsonl');
    fs.writeFileSync(noUsage, [
      JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: 'no usage here' } }),
    ].join('\n'));

    const sess = await post(srv.baseURL, '/api/sessions', { path: dir, cmd: 'cat' });
    await post(srv.baseURL, `/api/sessions/${sess.json.id}/transcript`, { transcriptId: noUsage });

    await openTab(page, srv, 'cost');

    await expect(page.locator('[data-testid="cost-unavailable"]')).toBeVisible({ timeout: 8000 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    await srv.stop();
  }
});
