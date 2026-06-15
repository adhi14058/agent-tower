// Projects overview — master-detail (feature-first, spec §10.1 / §8). Left: the repo
// list; right: Overview · Memory · Artifacts. Plus the §20 "+ session" entry points:
// reassign a Fleet session (moveSession→fid) and adopt a raw transcript. Drives the
// REAL React build against the real server.js (cat PTYs); artifacts/transcripts are
// fixtures, never the live skill/claude.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');

const CWD = process.cwd();
test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

async function post(baseURL, p, body) {
  const res = await fetch(`${baseURL}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function newSession(baseURL, extra = {}) {
  const r = await post(baseURL, '/api/sessions', { path: CWD, cmd: 'cat', ...extra });
  expect(r.status).toBe(201);
  return r.json;
}
function seedArtifact(srv, sessionId, slug, html) {
  const dir = path.join(srv.vaultDir, 'sessions', sessionId, 'artifacts', slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), html);
}

test('master-detail: repo list → detail tabs; a fixture artifact renders in Artifacts', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    seedArtifact(srv, s.id, 'demo', '<h1>fixture-proj</h1>');
    await post(srv.baseURL, '/api/artifacts', { project: s.project, feature: s.feature, session: s.id, slug: 'demo', title: 'Demo One' });

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');
    await page.locator('[data-testid="rail-global-projects"]').click();
    await expect(page.locator('[data-testid="projects-page"]')).toBeVisible();

    // Select the repo → its detail (Overview default) lists the session.
    await page.locator(`[data-testid="project-row-${s.project}"]`).click();
    await expect(page.locator('[data-testid="projdetail-overview"]')).toBeVisible();
    await expect(page.locator(`[data-testid="projdetail-session-${s.id}"]`)).toBeVisible();

    // Artifacts tab → the artifact CARD (§4d: shared <ArtifactCard> grid) opens the shared
    // overlay drawer (Plan 4: one <ArtifactViewer> reused everywhere) rather than inline.
    await page.locator('[data-testid="projdetail-tab-artifacts"]').click();
    await page.locator('[data-testid="projdetail-artifact-grid"] [data-testid^="gallery-card-"]').first().click();
    await expect(page.locator('[data-testid="artifact-drawer"]')).toHaveCount(1);
    // Scope to the drawer panel — the always-mounted per-session panel also has an iframe.
    const frame = page.locator('[data-testid="artifact-drawer-panel"]').frameLocator('[data-testid="artifact-iframe"]');
    await expect(frame.locator('h1')).toContainText('fixture-proj', { timeout: 8000 });
  } finally { await srv.stop(); }
});

// NOTE (Wave 3): the old "+ session → reassign" and "+ session → adopt" tests that
// drove the removed projdetail-add/projdetail-reassign/projdetail-adopt menu were
// deleted. The P10 projects-page redesign replaced that dropdown with a single
// "+ session" spawn button + a row context menu. Their coverage was ported:
//   - reassign  → test/e2e/move-session.spec.js (move a session to another feature)
//   - adopt     → test/e2e/projects.spec.js ("context menu Adopt transcript...")
