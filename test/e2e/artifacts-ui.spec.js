// Plan 3 Artifacts UI (Task 5). Drives the REAL React build in chromium against the
// REAL server.js (cat PTYs). Fixture-based: a fixture artifact is dropped on disk +
// POSTed (never the live skill). Asserts: the file switcher lists the artifact, the
// 2px-bordered light iframe loads its content, switching artifacts swaps the iframe,
// a second POSTed artifact AUTO-OPENS via the {type:'artifact'} WS frame (with the
// transient "auto-opened" indicator), and a broadcast for a DIFFERENT session is
// ignored.
//
// CONVENTION: build once in beforeAll; the real artifact skill is never invoked.
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer, REPO_ROOT } = require('../helpers/server');

const CWD = process.cwd();
const ACCENT = 'rgb(98, 168, 234)'; // --accent = #62a8ea (Slate)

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
async function newSession(baseURL, extra) {
  const r = await post(baseURL, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) });
  expect(r.status).toBe(201);
  return r.json;
}
const artifactsDir = (srv, s) =>
  path.join(srv.vaultDir, 'sessions', s.id, 'artifacts');

function seedArtifact(srv, s, slug, html) {
  const dir = path.join(artifactsDir(srv, s), slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), html);
}

// Seed an arbitrary staging entry (slug/<name>) on disk (same body as artifacts-v2.spec.js).
function seedStaging(vaultDir, id, slug, name, content = '<h1>fixture</h1>') {
  const dir = path.join(vaultDir, 'sessions', id, 'artifacts', slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), content);
  return dir;
}

// Open the app, wait for the seeded session to be the active one, click Artifacts.
async function openArtifactsTab(page, srv, s) {
  await page.goto(srv.baseURL);
  await page.waitForSelector('[data-testid="app-shell"]');
  // The session's project is in /api/projects (the real .claude scan includes CWD),
  // so boot activates it and shows the tree. Activate explicitly to be deterministic.
  await page.waitForSelector(`[data-testid="tree-session-${s.id}"]`, { timeout: 8000 });
  await page.locator(`[data-testid="tree-session-${s.id}"]`).click();
  await page.locator('[data-testid="tab-artifacts"]').click();
  await page.waitForSelector('[data-testid="artifacts-tab"]', { timeout: 8000 });
}

test('artifacts tab: switcher lists, iframe loads (2px border), switching swaps the iframe', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedArtifact(srv, s, 'demo', '<h1>fixture-one</h1>');
    seedArtifact(srv, s, 'beta', '<h1>fixture-two</h1>');
    await post(srv.baseURL, '/api/artifacts', { project: s.project, feature: s.feature, session: s.id, slug: 'demo', title: 'Demo One' });
    await post(srv.baseURL, '/api/artifacts', { project: s.project, feature: s.feature, session: s.id, slug: 'beta', title: 'Beta Two' });

    await openArtifactsTab(page, srv, s);

    // The switcher lists both artifacts by title.
    await expect(page.locator('[data-testid="artifacts-pills"]')).toContainText('Demo One', { timeout: 8000 });
    await expect(page.locator('[data-testid="artifacts-pills"]')).toContainText('Beta Two');

    // The iframe is present and framed with a 2px solid border (Appendix A).
    const iframe = page.locator('[data-testid="artifact-iframe"]');
    await expect(iframe).toBeVisible({ timeout: 8000 });
    await expect(iframe).toHaveCSS('border-top-width', '2px');
    await expect(iframe).toHaveCSS('border-top-style', 'solid');

    // Select 'demo' explicitly → its body (served text/html) renders in the iframe.
    await page.locator('[data-testid="artifact-pill-demo"]').click();
    await expect(page.locator('[data-testid="artifact-pill-demo"]')).toHaveAttribute('data-selected', 'true');
    const frame1 = page.frameLocator('[data-testid="artifact-iframe"]');
    await expect(frame1.locator('h1')).toContainText('fixture-one', { timeout: 8000 });

    // Switch to 'beta' → the iframe swaps to its body.
    await page.locator('[data-testid="artifact-pill-beta"]').click();
    await expect(page.locator('[data-testid="artifact-pill-beta"]')).toHaveAttribute('data-selected', 'true');
    const frame2 = page.frameLocator('[data-testid="artifact-iframe"]');
    await expect(frame2.locator('h1')).toContainText('fixture-two', { timeout: 8000 });
  } finally { await srv.stop(); }
});

