const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');
const CWD = process.cwd();
test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

async function newSession(baseURL) {
  const r = await fetch(`${baseURL}/api/sessions`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: CWD, cmd: 'cat' }) });
  return r.json();
}
async function postPrompt(baseURL, id) {
  return fetch(`${baseURL}/api/sessions/${id}/prompt`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
}
async function postStatus(baseURL, id, body) {
  return fetch(`${baseURL}/api/sessions/${id}/status`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

// Drives the status SEAMS directly (the SERVER + UI mapping under the six-state model,
// §2a) — not the hook trigger. A fresh cat session is `new`; the first /prompt
// (UserPromptSubmit) is the SOLE entry into `working`; Stop derives `needs-you`.
// The `--status-*` palette is P15's; STATUS_VAR falls back to the nearest semantic token
// (new→--ok, working/needs-you→--warn) so the dot color is still asserted concretely.
test('new → working (amber pulse) → needs-you, driven by the status seams', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="session-dot-${s.id}"]`);
    const dot = page.locator(`[data-testid="session-dot-${s.id}"]`);

    // spawn → new (live, never-submitted). Fallback token --ok (green).
    await expect(dot).toHaveAttribute('data-status', 'new');
    await expect(dot).toHaveCSS('background-color', 'rgb(108, 193, 143)'); // --ok #6cc18f (Slate)

    // first UserPromptSubmit → working (amber, pulsing — the only state that pulses + the
    // only path into working).
    await postPrompt(srv.baseURL, s.id);
    await expect(dot).toHaveAttribute('data-status', 'working');
    await expect(dot).toHaveCSS('background-color', 'rgb(224, 177, 92)'); // --warn #e0b15c (Slate)
    await expect(dot).toHaveClass(/animate-pulse/);

    // Stop → needs-you (your turn). Same amber tone, but no pulse (visual diff from working).
    await postStatus(srv.baseURL, s.id, { source: 'stop' });
    await expect(dot).toHaveAttribute('data-status', 'needs-you');
    await expect(dot).toHaveCSS('background-color', 'rgb(224, 177, 92)'); // --warn (needs-you)
    await expect(dot).not.toHaveClass(/animate-pulse/);
  } finally { await srv.stop(); }
});
