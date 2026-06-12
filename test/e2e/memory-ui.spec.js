// Plan 2 UI — the per-session Memory tab (Task 10). Drives the REAL React build in
// chromium against the REAL server.js (deterministic `cat` PTY). Seeds notes via
// POST /api/memory at session + project scope, opens the session, switches to the
// Memory tab, and asserts the layered broad-on-top render (project layer above the
// session layer), a freshness stamp per layer, and a LIVE update driven by a
// `memory` WS frame when a new note is posted mid-test.
//
// CONVENTION: build once in beforeAll; no LLM/graphify — pure REST + browser.
const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'feature-first frontend rewrite — Plan 3'));
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');

const CWD = process.cwd();

test.beforeAll(() => {
  execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' });
});

async function newSession(baseURL, extra = {}) {
  const res = await fetch(`${baseURL}/api/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: CWD, cmd: 'cat', ...extra }),
  });
  expect(res.status).toBe(201);
  return res.json();
}

async function postMemory(baseURL, body) {
  const res = await fetch(`${baseURL}/api/memory`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
  return res.json();
}

test('memory tab: layered broad-on-top render, freshness stamps, live WS update', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);

    // Seed one SESSION-scope note and one PROJECT-scope note before the UI opens.
    await postMemory(srv.baseURL, {
      sessionId: s.id, scope: 'session',
      text: 'Auth tokens rotate every 15m; cache the refresh in this session.',
    });
    await postMemory(srv.baseURL, {
      sessionId: s.id, scope: 'project',
      text: 'We standardized on UTC everywhere across the whole project.',
    });

    await page.goto(srv.baseURL);
    // Wait for the session's terminal to attach (so `memory` broadcasts reach us).
    await page.waitForSelector(`[data-testid="terminal-${s.id}"] .xterm`, { state: 'visible' });
    await expect.poll(async () => {
      const sent = await page.evaluate(() => window.__fleetSent || []);
      return sent.filter((t) => t === 'attach').length;
    }, { timeout: 8000 }).toBeGreaterThanOrEqual(1);

    // Open the Memory tab in the right panel.
    await page.locator('[data-testid="tab-memory"]').click();
    await page.waitForSelector('[data-testid="memory-tab"]');

    // All four comment-style scope labels render.
    for (const scope of ['preferences', 'project', 'feature', 'session']) {
      await expect(page.locator(`[data-testid="memory-label-${scope}"]`)).toHaveText(`# ${scope}`);
    }

    // The session note renders (session layer expanded by default).
    await expect(page.locator('[data-testid="memory-layer-session"]')).toContainText('Auth tokens rotate every 15m', { timeout: 8000 });

    // Expand the project layer; its note renders.
    await page.locator('[data-testid="memory-layer-project"] button').first().click();
    await expect(page.locator('[data-testid="memory-layer-project"]')).toContainText('standardized on UTC', { timeout: 8000 });

    // BROAD-ON-TOP ordering: the project layer's DOM position is above the session layer.
    const projectBox = await page.locator('[data-testid="memory-layer-project"]').boundingBox();
    const sessionBox = await page.locator('[data-testid="memory-layer-session"]').boundingBox();
    expect(projectBox.y).toBeLessThan(sessionBox.y);

    // Freshness stamp present on the session layer (`as of … · N notes`).
    const stamp = page.locator('[data-testid="memory-stamp-session"]');
    await expect(stamp).toContainText('as of');
    await expect(stamp).toContainText('1 note');

    // Mono font on the section label (Phosphor contract).
    await expect(page.locator('[data-testid="memory-label-session"]'))
      .toHaveCSS('font-family', /JetBrains Mono|ui-monospace|monospace/);

    // LIVE update: post another SESSION note via REST → the session layer's count
    // bumps to 2 WITHOUT a manual reload (WS `memory` frame drives the re-recall).
    await postMemory(srv.baseURL, {
      sessionId: s.id, scope: 'session', text: 'A second live session fact.',
    });
    await expect(page.locator('[data-testid="memory-stamp-session"]')).toContainText('2 notes', { timeout: 8000 });
    await expect(page.locator('[data-testid="memory-layer-session"]')).toContainText('A second live session fact', { timeout: 8000 });
  } finally { await srv.stop(); }
});
