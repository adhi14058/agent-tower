const { defineConfig } = require('@playwright/test');

// The helpers boot the real server.js per-test on an ephemeral port (so each test
// controls CMD/env), so Playwright's own webServer is disabled. Browser specs
// (Task 6+) use the chromium project; protocol/REST specs use no browser at all.
module.exports = defineConfig({
  testDir: 'test/e2e',
  timeout: 30_000,
  expect: { timeout: 8_000 },
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    headless: true,
    baseURL: 'http://127.0.0.1:3000', // overridden per-test via the booted server's baseURL
  },
});
