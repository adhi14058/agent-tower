// Plan 4 Gallery UI (§7.6 + §7.7). Drives the REAL React build in chromium against the
// real server (cat PTYs). Fixture-based: fixture artifacts are dropped on disk + POSTed
// (never the live skill); thumbnails are disabled by the harness default so the grid shows
// type-badge cards (the degrade path). Covers: the thumbnail grid, facet filtering, title
// search, recency sort + toggle, the shared overlay drawer (the SAME single drawer reused
// by the gallery AND the feature Artifacts tab), a NON-HTML (md) artifact rendered in the
// drawer (closing the Phase-3 non-html defer), open-in-session jump, and §16 title escaping.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { startServer, REPO_ROOT } = require('../helpers/server');
const { execFileSync } = require('child_process');

const CWD = process.cwd();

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
function seedFile(vaultDir, id, slug, name, content, mtime) {
  const dir = path.join(vaultDir, 'sessions', id, 'artifacts', slug);
  fs.mkdirSync(dir, { recursive: true });
  const abs = path.join(dir, name);
  fs.writeFileSync(abs, content);
  if (mtime) fs.utimesSync(abs, mtime, mtime); // deterministic `created` for recency sort
  return dir;
}
async function openGallery(page, srv) {
  await page.goto(srv.baseURL);
  await page.waitForSelector('[data-testid="app-shell"]');
  await page.locator('[data-testid="rail-global-gallery"]').click();
  await page.waitForSelector('[data-testid="gallery-page"]', { timeout: 8000 });
}

test('gallery: grid lists all artifacts; facet + search filter the grid', async ({ page }) => {
  const srv = await startServer();
  try {
    const s1 = await newSession(srv.baseURL, { feature: 'Auth' });
    const s2 = await newSession(srv.baseURL, { feature: 'Billing' });
    seedFile(srv.vaultDir, s1.id, 'alpha', 'index.html', '<h1>alpha</h1>');
    seedFile(srv.vaultDir, s2.id, 'bravo', 'note.md', '# bravo');
    await post(srv.baseURL, '/api/artifacts', { session: s1.id, slug: 'alpha', title: 'Alpha Page' });
    await post(srv.baseURL, '/api/artifacts', { session: s2.id, slug: 'bravo', entry: 'note.md', title: 'Bravo Doc' });

    await openGallery(page, srv);

    // Both artifacts in the grid.
    await expect(page.locator(`[data-testid="gallery-card-${s1.id}/alpha"]`)).toBeVisible({ timeout: 8000 });
    await expect(page.locator(`[data-testid="gallery-card-${s2.id}/bravo"]`)).toBeVisible();

    // Facet: filter by s1's feature → only s1's card remains. Count attribute matches.
    const featFacet = page.locator(`[data-testid="gallery-facet-feature-${s1.feature}"]`);
    await expect(featFacet).toHaveAttribute('data-count', '1');
    await featFacet.click();
    await expect(page.locator(`[data-testid="gallery-card-${s1.id}/alpha"]`)).toBeVisible();
    await expect(page.locator(`[data-testid="gallery-card-${s2.id}/bravo"]`)).toHaveCount(0);
    await featFacet.click(); // toggle off

    // Type facet: md count is 1.
    await expect(page.locator('[data-testid="gallery-facet-type-md"]')).toHaveAttribute('data-count', '1');

    // Search by title → only the matching card.
    await page.locator('[data-testid="gallery-search"]').fill('Bravo');
    await expect(page.locator(`[data-testid="gallery-card-${s2.id}/bravo"]`)).toBeVisible();
    await expect(page.locator(`[data-testid="gallery-card-${s1.id}/alpha"]`)).toHaveCount(0);
  } finally { await srv.stop(); }
});

