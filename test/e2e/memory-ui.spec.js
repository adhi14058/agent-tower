// Plan 3 UI — the per-session Memory tab (spec §10.1, surfacing Plan 2). Drives the
// REAL React build in chromium against the REAL server.js (cat PTY). The flat vault
// memory model is 3 layers broad-on-top: preferences → project → feature (NO session
// scope). The FEATURE layer is the chronological running log. Covers: layered render +
// freshness + live update, the pending-injection indicator (a peer's queued delta),
// and the editable-digest-vs-inv-4 reconciliation (a pinned digest survives a remember).
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');

const CWD = process.cwd();
test.beforeAll(() => { execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' }); });

async function newSession(baseURL, extra = {}) {
  const res = await fetch(`${baseURL}/api/sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: CWD, cmd: 'cat', ...extra }),
  });
  expect(res.status).toBe(201);
  return res.json();
}
async function postMemory(baseURL, body) {
  const res = await fetch(`${baseURL}/api/memory`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
  return res.json();
}

test('memory tab: 3 layers (no session) broad-on-top, freshness stamp, live update', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);

    // Seed a FEATURE-scope note (the running log) and a PROJECT-scope note.
    await postMemory(srv.baseURL, { sessionId: s.id, scope: 'feature', text: 'Auth tokens rotate every 15m; cache the refresh.' });
    await postMemory(srv.baseURL, { sessionId: s.id, scope: 'project', text: 'We standardized on UTC everywhere across the project.' });

    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="terminal-${s.id}"] .xterm`, { state: 'visible' });
    await expect.poll(async () => {
      const sent = await page.evaluate(() => window.__towerSent || []);
      return sent.filter((t) => t === 'attach').length;
    }, { timeout: 8000 }).toBeGreaterThanOrEqual(1);

    await page.locator('[data-testid="tab-memory"]').click();
    await page.waitForSelector('[data-testid="memory-tab"]');

    // Exactly THREE scope labels — preferences/project/feature, NO session.
    for (const scope of ['preferences', 'project', 'feature']) {
      await expect(page.locator(`[data-testid="memory-label-${scope}"]`)).toHaveText(`# ${scope}`);
    }
    await expect(page.locator('[data-testid="memory-layer-session"]')).toHaveCount(0);

    // The feature layer is open by default and shows the running-log note.
    await expect(page.locator('[data-testid="memory-layer-feature"]')).toContainText('Auth tokens rotate every 15m', { timeout: 8000 });

    // Expand the project layer; its note renders.
    await page.locator('[data-testid="memory-layer-project"] button').first().click();
    await expect(page.locator('[data-testid="memory-layer-project"]')).toContainText('standardized on UTC', { timeout: 8000 });

    // Broad-on-top ordering: preferences above project above feature.
    const prefY = (await page.locator('[data-testid="memory-layer-preferences"]').boundingBox()).y;
    const projY = (await page.locator('[data-testid="memory-layer-project"]').boundingBox()).y;
    const featY = (await page.locator('[data-testid="memory-layer-feature"]').boundingBox()).y;
    expect(prefY).toBeLessThan(projY);
    expect(projY).toBeLessThan(featY);

    // Freshness stamp on the feature layer.
    const stamp = page.locator('[data-testid="memory-stamp-feature"]');
    await expect(stamp).toContainText('as of');
    await expect(stamp).toContainText('1 note');

    // Mono section label (Slate contract).
    await expect(page.locator('[data-testid="memory-label-feature"]')).toHaveCSS('font-family', /JetBrains Mono|ui-monospace|monospace/);

    // LIVE update: a second feature note → the layer count bumps WITHOUT a reload
    // (the writer's `memory` WS frame drives the re-fetch of the running log).
    await postMemory(srv.baseURL, { sessionId: s.id, scope: 'feature', text: 'A second live feature fact.' });
    await expect(page.locator('[data-testid="memory-stamp-feature"]')).toContainText('2 notes', { timeout: 8000 });
    await expect(page.locator('[data-testid="memory-layer-feature"]')).toContainText('A second live feature fact', { timeout: 8000 });
  } finally { await srv.stop(); }
});

