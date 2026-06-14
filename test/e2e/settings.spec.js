const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server');
const CWD = process.cwd();
async function post(b, p, body) { const r = await fetch(`${b}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, json: await r.json().catch(() => null) }; }
async function patch(b, p, body) { const r = await fetch(`${b}${p}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, json: await r.json().catch(() => null) }; }
async function get(b, p) { const r = await fetch(`${b}${p}`); return { status: r.status, json: await r.json().catch(() => null) }; }

test('settings: PATCH persists to vault/settings.json; GET returns merged; perTurnCapture gates the preamble', async () => {
  const srv = await startServer();
  try {
    // defaults present
    const d = await get(srv.baseURL, '/api/settings');
    expect(d.json.perTurnCapture).toBe(true);
    // patch + persist
    const r = await patch(srv.baseURL, '/api/settings', { perTurnCapture: false });
    expect(r.status).toBe(200);
    expect(JSON.parse(fs.readFileSync(path.join(srv.vaultDir, 'settings.json'), 'utf8')).perTurnCapture).toBe(false);
    expect((await get(srv.baseURL, '/api/settings')).json.perTurnCapture).toBe(false);

    // the live knob takes effect: SessionStart context omits the remember preamble
    const s = (await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat', feature: 'Auth' })).json;
    const ctx = await post(srv.baseURL, `/api/sessions/${s.id}/transcript`, { source: 'startup' });
    const blob = JSON.stringify(ctx.json || {});
    expect(blob.toLowerCase()).not.toContain('remember(scope');
  } finally { await srv.stop(); }
});

test('settings page: gear opens it; toggling a knob PATCHes the server', async ({ page }) => {
  const srv = await startServer();
  try {
    await page.goto(`${srv.baseURL}/`);
    await page.getByTestId('rail-settings').click();
    await expect(page.getByTestId('settings-page')).toBeVisible();
    await page.getByTestId('knob-aiAutoRename').click();        // toggle off
    await expect.poll(async () => (await (await fetch(`${srv.baseURL}/api/settings`)).json()).aiAutoRename).toBe(false);
  } finally { await srv.stop(); }
});