test('artifacts tab: a second POSTed artifact auto-opens via the {type:artifact} WS frame', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedArtifact(srv, s, 'demo', '<h1>fixture-one</h1>');
    await post(srv.baseURL, '/api/artifacts', { project: s.project, feature: s.feature, session: s.id, slug: 'demo', title: 'Demo One' });

    await openArtifactsTab(page, srv, s);
    await expect(page.locator('[data-testid="artifact-iframe"]')).toBeVisible({ timeout: 8000 });

    // With the tab open, POST a NEW artifact for this session → it auto-opens.
    seedArtifact(srv, s, 'live', '<h1>fixture-live</h1>');
    await post(srv.baseURL, '/api/artifacts', { project: s.project, feature: s.feature, session: s.id, slug: 'live', title: 'Live Three' });

    // (a) the switcher gains the new artifact.
    await expect(page.locator('[data-testid="artifact-pill-live"]')).toBeVisible({ timeout: 8000 });
    // (b) the iframe auto-switches to the new artifact.
    await expect(page.locator('[data-testid="artifact-pill-live"]')).toHaveAttribute('data-selected', 'true', { timeout: 8000 });
    const frame = page.frameLocator('[data-testid="artifact-iframe"]');
    await expect(frame.locator('h1')).toContainText('fixture-live', { timeout: 8000 });
    // (c) the "auto-opened" indicator appears (then fades — we assert it appeared).
    const badge = page.locator('[data-testid="artifacts-autoopened"]');
    await expect(badge).toBeVisible({ timeout: 8000 });
    await expect(badge).toHaveCSS('color', ACCENT);
    // It fades after ~3s (opacity → 0) without crashing.
    await expect.poll(async () => badge.evaluate((el) => Number(getComputedStyle(el).opacity)).catch(() => 0),
      { timeout: 6000 }).toBeLessThan(0.2);
  } finally { await srv.stop(); }
});

test('artifacts tab: a broadcast for a DIFFERENT session does not change this tab', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const other = await newSession(srv.baseURL, { feature: 'Auth' });
    seedArtifact(srv, s, 'demo', '<h1>fixture-one</h1>');
    await post(srv.baseURL, '/api/artifacts', { project: s.project, feature: s.feature, session: s.id, slug: 'demo', title: 'Demo One' });

    await openArtifactsTab(page, srv, s);
    const frame = page.frameLocator('[data-testid="artifact-iframe"]');
    await expect(frame.locator('h1')).toContainText('fixture-one', { timeout: 8000 });

    // POST an artifact for the OTHER session → this tab's iframe must NOT change.
    seedArtifact(srv, other, 'elsewhere', '<h1>fixture-elsewhere</h1>');
    await post(srv.baseURL, '/api/artifacts', { project: other.project, feature: other.feature, session: other.id, slug: 'elsewhere', title: 'Elsewhere' });

    // Give the broadcast time to (not) act, then assert the iframe is still demo.
    await page.waitForTimeout(500);
    await expect(page.locator('[data-testid="artifact-pill-demo"]')).toHaveAttribute('data-selected', 'true');
    await expect(page.locator('[data-testid="artifact-pill-elsewhere"]')).toHaveCount(0);
    await expect(frame.locator('h1')).toContainText('fixture-one');
    await expect(page.locator('[data-testid="artifacts-autoopened"]')).toHaveCount(0);
  } finally { await srv.stop(); }
});

// Plan 4: the vault index now recognizes any supported entry (dir-scan + entry-pick), so
// a non-html artifact lists + renders inline in the per-session tab by type. (The gallery
// drawer end-to-end is in gallery.spec.js; this proves the per-session pill viewer too.)
test('artifacts tab: a non-html (.md) artifact lists + renders inline by type (multi-type)', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const dir = path.join(artifactsDir(srv, s), 'doc');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'note.md'), '# Heading\n\nbody text');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'doc', entry: 'note.md', title: 'Doc' });

    await openArtifactsTab(page, srv, s);
    await expect(page.locator('[data-testid="artifact-pill-doc"]')).toBeVisible({ timeout: 8000 });
    await page.locator('[data-testid="artifact-pill-doc"]').click();
    // Rendered inline as markdown (a React text node, never an iframe).
    await expect(page.locator('[data-testid="artifact-md"]')).toContainText('Heading', { timeout: 8000 });
    await expect(page.locator('[data-testid="artifact-mode"]')).toHaveText('md');
  } finally { await srv.stop(); }
});

// Task 1: the shared sanitized renderer (markdown-it + DOMPurify) replaces the hand-rolled
// markdown. A GFM pipe table renders a real <table> (the hand-rolled renderer can't).
test('artifacts tab: md renders via markdown-it (a GFM table becomes a <table>)', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    // seed + register an md artifact containing a pipe table
    seedStaging(srv.vaultDir, s.id, 'tbl', 'note.md', '| a | b |\n|---|---|\n| 1 | 2 |\n');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'tbl', entry: 'note.md' });
    await page.goto(`${srv.baseURL}/?session=${s.id}`);
    await openArtifactsTab(page, srv, s);            // existing helper in this spec
    await page.getByTestId('artifact-md').waitFor();
    await expect(page.locator('[data-testid="artifact-md"] table')).toBeVisible();
    await expect(page.locator('[data-testid="artifact-md"] td')).toContainText(['1', '2']);
  } finally { await srv.stop(); }
});

