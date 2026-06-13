// Phase 3 — Slate theme (spec v4 Appendix A). Asserts the computed CSS tokens +
// fonts applied to the document, independent of the (not-yet-rewritten) shell
// structure — tokens.css applies to :root regardless of whether React renders.
const { test, expect } = require('@playwright/test');
const { startServer } = require('../helpers/server');

test('Slate tokens applied: soft-blue accent, slate bg, IBM Plex Sans / JetBrains Mono', async ({ page }) => {
  const srv = await startServer();
  try {
    await page.goto(srv.baseURL);
    // tokens.css is loaded into <head>; :root vars apply even before the app mounts.
    await page.waitForFunction(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--accent').trim().length > 0,
      { timeout: 10000 });

    const vars = await page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      return {
        accent: cs.getPropertyValue('--accent').trim(),
        accentBg: cs.getPropertyValue('--accent-bg').trim(),
        bg0: cs.getPropertyValue('--bg-0').trim(),
        bgTerminal: cs.getPropertyValue('--bg-terminal').trim(),
        text1: cs.getPropertyValue('--text-1').trim(),
        fontUi: cs.getPropertyValue('--font-ui').trim(),
        fontMono: cs.getPropertyValue('--font-mono').trim(),
        bodyFont: getComputedStyle(document.body).fontFamily,
      };
    });

    expect(vars.accent).toBe('#62a8ea');        // soft blue (Slate), NOT Phosphor #4ade80
    expect(vars.accentBg).toBe('#1a2e44');
    expect(vars.bg0).toBe('#1b2027');
    expect(vars.bgTerminal).toBe('#161a20');
    expect(vars.text1).toBe('#dde3ec');
    expect(vars.fontUi).toContain('IBM Plex Sans');
    expect(vars.fontMono).toContain('JetBrains Mono');
    expect(vars.bodyFont).toContain('IBM Plex Sans');   // UI chrome is IBM Plex Sans, not mono
    // no Phosphor green leaks into the token set
    expect(vars.accent).not.toBe('#4ade80');
  } finally { await srv.stop(); }
});
