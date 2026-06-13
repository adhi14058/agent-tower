// Phase 2 — running-log capture + per-turn delta enqueue + cursor + routing + the
// pendingMemory/pendingCount indicators (plan 2026-06-13-2 §5). Pure REST + on-disk
// (cat CMD); no live claude.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server');

const CWD = process.cwd();
async function api(b, m, p, body) {
  const res = await fetch(`${b}${p}`, { method: m, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const post = (b, p, body) => api(b, 'POST', p, body || {});
const get = (b, p) => api(b, 'GET', p);
async function newSession(b, extra) {
  const r = await post(b, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) });
  expect(r.status).toBe(201);
  return r.json;
}
const readPending = (srv, id) => { try { return fs.readFileSync(path.join(srv.vaultDir, 'sessions', id, 'pending.md'), 'utf8'); } catch { return ''; } };
const readMeta = (srv, id) => JSON.parse(fs.readFileSync(path.join(srv.vaultDir, 'sessions', id, 'meta.json'), 'utf8'));

test('1: remember writes a note with session provenance + rebuilds the feature digest', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const r = await post(srv.baseURL, '/api/memory', { sessionId: s.id, scope: 'feature', text: 'chose JWT' });
    expect(r.status).toBe(200);
    expect(r.json.key).toBe('auth');
    const noteFile = path.join(srv.vaultDir, r.json.notePath);
    const note = fs.readFileSync(noteFile, 'utf8');
    expect(note).toMatch(/session: "/);           // provenance persisted
    expect(note).toContain(s.id);
    const digest = fs.readFileSync(path.join(srv.vaultDir, 'features', 'auth', 'digest.md'), 'utf8');
    expect(digest).toMatch(/as of .+ · 1 notes/);
    expect(digest).toContain('chose JWT');
  } finally { await srv.stop(); }
});

test('1b: running-log list endpoint — newest-first, provenance, no sessionId required', async () => {
  const srv = await startServer();
  try {
    const s1 = await newSession(srv.baseURL, { feature: 'Auth' });
    const s2 = await newSession(srv.baseURL, { feature: 'Auth' });
    await post(srv.baseURL, '/api/memory', { sessionId: s1.id, scope: 'feature', text: 'first fact' });
    await post(srv.baseURL, '/api/memory', { sessionId: s2.id, scope: 'feature', text: 'second fact' });
    const log = (await get(srv.baseURL, '/api/memory/feature/log?key=auth')).json;
    expect(log.notes.length).toBe(2);
    expect(log.notes[0].title).toContain('second fact'); // newest first
    expect(log.notes[0].sessionId).toBe(s2.id);
    expect(log.archivedCount).toBe(0);
  } finally { await srv.stop(); }
});

test('2: a feature delta is enqueued to peers, not the writer; other features get nothing', async () => {
  const srv = await startServer();
  try {
    const s1 = await newSession(srv.baseURL, { feature: 'Auth' });
    const s2 = await newSession(srv.baseURL, { feature: 'Auth' });
    const other = await newSession(srv.baseURL, { feature: 'Billing' });
    await post(srv.baseURL, '/api/memory', { sessionId: s1.id, scope: 'feature', text: 'chose JWT' });
    expect(readPending(srv, s2.id)).toContain('chose JWT');   // peer got it
    expect(readPending(srv, s1.id)).toBe('');                  // writer did NOT
    expect(readPending(srv, other.id)).toBe('');               // different feature: nothing
  } finally { await srv.stop(); }
});

test('3: cursor advances on delivery — one delta per note, idempotent', async () => {
  const srv = await startServer();
  try {
    const s1 = await newSession(srv.baseURL, { feature: 'Auth' });
    const s2 = await newSession(srv.baseURL, { feature: 'Auth' });
    const r = await post(srv.baseURL, '/api/memory', { sessionId: s1.id, scope: 'feature', text: 'fact one' });
    const noteId = path.basename(r.json.notePath, '.md');
    const pending = readPending(srv, s2.id);
    expect((pending.match(/^- /gm) || []).length).toBe(1);     // exactly one line
    expect(readMeta(srv, s2.id).memCursor['feature:auth']).toBe(noteId); // cursor at the note
  } finally { await srv.stop(); }
});

test('4: a project delta routes only to sessions with the matching project pseg', async () => {
  const srv = await startServer();
  try {
    const s1 = await newSession(srv.baseURL, { feature: 'Auth' }); // project = repo pseg
    const s2 = await newSession(srv.baseURL, { feature: 'Billing' }); // same project (same cwd)
    await post(srv.baseURL, '/api/memory', { sessionId: s1.id, scope: 'project', text: 'repo-wide fact' });
    // s2 shares the project pseg (same cwd) → gets it even though a different feature
    expect(readPending(srv, s2.id)).toContain('repo-wide fact');
  } finally { await srv.stop(); }
});

test('4b: cross-project added-dir delta requires shareMemory===true (default-off leak guard)', async () => {
  const os = require('os');
  const peerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-peerproj-'));
  const srv = await startServer();
  try {
    const writer = await newSession(srv.baseURL, { feature: 'Auth' });   // project = repo pseg
    const writerPseg = writer.project;
    const peer = await newSession(srv.baseURL, { path: peerDir, feature: 'Billing' }); // DIFFERENT pseg
    expect(peer.project).not.toBe(writerPseg);
    await post(srv.baseURL, `/api/sessions/${peer.id}/add-dir`, { dir: CWD }); // added_dir maps to writerPseg

    // shareMemory OFF (default): a project write to writerPseg does NOT reach the peer
    await post(srv.baseURL, '/api/memory', { sessionId: writer.id, scope: 'project', text: 'leak-test fact' });
    expect(readPending(srv, peer.id)).toBe(''); // leak guard: default-off blocks cross-project

    // shareMemory ON: the same write DOES reach the added-dir peer
    await post(srv.baseURL, `/api/sessions/${peer.id}/share-memory`, { value: true });
    await post(srv.baseURL, '/api/memory', { sessionId: writer.id, scope: 'project', text: 'shared-on fact' });
    expect(readPending(srv, peer.id)).toContain('shared-on fact');
  } finally { await srv.stop(); fs.rmSync(peerDir, { recursive: true, force: true }); }
});

test('11: pendingMemory + pendingCount surface on the session summary', async () => {
  const srv = await startServer();
  try {
    const s1 = await newSession(srv.baseURL, { feature: 'Auth' });
    const s2 = await newSession(srv.baseURL, { feature: 'Auth' });
    await post(srv.baseURL, '/api/memory', { sessionId: s1.id, scope: 'feature', text: 'fact A' });
    await post(srv.baseURL, '/api/memory', { sessionId: s1.id, scope: 'feature', text: 'fact B' });
    let list = (await get(srv.baseURL, '/api/sessions')).json;
    let row = list.find((x) => x.id === s2.id);
    expect(row.pendingMemory).toBe(true);
    expect(row.pendingCount).toBe(2);
    // delivering via /prompt clears them
    await post(srv.baseURL, `/api/sessions/${s2.id}/prompt`, {});
    list = (await get(srv.baseURL, '/api/sessions')).json;
    row = list.find((x) => x.id === s2.id);
    expect(row.pendingMemory).toBe(false);
    expect(row.pendingCount).toBe(0);
  } finally { await srv.stop(); }
});