test('memory tab: a peer’s queued delta flips the pending-injection indicator live', async ({ page }) => {
  const srv = await startServer();
  try {
    const a = await newSession(srv.baseURL, { feature: 'Auth' });
    const b = await newSession(srv.baseURL, { feature: 'Auth' }); // same feature → peers

    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="terminal-${b.id}"] .xterm`, { state: 'attached' });
    // Activate B and open its Memory tab.
    await page.locator(`[data-testid="tree-session-${b.id}"]`).click();
    await page.locator('[data-testid="tab-memory"]').click();
    await page.waitForSelector('[data-testid="memory-tab"]');
    await expect(page.locator('[data-testid="memory-pending"]')).toHaveCount(0);

    // A writes a feature note → B (a peer) gets a queued delta + a `memory` frame
    // with pending:true → B's pending indicator appears live.
    await postMemory(srv.baseURL, { sessionId: a.id, scope: 'feature', text: 'Peer fact for the next turn.' });
    await expect(page.locator('[data-testid="memory-pending"]')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('[data-testid="memory-pending"]')).toContainText('inject next turn');

    // §5.1/§6.3: the menubar pending chip LINKS to the Memory tab. Switch away, click it,
    // and the panel returns to Memory.
    await page.locator('[data-testid="tab-notes"]').click();
    await expect(page.locator('[data-testid="panel-notes"]')).toBeVisible();
    await page.locator('[data-testid="menubar-pending"]').click();
    await expect(page.locator('[data-testid="panel-memory"]')).toBeVisible();
  } finally { await srv.stop(); }
});

test('memory: a PINNED digest survives a subsequent remember (editable-digest vs inv-4)', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' }); // fid 'auth'
    // Edit the feature digest → pin it (the vault editor writes the <!-- pinned --> marker).
    const pinned = '<!-- pinned -->\n# pinned digest\nDo not clobber this hand-edited summary.';
    const put = await fetch(`${srv.baseURL}/api/vault/features/auth/digest.md`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: pinned }),
    });
    expect(put.ok).toBe(true);

    // A remember at feature scope triggers rebuildScopeDigest — which must SKIP a pinned digest.
    await postMemory(srv.baseURL, { sessionId: s.id, scope: 'feature', text: 'A new fact that would normally rebuild the digest.' });

    const got = await (await fetch(`${srv.baseURL}/api/vault/features/auth/digest.md`)).json();
    expect(got.content).toContain('<!-- pinned -->');
    expect(got.content).toContain('Do not clobber this hand-edited summary.');

    // CONTRAST (proves the assertion above isn't vacuous): an UNPINNED digest IS
    // rebuilt by the same remember path — so the pinned survival is the skip working.
    const s2 = await newSession(srv.baseURL, { feature: 'Plain' }); // fid 'plain'
    await fetch(`${srv.baseURL}/api/vault/features/plain/digest.md`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: '# stale unpinned digest\nOLD-UNPINNED-MARKER' }),
    });
    await postMemory(srv.baseURL, { sessionId: s2.id, scope: 'feature', text: 'Fresh note that rebuilds the unpinned digest.' });
    const plain = await (await fetch(`${srv.baseURL}/api/vault/features/plain/digest.md`)).json();
    expect(plain.content).not.toContain('OLD-UNPINNED-MARKER'); // rebuilt — the hand-edit was replaced
  } finally { await srv.stop(); }
});

test('memory tab: a [[link]] backlink opens the note in the Vault', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    // A path-style link resolves directly (no sibling lookup needed); proves the
    // backlink → openInVault → Vault-view round-trip regardless of file existence.
    await postMemory(srv.baseURL, { sessionId: s.id, scope: 'feature', text: 'See [[notes/design.md]] for the rationale.' });
    await page.goto(srv.baseURL);
    await page.waitForSelector(`[data-testid="terminal-${s.id}"] .xterm`, { state: 'visible' });
    await page.locator('[data-testid="tab-memory"]').click();
    await page.waitForSelector('[data-testid="memory-tab"]');
    const link = page.locator('[data-testid="memory-backlink"]').first();
    await expect(link).toBeVisible({ timeout: 8000 });
    await link.click();
    await expect(page.locator('[data-testid="global-vault"]')).toBeVisible();
  } finally { await srv.stop(); }
});