// Task 3: the ⧉ "open in main" toolbar control mounts the artifact in the main pane as an
// overlay over the live terminal — which stays in the DOM (hidden, not disposed), so the
// attach-once replay invariant is preserved.
test('artifacts tab: ⧉ opens the artifact in the main pane over the (still-mounted) terminal', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedStaging(srv.vaultDir, s.id, 'rep', 'index.html', '<h1>main-pane</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'rep' });
    await page.goto(`${srv.baseURL}/?session=${s.id}`);
    await openArtifactsTab(page, srv, s);
    await page.getByTestId('viewer-main').click();
    await expect(page.getByTestId('main-artifact-overlay')).toBeVisible();
    // the terminal node is still in the DOM (hidden, not disposed)
    await expect(page.locator(`[data-testid="terminal-${s.id}"]`)).toHaveCount(1);
    await page.getByTestId('main-close').click();
    await expect(page.getByTestId('main-artifact-overlay')).toHaveCount(0);
  } finally { await srv.stop(); }
});

// Sharing (#18): a borrowed artifact (referenced into another session) shows a dashed
// "↗ from <creator>" pill in the borrower's Artifacts tab.
const crypto = require('crypto');
const aidFor = (createdBy, slug) =>
  crypto.createHash('sha1').update(`${createdBy}:${slug}`).digest('hex').slice(0, 12);

test('artifacts tab: a borrowed artifact shows a dashed "↗ from <creator>" pill', async ({ page }) => {
  const srv = await startServer();
  try {
    const a = await newSession(srv.baseURL, { feature: 'Auth' });
    const b = await newSession(srv.baseURL, { feature: 'Billing' });
    seedStaging(srv.vaultDir, a.id, 'chart', 'index.html', '<h1>chart</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: a.id, slug: 'chart' });
    const aid = aidFor(a.id, 'chart');
    await post(srv.baseURL, `/api/artifacts/${aid}/ref`, { session: b.id });

    // Boot activates session a's feature (Auth); select b's feature so b's tree row shows.
    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');
    await page.locator(`[data-testid="rail-feature-${b.feature}"]`).click();
    await page.waitForSelector(`[data-testid="tree-session-${b.id}"]`, { timeout: 8000 });
    await page.locator(`[data-testid="tree-session-${b.id}"]`).click();
    await page.locator('[data-testid="tab-artifacts"]').click();
    await page.waitForSelector('[data-testid="artifacts-tab"]', { timeout: 8000 });
    await expect(page.getByTestId('pill-borrowed')).toContainText('↗ from');
  } finally { await srv.stop(); }
});

test('§4b: a multi-file HTML artifact loads co-located + root-relative CSS in the preview iframe', async ({ page }) => {
  // Own the vault so it survives the first server's stop() (createdVault stays false), then
  // restart against the same dir to prove the preview works on a cold rehydrate too.
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tower-multi-'));
  const srv = await startServer({ cmd: 'cat', vaultDir });
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    // A bundle whose index.html references (a) a RELATIVE sheet, (b) a ROOT-relative sheet
    // (the §4b bug: `/root.css` otherwise hits the SERVER root → 404), and (c) a nested
    // asset. The relative sheet sets the <h1> color; the root-relative sheet sets the body
    // background — both must apply for the fix to be proven.
    const dir = path.join(artifactsDir(srv, s), 'multi');
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'),
      '<!doctype html><html><head>'
      + '<link rel="stylesheet" href="style.css">'
      + '<link rel="stylesheet" href="/root.css">'
      + '</head><body><h1>multi-styled</h1><img src="assets/x.svg"></body></html>');
    fs.writeFileSync(path.join(dir, 'style.css'), 'h1{color:rgb(10,20,30)}');
    fs.writeFileSync(path.join(dir, 'root.css'), 'body{background-color:rgb(40,50,60)}');
    fs.writeFileSync(path.join(dir, 'assets', 'x.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'multi', title: 'Multi', entry: 'index.html' });

    // Restart against the SAME vault so we prove the preview after a cold rehydrate too.
    await srv.stop();
    const srv2 = await startServer({ cmd: 'cat', vaultDir });
    try {
      await openArtifactsTab(page, srv2, s);
      const iframe = page.locator('[data-testid="artifact-iframe"]');
      await expect(iframe).toBeVisible({ timeout: 8000 });
      const frame = page.frameLocator('[data-testid="artifact-iframe"]');
      await expect(frame.locator('h1')).toContainText('multi-styled', { timeout: 8000 });
      // (a) the RELATIVE sheet applied (h1 color)
      await expect(frame.locator('h1')).toHaveCSS('color', 'rgb(10, 20, 30)', { timeout: 8000 });
      // (b) the ROOT-relative sheet applied (body background) — the §4b leading-slash rewrite
      await expect(frame.locator('body')).toHaveCSS('background-color', 'rgb(40, 50, 60)', { timeout: 8000 });
    } finally { await srv2.stop(); }
  } finally {
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }
});
