const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'feature-first frontend rewrite — Plan 3'));
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');
const CWD = process.cwd();
test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

async function newSession(baseURL) {
  const r = await fetch(`${baseURL}/api/sessions`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: CWD, cmd: 'cat' }) });
  return r.json();
}
async function postStatus(baseURL, id, body) {
  return fetch(`${baseURL}/api/sessions/${id}/status`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

// NOTE: this drives the status bus directly — it verifies the SERVER + UI mapping,
// not the hook trigger. The naming re-key (D2 Step 1) is guarded by hooks.spec.js
// (see Step 1b), not here (a cat session's transcript yields no name).
test('working → amber pulsing dot; active → green', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="session-dot-${s.id}"]`);
    const dot = page.locator(`[data-testid="session-dot-${s.id}"]`);

    await postStatus(srv.baseURL, s.id, { status: 'working', source: 'user-prompt-submit' });
    await expect(dot).toHaveAttribute('data-status', 'working');
    await expect(dot).toHaveCSS('background-color', 'rgb(217, 180, 91)'); // --warn #d9b45b
    await expect(dot).toHaveClass(/animate-pulse/); // only visual diff from needs-you

    await postStatus(srv.baseURL, s.id, { status: 'active', source: 'stop' });
    await expect(dot).toHaveAttribute('data-status', 'active');
    await expect(dot).toHaveCSS('background-color', 'rgb(74, 222, 128)'); // --accent/--ok
    await expect(dot).not.toHaveClass(/animate-pulse/);
  } finally { await srv.stop(); }
});
