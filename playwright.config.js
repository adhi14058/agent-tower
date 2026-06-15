const { defineConfig } = require('@playwright/test');

// The helpers boot the real server.js per-test on an ephemeral port (so each test
// controls CMD/env), so Playwright's own webServer is disabled. Browser specs
// (Task 6+) use the chromium project; protocol/REST specs use no browser at all.
//
// Each test is fully isolated — it boots its OWN server on an ephemeral port with a
// hermetic temp vault (test/helpers/server.js) — so there is no shared state to race.
// That lets us run test FILES in parallel across workers (file-level: tests within a
// file stay serial, since fullyParallel:false). On a multi-core box this cuts the
// wall-clock from ~17m to a few minutes. Each worker runs a tsx server + node-pty +
// chromium (lots of FDs/RAM), so cap workers CONSERVATIVELY — too many exhausts file
// descriptors (EMFILE) and starves server boots, which surfaces as flaky "Cannot GET /".
// 4 is a reliable sweet spot here (~4x speedup, stable); override with PW_WORKERS.
const WORKERS = Number(process.env.PW_WORKERS) || 4;
module.exports = defineConfig({
  testDir: 'test/e2e',
  timeout: 30_000,
  expect: { timeout: 8_000 },
  fullyParallel: false,
  workers: WORKERS,
  reporter: 'list',
  use: {
    headless: true,
    baseURL: 'http://127.0.0.1:3000', // overridden per-test via the booted server's baseURL
  },
});
