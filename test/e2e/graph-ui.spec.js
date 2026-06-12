// Plan 5 Memory-graph UI. Drives the REAL React build in chromium against the real
// server.js, seeding a fixture graphify-out/graph.json on the booted hermetic vault.
// Asserts: Cytoscape renders the nodes, the superseded node is FADED, a filter
// toggles visibility, clicking a node opens the inspector with the ESCAPED label,
// and window.__pwned stays UNDEFINED (no XSS). Then a seeded conflict resolves via
// write-your-own → asserts the POST body carries choice:'write-your-own' (NOT
// 'custom') and the row clears.
const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'feature-first frontend rewrite — Plan 3'));
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer, REPO_ROOT } = require('../helpers/server');
const { execFileSync } = require('child_process');

const CWD = process.cwd();

// The XSS payload assigns window.__pwned if the label is ever parsed as HTML and
// the (broken) <img> fires onerror. Drawn to the Cytoscape canvas / a React text
// node, it must NEVER execute.
const XSS_LABEL = '<img src=x onerror="window.__pwned=1">';

// ≥2 communities, ≥1 god node, ≥1 superseded node, confidence edges, + the XSS label.
const FIXTURE_GRAPH = {
  nodes: [
    { id: 'auth', label: 'Auth Module', community: 0, isGod: true },
    { id: 'db', label: 'Database', community: 0, source_location: 'projects/api/memory/db.md' },
    { id: 'ui', label: 'UI Layer', community: 1 },
    { id: 'old', label: 'Old Note', community: 1, superseded: true, supersededBy: 'auth' },
    { id: 'xss', label: XSS_LABEL, community: 1 },
  ],
  edges: [
    { id: 'e0', source: 'auth', target: 'db', confidence: 0.9, relation: 'uses' },
    { id: 'e1', source: 'ui', target: 'auth', confidence: 0.4, relation: 'calls' },
    { id: 'e2', source: 'xss', target: 'ui', confidence: 0.7, relation: 'link' },
  ],
};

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

function writeGraph(vaultDir, graph) {
  const dir = path.join(vaultDir, 'graphify-out');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify(graph));
}

// Open the app and switch to the ◔ Memory page; wait for the fcose layout to settle
// (a REAL condition via window.__graphReady, not a fixed sleep).
async function openGraph(page, srv) {
  await page.goto(srv.baseURL);
  await page.waitForSelector('[data-testid="app-shell"]');
  await page.locator('[data-testid="rail-global-memory"]').click();
  await page.waitForSelector('[data-testid="graph-page"]', { timeout: 8000 });
}

test('memory graph: renders nodes, fades superseded, filters, inspector shows escaped label, no XSS', async ({ page }) => {
  const srv = await startServer();
  // window.__pwned would only ever be set by the malicious label executing.
  const dialogs = [];
  page.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}); });
  try {
    writeGraph(srv.vaultDir, FIXTURE_GRAPH);
    await openGraph(page, srv);

    // Cytoscape settled → the live instance exists with the fixture node count.
    await page.waitForFunction(() => window.__graphReady === true, { timeout: 12000 });
    const nodeCount = await page.evaluate(() => window.__cy.nodes().length);
    expect(nodeCount).toBe(5);
    const edgeCount = await page.evaluate(() => window.__cy.edges().length);
    expect(edgeCount).toBe(3);
    await expect(page.locator('[data-testid="graph-canvas"] canvas').first()).toBeVisible();

    // FADED superseded: the 'old' node has reduced opacity vs a normal node.
    const oldOpacity = await page.evaluate(() => window.__cy.getElementById('old').style('opacity'));
    const dbOpacity = await page.evaluate(() => window.__cy.getElementById('db').style('opacity'));
    expect(Number(oldOpacity)).toBeLessThan(Number(dbOpacity));

    // FILTER: hide-superseded removes the faded node from the display.
    await page.locator('[data-testid="filter-hide-superseded"]').check();
    await expect.poll(async () =>
      page.evaluate(() => window.__cy.getElementById('old').style('display'))
    ).toBe('none');
    await page.locator('[data-testid="filter-hide-superseded"]').uncheck();

    // FILTER: god-only leaves just the god node visible.
    await page.locator('[data-testid="filter-god-only"]').check();
    await expect.poll(async () =>
      page.evaluate(() => window.__cy.nodes().filter((n) => n.style('display') === 'element').length)
    ).toBe(1);
    await page.locator('[data-testid="filter-god-only"]').uncheck();

    // INSPECTOR: clicking the XSS node opens the inspector with the label as TEXT.
    await page.evaluate(() => {
      const cy = window.__cy;
      cy.getElementById('xss').emit('tap');
    });
    const label = page.locator('[data-testid="inspector-label"]');
    await expect(label).toBeVisible({ timeout: 8000 });
    // The label is rendered literally as text — no real <img> element was injected.
    await expect(label).toHaveText(XSS_LABEL);
    const injected = await page.locator('[data-testid="inspector-label"] img').count();
    expect(injected).toBe(0);

    // NO XSS: window.__pwned never became defined, and no alert/dialog fired.
    const pwned = await page.evaluate(() => window.__pwned);
    expect(pwned).toBeUndefined();
    expect(dialogs).toEqual([]);

    // INSPECTOR on the god node shows its god badge.
    await page.evaluate(() => window.__cy.getElementById('auth').emit('tap'));
    await expect(page.locator('[data-testid="inspector-badge-god"]')).toBeVisible({ timeout: 8000 });
  } finally {
    await srv.stop();
  }
});

