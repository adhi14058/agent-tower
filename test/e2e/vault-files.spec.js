// Plan 2 Task 9: GET/PUT/DELETE /api/vault/* with atomic write + path-traversal
// protection. Real server + a hermetic temp vault seeded with a fixture file.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('../helpers/server');

async function status(url, opts) {
  const res = await fetch(url, opts);
  return res.status;
}

test('vault files: GET, PUT (atomic, no leftover .tmp), DELETE, then 404', async () => {
  const srv = await startServer();
  try {
    // Seed a fixture file under the vault root.
    const prefDir = path.join(srv.vaultDir, 'preferences');
    fs.mkdirSync(prefDir, { recursive: true });
    fs.writeFileSync(path.join(prefDir, 'note.md'), '# original');

    // GET returns the content.
    const g = await fetch(`${srv.baseURL}/api/vault/preferences/note.md`);
    expect(g.status).toBe(200);
    expect((await g.json()).content).toBe('# original');

    // PUT overwrites atomically.
    const p = await fetch(`${srv.baseURL}/api/vault/preferences/note.md`, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '# edited' }),
    });
    expect(p.status).toBe(200);
    expect(fs.readFileSync(path.join(prefDir, 'note.md'), 'utf8')).toBe('# edited');
    // No leftover .tmp from the atomic write.
    expect(fs.readdirSync(prefDir).some((f) => f.endsWith('.tmp'))).toBe(false);

    // GET on a directory returns a listing.
    const dir = await fetch(`${srv.baseURL}/api/vault/preferences`);
    expect(dir.status).toBe(200);
    const listing = await dir.json();
    expect(listing.entries.some((e) => e.name === 'note.md' && e.type === 'file')).toBe(true);

    // DELETE removes the file; subsequent GET 404s.
    const d = await fetch(`${srv.baseURL}/api/vault/preferences/note.md`, { method: 'DELETE' });
    expect(d.status).toBe(200);
    expect(await status(`${srv.baseURL}/api/vault/preferences/note.md`)).toBe(404);
  } finally { await srv.stop(); }
});

test('path traversal is rejected (403) and nothing is read/written outside the vault', async () => {
  const srv = await startServer();
  try {
    const evil = '%2e%2e%2f%2e%2e%2f%2e%2e%2fetc%2fpasswd'; // ../../../etc/passwd, encoded
    const g = await fetch(`${srv.baseURL}/api/vault/${evil}`);
    expect(g.status).toBe(403);
    const p = await fetch(`${srv.baseURL}/api/vault/${evil}`, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'pwned' }),
    });
    expect(p.status).toBe(403);
    const d = await fetch(`${srv.baseURL}/api/vault/${evil}`, { method: 'DELETE' });
    expect(d.status).toBe(403);
    // /etc/passwd was not touched (it still exists and we didn't append).
    if (fs.existsSync('/etc/passwd')) {
      expect(fs.readFileSync('/etc/passwd', 'utf8')).not.toContain('pwned');
    }
  } finally { await srv.stop(); }
});

test('PUT requires a string content; missing -> 400', async () => {
  const srv = await startServer();
  try {
    const p = await fetch(`${srv.baseURL}/api/vault/preferences/x.md`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}),
    });
    expect(p.status).toBe(400);
  } finally { await srv.stop(); }
});

test('raw mode returns bytes with a content-type from the extension', async () => {
  const srv = await startServer();
  try {
    await fetch(`${srv.baseURL}/api/vault/x/page.html`, { method: 'PUT',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: '<h1>hi</h1>' }) });
    const res = await fetch(`${srv.baseURL}/api/vault/x/page.html?raw=1`);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(await res.text()).toContain('<h1>hi</h1>');
  } finally { await srv.stop(); }
});

