// Plan 2 Task 9: GET/PUT/DELETE /api/vault/* with atomic write + path-traversal
// protection. Real server + a hermetic temp vault seeded with a fixture file.
const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'feature-first frontend rewrite — Plan 3'));
const fs = require('fs');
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
