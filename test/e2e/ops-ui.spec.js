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
const { execFileSync } = require('child_process');
const { startServer, REPO_ROOT } = require('../helpers/server');

const OK = 'rgb(108, 193, 143)';   // --ok = #6cc18f (Slate)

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
    // merge with an unknown source feature throws "merge: no such source feature" BEFORE
    // any fs mutation -> the orchestrator cycles the retry budget on its own backoff timers
    // (2000ms + 4000ms) and ends in needs-you (~6s), with no test intervention.
    const r = await post(srv.baseURL, '/api/ops', {
      name: 'merge', scope: 'feature/nope-src',
      args: { source: 'nope-src', target: 'nope-dst' },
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

// §7c — the Ops page surfaces WHY each op fired: a manual/system trigger legend, a
// per-op trigger badge, and a "fired because…" reason line (derived on the page from
// the op's name/triggeredBy/args). A manual op (archive) reads "manual"; a system op
// (consolidate, fired by the retention threshold) reads the spec's threshold wording.
test('ops page §7c: trigger legend + per-op badge + "fired because" reason render', async ({ page }) => {
  const srv = await startServer({ env: { TOWER_CONSOLIDATE_N: '2' } });
  try {
    // (a) a MANUAL op: an archive no-op completes -> lands in recent with a manual badge.
    const arch = await post(srv.baseURL, '/api/ops', {
      name: 'archive', scope: 'api/Auth',
      args: { memoryDir: '/tmp/nope/memory', scopeDir: '/tmp/nope', notes: [] },
    });
    expect(arch.status).toBe(201);

    // (b) a SYSTEM op: cross the consolidate threshold (N=2) so the retention path
    // enqueues a `consolidate` op with triggeredBy:'system:retention'.
    const sess = await post(srv.baseURL, '/api/sessions', { path: REPO_ROOT, cmd: 'cat', feature: 'Auth' });
    expect(sess.status).toBe(201);
    for (let i = 0; i < 3; i++) {
      await post(srv.baseURL, '/api/memory', { sessionId: sess.json.id, scope: 'feature', text: `fact ${i}` });
    }
    let consolidateId = null;
    await expect.poll(async () => {
      const list = await getOps(srv.baseURL);
      const c = [...list.running, ...list.queue].find((o) => o.name === 'consolidate');
      if (c) consolidateId = c.id;
      return Boolean(c);
    }, { timeout: 12000 }).toBe(true);

    await openOpsPage(page, srv);

    // The trigger legend renders once, naming both manual and system.
    const legend = page.locator('[data-testid="ops-trigger-legend"]');
    await expect(legend).toBeVisible({ timeout: 8000 });
    await expect(legend).toContainText('manual');
    await expect(legend).toContainText('system');

    // The MANUAL archive op row carries a manual-kind trigger badge.
    const archRow = page.locator(`[data-testid="op-row-${arch.json.id}"]`);
    await expect(archRow).toBeVisible({ timeout: 8000 });
    await expect(archRow.locator('[data-testid="op-trigger-badge"]')).toHaveAttribute('data-trigger-kind', 'manual');

    // Selecting the SYSTEM consolidate op shows the system badge AND the spec's
    // "scope `<key>` exceeded N live notes" reason in the info panel.
    await page.locator(`[data-testid="op-row-${consolidateId}"]`).click();
    const info = page.locator('[data-testid="ops-info-body"]');
    await expect(info.locator('[data-testid="op-trigger-badge"]')).toHaveAttribute('data-trigger-kind', 'system');
    const reason = page.locator('[data-testid="ops-info-reason"]');
    await expect(reason).toBeVisible({ timeout: 8000 });
    await expect(reason).toContainText('exceeded');
    await expect(reason).toContainText('live-note threshold');
  } finally { await srv.stop(); }
});

// §7d — the ops watch terminal is VIEW-ONLY: typing into it must NOT emit an `input`
// frame (the server is the sole submitter). The shared <Terminal readOnly> disables
// stdin and skips all input wiring; we type into the focused ops xterm and assert the
// client's send-log gained no new 'input' frame.
test('ops page §7d: the watch terminal is read-only — typing emits no input frame', async ({ page }) => {
  const srv = await startServer();
  try {
    // A running semantic op holds its scope lock with a `cat` PTY (never exits), so
    // its watch terminal stays mounted and selectable.
    const op = await post(srv.baseURL, '/api/ops', { name: 'summarize', scope: 'api/Auth', args: { scope: 'api/Auth' } });
    expect(op.status).toBe(201);
    let sessionId = null;
    await expect.poll(async () => {
      const list = await getOps(srv.baseURL);
      const run = list.running.find((o) => o.id === op.json.id);
      if (run && run.sessionId) sessionId = run.sessionId;
      return Boolean(sessionId);
    }, { timeout: 12000 }).toBe(true);

    await openOpsPage(page, srv);

    // Select the running op -> its read-only watch terminal becomes visible.
    await page.locator(`[data-testid="op-row-${op.json.id}"]`).click();
    const termHost = page.locator(`[data-testid="terminal-${sessionId}"]`);
    await expect(termHost).toBeVisible({ timeout: 8000 });

    // Record the input-frame count, type into the ops terminal + Shift+Enter, and
    // confirm NO new 'input' frame was sent (read-only suppresses all input wiring).
    const inputCountBefore = await page.evaluate(() => (window.__towerSent || []).filter((m) => m === 'input').length);
    await termHost.locator('.xterm-helper-textarea').focus();
    await page.keyboard.insertText('should-not-submit');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300); // give any (erroneous) frame time to fire
    const inputCountAfter = await page.evaluate(() => (window.__towerSent || []).filter((m) => m === 'input').length);
    expect(inputCountAfter).toBe(inputCountBefore); // zero input frames from the read-only terminal
  } finally { await srv.stop(); }
});
