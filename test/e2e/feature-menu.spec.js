const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server');
const CWD = process.cwd();
async function post(b, p, body) { const r = await fetch(`${b}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, json: await r.json().catch(() => null) }; }
async function newSession(b, extra) { const r = await post(b, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) }); expect(r.status).toBe(201); return r.json; }

test('feature menu: rename route renames the feature (#8)', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const fid = s.feature;
    const r = await post(srv.baseURL, `/api/features/${fid}/rename`, { name: 'Authentication' });
    expect(r.status).toBe(200);
    const fmeta = JSON.parse(fs.readFileSync(path.join(srv.vaultDir, 'features', fid, 'meta.json'), 'utf8'));
    expect(fmeta.name).toBe('Authentication');           // slug unchanged (links survive)
  } finally { await srv.stop(); }
});

test('feature menu: right-click a feature avatar offers Add repo… + Rename feature (#9/#8)', async ({ page }) => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    await page.goto(`${srv.baseURL}/?session=${s.id}`);
    await page.getByTestId(`rail-feature-${s.feature}`).click({ button: 'right' });
    await expect(page.getByTestId('context-menu')).toBeVisible();
    await expect(page.getByTestId('ctx-item-Add repo…')).toBeVisible();
    await expect(page.getByTestId('ctx-item-Rename feature')).toBeVisible();
    await page.keyboard.press('Escape');
  } finally { await srv.stop(); }
});