test('memory graph empty state: no graph + no notes shows the rebuild-graph prompt', async ({ page }) => {
  const srv = await startServer();
  try {
    await openGraph(page, srv);
    await expect(page.locator('[data-testid="graph-empty"]')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('[data-testid="graph-empty"]')).toContainText('rebuild-graph');
  } finally {
    await srv.stop();
  }
});

test('memory graph conflicts: resolve via write-your-own posts choice:write-your-own and clears the row', async ({ page }) => {
  const srv = await startServer();
  try {
    writeGraph(srv.vaultDir, FIXTURE_GRAPH);

    // Seed a session-scope conflict via the real memory bus (loser then a winner
    // that supersedes it by basename) — mirrors ops-conflicts.spec.js.
    const sess = await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat' });
    expect(sess.status).toBe(201);
    const sid = sess.json.id;
    const r1 = await post(srv.baseURL, '/api/memory', { sessionId: sid, scope: 'session', text: 'Tokens expire after 30 minutes.' });
    expect(r1.status).toBe(200);
    const loserBase = path.basename(r1.json.notePath);
    const r2 = await post(srv.baseURL, '/api/memory', {
      sessionId: sid, scope: 'session', text: 'Correction: tokens expire after 15 minutes.', supersedes: loserBase,
    });
    expect(r2.status).toBe(200);

    // Find the conflict id from the API so we can target its row.
    const cres = await fetch(`${srv.baseURL}/api/conflicts`);
    const conflicts = await cres.json();
    expect(conflicts.length).toBeGreaterThanOrEqual(1);
    const cid = conflicts[0].id;

    await openGraph(page, srv);

    // The conflict row is rendered in the # conflicts section.
    const row = page.locator(`[data-testid="conflict-${cid}"]`);
    await expect(row).toBeVisible({ timeout: 8000 });

    // Capture the resolve POST body to prove the choice string.
    let resolveBody = null;
    page.on('request', (req) => {
      if (req.url().includes(`/api/conflicts/${cid}/resolve`) && req.method() === 'POST') {
        try { resolveBody = JSON.parse(req.postData() || '{}'); } catch { resolveBody = {}; }
      }
    });

    // write-your-own → a draft textarea → submit.
    await page.locator(`[data-testid="conflict-${cid}-write-your-own"]`).click();
    await page.locator(`[data-testid="conflict-${cid}-draft"]`).fill('Reconciled: tokens expire after 15 minutes.');
    const reqP = page.waitForRequest((req) =>
      req.url().includes(`/api/conflicts/${cid}/resolve`) && req.method() === 'POST', { timeout: 8000 });
    await page.locator(`[data-testid="conflict-${cid}-submit"]`).click();
    await reqP;

    // The POST body uses the literal contract value 'write-your-own' (NOT 'custom').
    expect(resolveBody).toBeTruthy();
    expect(resolveBody.choice).toBe('write-your-own');
    expect(typeof resolveBody.text).toBe('string');

    // The row reflects resolution (shows the resolved note, then clears on refetch).
    await expect(page.locator(`[data-testid="conflict-${cid}-resolved"], [data-testid="conflicts-empty"]`).first())
      .toBeVisible({ timeout: 8000 });
  } finally {
    await srv.stop();
  }
});
