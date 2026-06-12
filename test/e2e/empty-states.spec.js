// Phase H: Empty-state UX — verifies the "no session" center empty state shows
// BOTH "+ new session" and "+ new feature" actions, and that clicking
// "+ new session" spawns a session (terminal appears / empty state goes away).
//
// Setup strategy: spawn a cat session to register the project in projects.json
// (via trackProject), then DELETE that session before loading the page. The
// project then appears in the rail/projects list with zero sessions.

const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'feature-first frontend rewrite — Plan 3'));
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');

const CWD = process.cwd();

test.beforeAll(() => {
  execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore' });
});

test('empty state shows + new session AND + new feature when a project has no sessions', async ({ page }) => {
  const srv = await startServer();
  try {
    // 1. Spawn a session so the project gets registered in projects.json.
    const res = await fetch(`${srv.baseURL}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: CWD, cmd: 'cat' }),
    });
    expect(res.status).toBe(201);
    const s = await res.json();

    // 2. Delete that session — project stays registered, but has zero sessions.
    const del = await fetch(`${srv.baseURL}/api/sessions/${s.id}`, { method: 'DELETE' });
    expect(del.status).toBe(204);

    // 3. Load the page.
    await page.goto(srv.baseURL);
    // Wait for the rail to be ready.
    await page.waitForSelector('[data-testid="rail"]');

    // 4. Navigate to that project via the rail hover flyout.
    await page.locator('[data-testid="rail-projects-wrap"]').hover();
    const projectCircle = page.locator(`[data-testid="rail-project-${CWD}"]`);
    await expect(projectCircle).toBeVisible({ timeout: 5000 });
    await projectCircle.click();

    // 5. The center empty state should be visible with both action buttons.
    // Wait for the view to switch out of global (the empty state is not shown under a global view).
    await page.waitForTimeout(200);

    // The App-level Empty overlay sits alongside the Terminals-level Empty (which only
    // has "+ new session"). We identify the App overlay by the presence of BOTH buttons
    // in the same container div. Scope to the terminals area and pick the button that
    // is NOT inside [data-testid="terminals"] (i.e., the overlay from App.tsx).
    const terminalsArea = page.locator('[data-testid="terminals"]');
    // The App overlay Empty is a sibling of [data-testid="terminals"], NOT inside it.
    // We can find both buttons by asserting both exist on the page and then use the
    // one outside "terminals" for clicking.
    const secondaryBtn = page.locator('button', { hasText: '+ new feature' });
    await expect(secondaryBtn).toBeVisible({ timeout: 5000 });

    // The "+ new session" button outside "terminals" (the App overlay) — use the one
    // that is NOT inside the terminals div by filtering to the one that has "+ new feature"
    // as a sibling in the same parent (both are children of the same flex container).
    const primaryBtn = secondaryBtn.locator('..').locator('button', { hasText: '+ new session' });
    await expect(primaryBtn).toBeVisible({ timeout: 5000 });
    void terminalsArea;

    // 6. Click "+ new session" and assert a terminal appears (empty state goes away).
    await primaryBtn.click();

    // A terminal should appear (the server spawned a new session).
    await expect(page.locator('[data-testid^="terminal-"]').first()).toBeVisible({ timeout: 10000 });
    // The primary button should no longer be visible (empty state hidden).
    await expect(primaryBtn).toHaveCount(0);
  } finally { await srv.stop(); }
});

test('SessionTree empty feature shows inline + session button', async ({ page }) => {
  const srv = await startServer();
  try {
    // Spawn a session under a named feature, so Unfiled is empty but Auth has a session.
    const res = await fetch(`${srv.baseURL}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: CWD, cmd: 'cat', feature: 'Auth' }),
    });
    expect(res.status).toBe(201);

    await page.goto(srv.baseURL);
    await page.waitForSelector('[data-testid="session-tree"]');

    // Unfiled is always shown; since there are no sessions in it, the
    // tree-empty-add-Unfiled button must be present.
    const addBtn = page.locator('[data-testid="tree-empty-add-Unfiled"]');
    await expect(addBtn).toBeVisible({ timeout: 5000 });
    await expect(addBtn).toContainText('+ session');
  } finally { await srv.stop(); }
});
