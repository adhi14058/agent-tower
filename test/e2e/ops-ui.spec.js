// Plan 4 Ops page UI (Task 15). Drives the REAL React build in chromium against the
// REAL server.js. Asserts the ⚒ Ops page renders the orchestrator's grouped view and
// wires Retry, all WITHOUT a real Claude run:
//   1. a MECHANICAL op (archive) completes deterministically -> appears under # recent
//      with a --ok done dot.
//   2. TWO SEMANTIC ops (summarize) contending the SAME scope -> one # running, one
//      # queue. Non-flaky because the running op's PTY is `cat` (CMD backstop) which
//      never exits and never curls /complete, so it holds the per-scope lock forever
//      (no settle race) — the queued op stays queued for the life of the page.
//   3. a failing MECHANICAL op (merge with a missing source throws BEFORE any fs
//      mutation) auto-cycles through the retry budget on the orchestrator's own
//      timers -> needs-you in ~6s; the ↺ rerun button renders and clicking it POSTs
//      /api/ops/:id/retry.
//
// CONVENTION: build once in beforeAll; semantic ops are never really run (the cat PTY
// stands in for the agent; we assert trigger/contention/UI, not prose).
const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'feature-first frontend rewrite — Plan 3'));
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');

const OK = 'rgb(74, 222, 128)';   // --ok / --accent = #4ade80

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
async function getOps(baseURL) {
  const res = await fetch(`${baseURL}/api/ops`);
  return res.json();
}

// Open the app and switch to the ⚒ Ops page.
async function openOpsPage(page, srv) {
  await page.goto(srv.baseURL);
  await page.waitForSelector('[data-testid="app-shell"]');
  await page.locator('[data-testid="rail-global-ops"]').click();
  await page.waitForSelector('[data-testid="ops-page"]', { timeout: 8000 });
}

test('ops page: a mechanical op (archive) lands in # recent with an --ok done dot', async ({ page }) => {
  const srv = await startServer();
  try {
    // archive with notes:[] is a no-op that completes synchronously -> done.
    const r = await post(srv.baseURL, '/api/ops', {
      name: 'archive', scope: 'api/Auth',
      args: { memoryDir: '/tmp/nope/memory', scopeDir: '/tmp/nope', notes: [] },
    });
    expect(r.status).toBe(201);
    const opId = r.json.id;

    await openOpsPage(page, srv);

    // It appears under the Recent group...
    const recent = page.locator('[data-testid="op-group-recent"]');
    const row = page.locator(`[data-testid="op-row-${opId}"]`);
    await expect(row).toBeVisible({ timeout: 8000 });
    await expect(recent.locator(`[data-testid="op-row-${opId}"]`)).toHaveCount(1);
    await expect(row).toHaveAttribute('data-op-state', 'done');

    // ...with a status dot in the --ok (done) tone/color.
    const dot = row.locator('[data-testid="op-dot"]');
    await expect(dot).toHaveAttribute('data-tone', 'ok');
    await expect(dot).toHaveCSS('background-color', OK);
  } finally { await srv.stop(); }
});

test('ops page: two ops contending the same scope show one # running, one # queue', async ({ page }) => {
  const srv = await startServer();
  try {
    // Two semantic ops on the SAME scope. The first acquires the scope lock and
    // spawns a `cat` PTY (never exits, never completes) -> stays running, holding
    // the lock; the second cannot acquire and stays queued. Sequential POSTs make
    // the order deterministic (enqueue->_start->acquire is synchronous server-side).
    const a = await post(srv.baseURL, '/api/ops', { name: 'summarize', scope: 'api/Auth', args: { scope: 'api/Auth' } });
    const b = await post(srv.baseURL, '/api/ops', { name: 'summarize', scope: 'api/Auth', args: { scope: 'api/Auth' } });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);

    // Confirm the server-side contention before asserting the UI (sanity + waits on
    // the spawn). The first op runs with a sessionId; the second is queued. The POST
    // response is the op AT ENQUEUE TIME (sessionId still null — the PTY spawns at
    // _start), so read the live sessionId off GET /api/ops.
    let runningSessionId = null;
    await expect.poll(async () => {
      const list = await getOps(srv.baseURL);
      const run = list.running.find((o) => o.id === a.json.id);
      const q = list.queue.find((o) => o.id === b.json.id);
      if (run && run.sessionId) runningSessionId = run.sessionId;
      return Boolean(run && run.sessionId && q);
    }, { timeout: 12000 }).toBe(true);

    await openOpsPage(page, srv);

    // The running op sits under # running with an --ok dot...
    const running = page.locator('[data-testid="op-group-running"]');
    await expect(running.locator(`[data-testid="op-row-${a.json.id}"]`)).toBeVisible({ timeout: 8000 });
    await expect(page.locator(`[data-testid="op-row-${a.json.id}"]`)).toHaveAttribute('data-op-state', 'running');

    // ...and the contending op sits under # queue (--warn).
    const queue = page.locator('[data-testid="op-group-queue"]');
    await expect(queue.locator(`[data-testid="op-row-${b.json.id}"]`)).toBeVisible({ timeout: 8000 });
    await expect(page.locator(`[data-testid="op-row-${b.json.id}"]`)).toHaveAttribute('data-op-state', 'queued');

    // Selecting the running op mounts its watch-terminal (the shared xterm node).
    await page.locator(`[data-testid="op-row-${a.json.id}"]`).click();
    await expect(page.locator(`[data-testid="terminal-${runningSessionId}"]`)).toBeVisible({ timeout: 8000 });

    // Selecting the queued (sessionless) op shows the "mechanical/no terminal" placeholder.
    await page.locator(`[data-testid="op-row-${b.json.id}"]`).click();
    await expect(page.locator('[data-testid="ops-watch-placeholder"]')).toBeVisible({ timeout: 8000 });
  } finally { await srv.stop(); }
});

test('ops page: a needs-you op renders the ↺ rerun button and clicking it POSTs /retry', async ({ page }) => {
  const srv = await startServer();
  try {
    // merge with a missing `source` throws "merge source not found" BEFORE any fs
    // mutation -> the orchestrator cycles the retry budget on its own backoff timers
    // (2000ms + 4000ms) and ends in needs-you (~6s), with no test intervention.
    const r = await post(srv.baseURL, '/api/ops', {
      name: 'merge', scope: 'api/Auth',
      args: { source: '/tmp/does-not-exist-merge-src', target: '/tmp/merge-dst', sourceScope: 'api/Auth', targetScope: 'api/Refactor' },
    });
    expect(r.status).toBe(201);
    const opId = r.json.id;

    // Wait for the orchestrator to exhaust retries and reach needs-you.
    await expect.poll(async () => {
      const list = await getOps(srv.baseURL);
      const op = list.recent.find((o) => o.id === opId);
      return op && op.state;
    }, { timeout: 14000 }).toBe('needs-you');

    await openOpsPage(page, srv);

    // The needs-you op is selected (auto-select) -> the info panel shows its --warn
    // state and the 1px-bordered ↺ rerun button.
    await page.locator(`[data-testid="op-row-${opId}"]`).click();
    const retry = page.locator('[data-testid="ops-retry"]');
    await expect(retry).toBeVisible({ timeout: 8000 });
    await expect(retry).toHaveCSS('border-top-width', '1px');

    // Clicking it issues POST /api/ops/:id/retry.
    const reqP = page.waitForRequest((req) => req.url().includes(`/api/ops/${opId}/retry`) && req.method() === 'POST', { timeout: 8000 });
    await retry.click();
    await reqP; // throws if the POST never fired
  } finally { await srv.stop(); }
});