test('gallery: recency sort orders newest-first and the toggle reverses it', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedFile(srv.vaultDir, s.id, 'older', 'index.html', '<h1>old</h1>', new Date('2020-01-01T00:00:00Z'));
    seedFile(srv.vaultDir, s.id, 'newer', 'index.html', '<h1>new</h1>', new Date('2024-01-01T00:00:00Z'));
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'older', title: 'Older' });
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'newer', title: 'Newer' });

    await openGallery(page, srv);
    await expect(page.locator('[data-testid^="gallery-card-"]')).toHaveCount(2);

    const order = async () => page.locator('[data-testid^="gallery-card-"]').evaluateAll(
      (els) => els.map((e) => e.getAttribute('data-testid')));
    // Default: newest first.
    expect(await order()).toEqual([`gallery-card-${s.id}/newer`, `gallery-card-${s.id}/older`]);
    // Toggle → oldest first.
    await page.locator('[data-testid="gallery-sort"]').click();
    await expect(page.locator('[data-testid="gallery-sort"]')).toHaveAttribute('data-order', 'asc');
    expect(await order()).toEqual([`gallery-card-${s.id}/older`, `gallery-card-${s.id}/newer`]);
  } finally { await srv.stop(); }
});

test('gallery: clicking a card opens the drawer (shared viewer); md renders; open-in-session jumps', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedFile(srv.vaultDir, s.id, 'doc', 'note.md', '# Heading\n\nbody text');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'doc', entry: 'note.md', title: 'My Doc' });

    await openGallery(page, srv);
    // Missing-thumb card shows the TYPE BADGE (degrade — thumbnails disabled).
    await expect(page.locator(`[data-testid="gallery-badge-${s.id}/doc"]`)).toBeVisible({ timeout: 8000 });

    // Click → the shared drawer opens and renders the md via the shared <ArtifactViewer>.
    // Scope to the drawer panel — the always-mounted per-session panel renders the same
    // artifact inline (active session), so a bare selector would match two viewers.
    await page.locator(`[data-testid="gallery-card-${s.id}/doc"]`).click();
    await expect(page.locator('[data-testid="artifact-drawer"]')).toHaveCount(1);
    const panel = page.locator('[data-testid="artifact-drawer-panel"]');
    await expect(panel.locator('[data-testid="artifact-viewer"]')).toBeVisible();
    await expect(panel.locator('[data-testid="artifact-md"]')).toContainText('Heading');

    // open in session ↗ → drawer closes + the gallery overlay closes (session activated).
    await page.locator('[data-testid="artifact-drawer-jump"]').click();
    await expect(page.locator('[data-testid="artifact-drawer"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="global-gallery"]')).toHaveCount(0);
    await expect(page.locator(`[data-testid="terminal-${s.id}"]`)).toHaveCSS('visibility', 'visible');
  } finally { await srv.stop(); }
});

test('gallery: the drawer is the SAME single instance reused by the feature Artifacts tab (§7.7)', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedFile(srv.vaultDir, s.id, 'demo', 'index.html', '<h1>shared</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'demo', title: 'Shared' });

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');

    // (1) open from the feature board's Artifacts tab (tree is visible at boot, before the
    // gallery overlay would cover it).
    await page.locator('[data-testid="tree-open-board"]').click();
    await expect(page.locator('[data-testid="feature-board"]')).toBeVisible();
    await page.locator('[data-testid="board-tab-artifacts"]').click();
    await page.locator('[data-testid="board-artifact-pill-demo"]').click();
    await expect(page.locator('[data-testid="artifact-drawer"]')).toHaveCount(1);
    const frame = page.locator('[data-testid="artifact-drawer-panel"]').frameLocator('[data-testid="artifact-iframe"]');
    await expect(frame.locator('h1')).toContainText('shared', { timeout: 8000 });
    await page.locator('[data-testid="artifact-drawer-close"]').click();
    await expect(page.locator('[data-testid="artifact-drawer"]')).toHaveCount(0);

    // (2) open from the gallery → the SAME single drawer instance (count stays 1, never 2).
    await page.locator('[data-testid="rail-global-gallery"]').click();
    await page.waitForSelector('[data-testid="gallery-page"]', { timeout: 8000 });
    await page.locator(`[data-testid="gallery-card-${s.id}/demo"]`).click();
    await expect(page.locator('[data-testid="artifact-drawer"]')).toHaveCount(1);
  } finally { await srv.stop(); }
});