// P8 §8e: scope-aware listing. Each scope id maps to its on-disk root; the listing is
// served from there. An absent root (e.g. `archived` on a vault that never merged a
// feature) returns an empty listing (200), not a 404.
test('vault scope listing: each scope maps to its on-disk root (archived empty-state)', async () => {
  const srv = await startServer();
  try {
    fs.mkdirSync(path.join(srv.vaultDir, 'preferences'), { recursive: true });
    fs.writeFileSync(path.join(srv.vaultDir, 'preferences', 'rotate.md'), '# pref');
    fs.mkdirSync(path.join(srv.vaultDir, 'memory', 'project', 'demo'), { recursive: true });
    fs.writeFileSync(path.join(srv.vaultDir, 'memory', 'project', 'demo', 'd.md'), '# proj');

    // preferences scope surfaces the seeded note.
    const prefs = await (await fetch(`${srv.baseURL}/api/vault/scope/preferences`)).json();
    expect(prefs.scope).toBe('preferences');
    expect(prefs.entries.some((e) => e.name === 'rotate.md')).toBe(true);

    // projects scope roots at memory/project/ → lists the `demo` project dir.
    const projects = await (await fetch(`${srv.baseURL}/api/vault/scope/projects`)).json();
    expect(projects.entries.some((e) => e.name === 'demo' && e.type === 'dir')).toBe(true);

    // archived has no root on this vault → empty listing, 200 (not a 404 / crash).
    const archived = await fetch(`${srv.baseURL}/api/vault/scope/archived`);
    expect(archived.status).toBe(200);
    expect((await archived.json()).entries).toEqual([]);

    // unknown scope → 404.
    expect((await fetch(`${srv.baseURL}/api/vault/scope/bogus`)).status).toBe(404);
  } finally { await srv.stop(); }
});

// P8 §8a: plumbing files (pending.md, *.tmp) are hidden by default in BOTH the scope
// listing and a drill-down dir listing; ?system=1 reveals them.
test('vault listing hides plumbing (pending.md, *.tmp) unless ?system=1', async () => {
  const srv = await startServer();
  try {
    const sdir = path.join(srv.vaultDir, 'sessions', 'abc');
    fs.mkdirSync(sdir, { recursive: true });
    fs.writeFileSync(path.join(sdir, 'pending.md'), 'delta');
    fs.writeFileSync(path.join(sdir, 'meta.json'), '{}');
    fs.writeFileSync(path.join(sdir, 'note.md.tmp'), 'half');
    fs.writeFileSync(path.join(sdir, 'real.md'), '# real');

    // Default drill-down listing hides pending.md + *.tmp, keeps real files + meta.json.
    const def = await (await fetch(`${srv.baseURL}/api/vault/sessions/abc`)).json();
    const defNames = def.entries.map((e) => e.name);
    expect(defNames).toContain('real.md');
    expect(defNames).not.toContain('pending.md');
    expect(defNames).not.toContain('note.md.tmp');

    // ?system=1 reveals the plumbing.
    const sys = await (await fetch(`${srv.baseURL}/api/vault/sessions/abc?system=1`)).json();
    const sysNames = sys.entries.map((e) => e.name);
    expect(sysNames).toContain('pending.md');
    expect(sysNames).toContain('note.md.tmp');

    // The sessions scope listing surfaces the `abc` session dir.
    const scope = await (await fetch(`${srv.baseURL}/api/vault/scope/sessions`)).json();
    expect(scope.entries.some((e) => e.name === 'abc' && e.type === 'dir')).toBe(true);
  } finally { await srv.stop(); }
});

// P8 §3c data source: the friendly NAME the vault tree shows for a sessions/<uuid> row
// comes from /api/sessions (live ∪ dormant). A pre-boot-seeded session dir is picked up
// by rebuildWebIndex → listPersisted → /api/sessions as a dormant row carrying its name.
// (The client half — fetch → name Map → row label — is exercised in vault-ui.spec.js.)
test('vault §3c: a seeded session dir resolves to its friendly name via /api/sessions', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tower-vault-3c-'));
  const sid = '11111111-2222-3333-4444-555555555555';
  const sdir = path.join(dir, 'sessions', sid);
  fs.mkdirSync(sdir, { recursive: true });
  fs.writeFileSync(path.join(sdir, 'meta.json'), JSON.stringify({
    id: sid, name: 'auth-guard-1', slug: 'auth-guard-1', status: 'inactive', created: Date.now(),
  }));
  const srv = await startServer({ vaultDir: dir });
  try {
    const rows = await (await fetch(`${srv.baseURL}/api/sessions`)).json();
    const row = rows.find((s) => s.id === sid);
    expect(row).toBeTruthy();
    expect(row.name).toBe('auth-guard-1');
  } finally { await srv.stop(); }
});
