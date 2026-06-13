// Projects overview — master-detail (feature-first, spec §10.1 / §8). Left: the repo
// list; right: Overview · Memory · Artifacts. Plus the §20 "+ session" entry points:
// reassign a Fleet session (moveSession→fid) and adopt a raw transcript. Drives the
// REAL React build against the real server.js (cat PTYs); artifacts/transcripts are
// fixtures, never the live skill/claude.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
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

    // Artifacts tab → the pill opens the shared overlay drawer (Plan 4: one
    // <ArtifactViewer> reused everywhere) rather than rendering inline.
    await page.locator('[data-testid="projdetail-tab-artifacts"]').click();
    await page.locator('[data-testid="projdetail-artifact-pill-demo"]').click();
    await expect(page.locator('[data-testid="artifact-drawer"]')).toHaveCount(1);
    // Scope to the drawer panel — the always-mounted per-session panel also has an iframe.
    const frame = page.locator('[data-testid="artifact-drawer-panel"]').frameLocator('[data-testid="artifact-iframe"]');
    await expect(frame.locator('h1')).toContainText('fixture-proj', { timeout: 8000 });
  } finally { await srv.stop(); }
});

test('+ session → reassign: moves a Fleet session to the chosen feature (fid)', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    const tf = await post(srv.baseURL, '/api/features', { name: 'Target' });
    const fid = tf.json.fid;

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');
    await page.locator('[data-testid="rail-global-projects"]').click();
    await page.locator(`[data-testid="project-row-${s.project}"]`).click();

    await page.locator('[data-testid="projdetail-add"]').click();
    await page.locator('[data-testid="projdetail-reassign"]').click();
    await page.locator(`[data-testid="dialog-option-${s.id}"]`).click();   // which session
    await page.locator(`[data-testid="dialog-option-${fid}"]`).click();    // to which feature

    await expect.poll(async () =>
      (await (await fetch(`${srv.baseURL}/api/sessions`)).json()).find((x) => x.id === s.id).feature
    ).toBe(fid);
  } finally { await srv.stop(); }
});

test('+ session → adopt: lists a raw transcript and adopts it (dormant Fleet session)', async ({ page }) => {
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-home-'));
  const encoded = CWD.replace(/\//g, '-');
  const projDir = path.join(HOME, '.claude', 'projects', encoded);
  fs.mkdirSync(projDir, { recursive: true });
  const tid = path.join(projDir, 'abc-uuid.jsonl');
  // Include `cwd` so listProjects' ~/.claude scan resolves this repo into GET /api/projects
  // (the master-detail repo list is scan-derived; cwdFromTranscript reads this field).
  fs.writeFileSync(tid, JSON.stringify({ type: 'user', cwd: CWD, message: { role: 'user', content: 'fix the bug' } }) + '\n');

  const srv = await startServer({ env: { HOME } });
  try {
    const s = await newSession(srv.baseURL);   // registers the repo (pseg → CWD)
    await post(srv.baseURL, '/api/features', { name: 'Adopted' });

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');
    await page.locator('[data-testid="rail-global-projects"]').click();
    await page.locator(`[data-testid="project-row-${s.project}"]`).click();

    await page.locator('[data-testid="projdetail-add"]').click();
    await page.locator('[data-testid="projdetail-adopt"]').click();
    // pick the (only) transcript, then the pre-created feature.
    await page.locator('[data-testid="dialog-options"] button').first().click();
    await page.locator('[data-testid="dialog-option-Adopted"]').click();

    // A new dormant Fleet session bound to that transcript now exists.
    await expect.poll(async () => {
      const list = await (await fetch(`${srv.baseURL}/api/sessions`)).json();
      const adopted = list.find((x) => x.transcriptId === tid);
      return adopted ? `${adopted.running}:${adopted.feature}` : null;
    }, { timeout: 8000 }).toBe('false:adopted');
  } finally { await srv.stop(); fs.rmSync(HOME, { recursive: true, force: true }); }
});