test('gallery: an LLM-derived title is escaped — no script execution (§16)', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedFile(srv.vaultDir, s.id, 'xss', 'index.html', '<h1>x</h1>');
    await post(srv.baseURL, '/api/artifacts', {
      session: s.id, slug: 'xss', title: '<img src=x onerror="window.__pwned=1">',
    });

    await openGallery(page, srv);
    const card = page.locator(`[data-testid="gallery-card-${s.id}/xss"]`);
    await expect(card).toBeVisible({ timeout: 8000 });
    // The title is a React text node — shown literally, never an <img> that fires.
    await expect(card).toContainText('onerror');
    await expect(card.locator('img[src="x"]')).toHaveCount(0);
    expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
  } finally { await srv.stop(); }
});

// Task 4 (v5 artifacts-v2): the fullscreen home — the drawer's ⤢ expand toggle widens the
// panel to the full window (w-screen), not the old 92vw.
test('gallery: drawer ⤢ expands to full-window (w-screen)', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedFile(srv.vaultDir, s.id, 'g', 'index.html', '<h1>g</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'g' });
    await openGallery(page, srv);
    await page.locator(`[data-testid="gallery-card-${s.id}/g"]`).click(); // opens the shared drawer
    const panel = page.getByTestId('artifact-drawer-panel');
    await expect(panel).toHaveAttribute('data-expanded', 'false');
    await page.getByTestId('artifact-drawer-expand').click();
    await expect(panel).toHaveAttribute('data-expanded', 'true');
    // Poll the box so the 150ms transition-[width] animation settles before asserting.
    await expect.poll(async () => {
      const b = await panel.boundingBox();
      return b ? b.width : 0;
    }).toBeGreaterThan(page.viewportSize().width * 0.98); // ~full window
  } finally { await srv.stop(); }
});

// Sharing (#18): the ⌘K "link artifact" action references an artifact into the ACTIVE
// session (it becomes borrowed there). The query param does not drive activeId, so the
// borrower is activated explicitly (rail feature → tree row) before opening the palette.
const crypto = require('crypto');
const aidFor = (createdBy, slug) =>
  crypto.createHash('sha1').update(`${createdBy}:${slug}`).digest('hex').slice(0, 12);

test('palette: "link artifact" references the artifact into the active session', async ({ page }) => {
  const srv = await startServer();
  try {
    const a = await newSession(srv.baseURL, { feature: 'Auth' });
    const b = await newSession(srv.baseURL, { feature: 'Billing' });
    seedFile(srv.vaultDir, a.id, 'chart', 'index.html', '<h1>chart</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: a.id, slug: 'chart' });
    const aid = aidFor(a.id, 'chart');

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="app-shell"]');
    // Make session b the ACTIVE one (boot may activate a's feature).
    await page.locator(`[data-testid="rail-feature-${b.feature}"]`).click();
    await page.waitForSelector(`[data-testid="tree-session-${b.id}"]`, { timeout: 8000 });
    await page.locator(`[data-testid="tree-session-${b.id}"]`).click();

    await page.keyboard.press('Meta+k');
    await page.waitForSelector('[data-testid="command-palette"]', { timeout: 5000 });
    await page.getByTestId('command-palette-input').fill('chart');
    await page.getByText(/🔗 chart/).click();

    // Now it's borrowed in B.
    await expect.poll(async () => {
      const list = await (await fetch(`${srv.baseURL}/api/artifacts?session=${b.id}`)).json();
      const hit = list.artifacts.find((x) => x.id === aid);
      return hit ? hit.borrowed : null;
    }).toBe(true);
  } finally { await srv.stop(); }
});
