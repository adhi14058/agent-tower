// Theme 2b — Task 1 (server): vault tree mutations over REST.
// Drives the REAL server (helpers/server) against a hermetic vault. Asserts that
// mkdir (POST) + move (PATCH) work for freeform files/folders, and that the
// structural-lock guard (isStructural) rejects every mutating verb on web.json,
// any meta.json/digest.md, and the scope root dirs.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server');

async function req(b, method, p, body) {
  const r = await fetch(`${b}${p}`, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
}

test('vault mutations: mkdir + move freeform files; structural files are locked', async () => {
  const srv = await startServer();
  try {
    // create a freeform folder + file
    expect((await req(srv.baseURL, 'POST', '/api/vault/scratch')).status).toBe(200);
    expect((await req(srv.baseURL, 'PUT', '/api/vault/scratch/a.md', { content: '# a' })).status).toBe(200);
    expect(fs.existsSync(path.join(srv.vaultDir, 'scratch', 'a.md'))).toBe(true);

    // move it
    expect((await req(srv.baseURL, 'PATCH', '/api/vault/scratch/a.md', { to: 'scratch/b.md' })).status).toBe(200);
    expect(fs.existsSync(path.join(srv.vaultDir, 'scratch', 'b.md'))).toBe(true);
    expect(fs.existsSync(path.join(srv.vaultDir, 'scratch', 'a.md'))).toBe(false);

    // structural files/dirs are locked for every mutating verb
    expect((await req(srv.baseURL, 'PUT', '/api/vault/web.json', { content: '{}' })).status).toBe(403);
    fs.mkdirSync(path.join(srv.vaultDir, 'sessions', 'x'), { recursive: true });
    fs.writeFileSync(path.join(srv.vaultDir, 'sessions', 'x', 'meta.json'), '{"id":"x"}');
    expect((await req(srv.baseURL, 'DELETE', '/api/vault/sessions/x/meta.json')).status).toBe(403);
    expect((await req(srv.baseURL, 'PATCH', '/api/vault/sessions', { to: 'sess2' })).status).toBe(403);
  } finally { await srv.stop(); }
});

test('vault mutations: digest.md + memory scope roots are locked; freeform notes mutate', async () => {
  const srv = await startServer();
  try {
    // A scope digest is structural (read-only) for every mutating verb.
    fs.mkdirSync(path.join(srv.vaultDir, 'memory', 'project', 'demo'), { recursive: true });
    fs.writeFileSync(path.join(srv.vaultDir, 'memory', 'project', 'demo', 'digest.md'), '# d');
    expect((await req(srv.baseURL, 'PUT', '/api/vault/memory/project/demo/digest.md', { content: 'x' })).status).toBe(403);
    expect((await req(srv.baseURL, 'DELETE', '/api/vault/memory/project/demo/digest.md')).status).toBe(403);

    // The memory/feature + memory/project scope roots are locked.
    expect((await req(srv.baseURL, 'POST', '/api/vault/memory/project')).status).toBe(403);
    expect((await req(srv.baseURL, 'PATCH', '/api/vault/memory/feature', { to: 'memory/feat2' })).status).toBe(403);

    // But a freeform note INSIDE a memory scope mutates freely (only meta/digest/roots are locked).
    expect((await req(srv.baseURL, 'PUT', '/api/vault/memory/project/demo/note.md', { content: '# n' })).status).toBe(200);
    expect((await req(srv.baseURL, 'PATCH', '/api/vault/memory/project/demo/note.md', { to: 'memory/project/demo/note2.md' })).status).toBe(200);
    expect(fs.existsSync(path.join(srv.vaultDir, 'memory', 'project', 'demo', 'note2.md'))).toBe(true);
    expect((await req(srv.baseURL, 'DELETE', '/api/vault/memory/project/demo/note2.md')).status).toBe(200);
  } finally { await srv.stop(); }
});

test('vault mutations: traversal + missing-source guards', async () => {
  const srv = await startServer();
  try {
    // mkdir that escapes the vault root via an ENCODED ../ segment is rejected (403,
    // not 500). (A literal /../ in the URL is collapsed client-side before it reaches
    // the server, so the encoded form is what actually exercises safeResolve.)
    expect((await req(srv.baseURL, 'POST', '/api/vault/%2e%2e%2fescape')).status).toBe(403);
    // A move whose DESTINATION escapes the root (body-side ../) is rejected (403).
    expect((await req(srv.baseURL, 'POST', '/api/vault/scratch')).status).toBe(200);
    expect((await req(srv.baseURL, 'PUT', '/api/vault/scratch/x.md', { content: 'x' })).status).toBe(200);
    expect((await req(srv.baseURL, 'PATCH', '/api/vault/scratch/x.md', { to: '../escape.md' })).status).toBe(403);
    // move of a non-existent source is a 404.
    expect((await req(srv.baseURL, 'PATCH', '/api/vault/nope.md', { to: 'still-nope.md' })).status).toBe(404);
  } finally { await srv.stop(); }
});
