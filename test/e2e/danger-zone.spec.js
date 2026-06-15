// Settings → Danger Zone (spec §8c): the two type-to-confirm bulk HARD-deletes.
//   - DELETE /api/sessions     — kills PTYs + removes every session dir (live AND dormant).
//   - POST   /api/vault/clear  — wipes vault content to empty + restamps an empty web.json.
// These are the explicit inv-9 EXCEPTION (a deliberate user reset); single-session delete
// stays archival. App config (settings.json) is PRESERVED across a vault clear.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server');
const CWD = process.cwd();

async function post(b, p, body) { const r = await fetch(`${b}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, json: await r.json().catch(() => null) }; }
async function patch(b, p, body) { const r = await fetch(`${b}${p}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, json: await r.json().catch(() => null) }; }
async function del(b, p) { const r = await fetch(`${b}${p}`, { method: 'DELETE' }); return { status: r.status, json: await r.json().catch(() => null) }; }
async function get(b, p) { const r = await fetch(`${b}${p}`); return { status: r.status, json: await r.json().catch(() => null) }; }

test('danger zone: DELETE /api/sessions hard-deletes every session + removes their dirs', async () => {
  const srv = await startServer();
  try {
    await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat', feature: 'Alpha' });
    await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat', feature: 'Beta' });
    expect((await get(srv.baseURL, '/api/sessions')).json.length).toBe(2);
    const sessionsDir = path.join(srv.vaultDir, 'sessions');
    expect(fs.readdirSync(sessionsDir).length).toBe(2);

    const r = await del(srv.baseURL, '/api/sessions');
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    expect(r.json.deleted).toBe(2);

    // Empties the tree (live + dormant) AND hard-removes the on-disk session dirs.
    expect((await get(srv.baseURL, '/api/sessions')).json).toEqual([]);
    expect(fs.readdirSync(sessionsDir)).toEqual([]);
    const web = JSON.parse(fs.readFileSync(path.join(srv.vaultDir, 'web.json'), 'utf8'));
    expect(Object.keys(web.sessions)).toEqual([]);
  } finally { await srv.stop(); }
});

test('danger zone: POST /api/vault/clear wipes the vault to an empty web.json (settings preserved)', async () => {
  const srv = await startServer();
  try {
    // Seed content across scopes: a session + a preference note + persisted settings.
    await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat', feature: 'Gamma' });
    fs.mkdirSync(path.join(srv.vaultDir, 'preferences'), { recursive: true });
    fs.writeFileSync(path.join(srv.vaultDir, 'preferences', 'note.md'), '---\ntitle: x\n---\nbody');
    await patch(srv.baseURL, '/api/settings', { aiAutoRename: false }); // persists settings.json
    expect(fs.existsSync(path.join(srv.vaultDir, 'settings.json'))).toBe(true);

    const r = await post(srv.baseURL, '/api/vault/clear');
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);

    // web.json is restamped EMPTY (schemaVersion 2) and content dirs are gone.
    const web = JSON.parse(fs.readFileSync(path.join(srv.vaultDir, 'web.json'), 'utf8'));
    expect(web.schemaVersion).toBe(2);
    expect(Object.keys(web.sessions)).toEqual([]);
    expect(Object.keys(web.features)).toEqual([]);
    expect(Object.keys(web.notes)).toEqual([]);
    expect(fs.existsSync(path.join(srv.vaultDir, 'sessions'))).toBe(false);
    expect(fs.existsSync(path.join(srv.vaultDir, 'preferences'))).toBe(false);
    // App CONFIG is deliberately preserved — clear wipes vault CONTENT, not configuration.
    expect(fs.existsSync(path.join(srv.vaultDir, 'settings.json'))).toBe(true);
    expect((await get(srv.baseURL, '/api/sessions')).json).toEqual([]);
  } finally { await srv.stop(); }
});

test('danger zone: the EXACT vault-clear route wins over the files-router POST wildcard (no mkdir vault/clear)', async () => {
  const srv = await startServer();
  try {
    await post(srv.baseURL, '/api/vault/clear');
    // The files-router `POST /api/vault/*` mkdir wildcard must NOT have intercepted clear and
    // created a literal `vault/clear` directory.
    expect(fs.existsSync(path.join(srv.vaultDir, 'clear'))).toBe(false);
  } finally { await srv.stop(); }
});

test('danger zone UI: type-to-confirm blocks the action until the phrase matches exactly', async ({ page }) => {
  const srv = await startServer();
  try {
    await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat', feature: 'Alpha' });
    await page.goto(`${srv.baseURL}/`);
    await page.getByTestId('rail-settings').click();
    await expect(page.getByTestId('settings-page')).toBeVisible();

    // Open the Danger Zone category, then the delete-all-sessions confirm modal.
    await page.getByTestId('settings-cat-danger').click();
    await expect(page.getByTestId('danger-zone')).toBeVisible();
    await page.getByTestId('danger-delete-sessions-btn').click();
    await expect(page.getByTestId('danger-confirm')).toBeVisible();

    // The confirm button is DISABLED until the typed phrase matches exactly.
    const ok = page.getByTestId('danger-confirm-ok');
    await expect(ok).toBeDisabled();
    await page.getByTestId('danger-confirm-input').fill('delete all'); // partial → still blocked
    await expect(ok).toBeDisabled();
    await page.getByTestId('danger-confirm-input').fill('delete all sessions'); // exact → enabled
    await expect(ok).toBeEnabled();

    await ok.click();
    // The server broadcasts {type:'tree'}; the sessions list empties.
    await expect.poll(async () => (await (await fetch(`${srv.baseURL}/api/sessions`)).json()).length).toBe(0);
  } finally { await srv.stop(); }
});
