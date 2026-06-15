// Phase 2 — injection: the /prompt clear-on-read seam, the UserPromptSubmit hook, the
// 3-layer SessionStart block (no session layer) + cross-project digest, the §17 startup
// backstop, and the MCP scope enum (plan 2026-06-13-2 §5). Pure REST + the real hook
// script (cat CMD); no live claude.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer } = require('../helpers/server');

const CWD = process.cwd();
const HOOK = path.join(__dirname, '..', '..', 'hooks', 'user-prompt-submit.sh');
async function api(b, m, p, body) {
  const res = await fetch(`${b}${p}`, { method: m, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const post = (b, p, body) => api(b, 'POST', p, body || {});
async function newSession(b, extra) {
  const r = await post(b, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) });
  expect(r.status).toBe(201);
  return r.json;
}
const pendingFile = (srv, id) => path.join(srv.vaultDir, 'sessions', id, 'pending.md');
const seedDigest = (srv, rel, body) => {
  const f = path.join(srv.vaultDir, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, `as of 2026-01-01T00:00:00.000Z · 1 notes\n\n${body}\n`);
};

test('5: POST /prompt returns + clears the pending deltas, marks working', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    fs.writeFileSync(pendingFile(srv, s.id), '- **[feature memory · auth]** decided X — why\n');
    const r = await post(srv.baseURL, `/api/sessions/${s.id}/prompt`, {});
    expect(r.json.additionalContext).toContain('decided X');
    expect(r.json.status).toBe('working');
    expect(fs.readFileSync(pendingFile(srv, s.id), 'utf8')).toBe(''); // cleared
    // a second prompt has nothing
    const r2 = await post(srv.baseURL, `/api/sessions/${s.id}/prompt`, {});
    expect(r2.json.additionalContext).toBe('');
  } finally { await srv.stop(); }
});

test('6: UserPromptSubmit hook emits additionalContext; dead bus degrades to empty', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    fs.writeFileSync(pendingFile(srv, s.id), '- **[feature memory · auth]** hooked fact — yes\n');
    const out = execFileSync('bash', [HOOK], {
      input: '{}',
      env: { ...process.env, TOWER_NOTIFY_URL: srv.baseURL, TOWER_SESSION: s.id },
    }).toString();
    const json = JSON.parse(out);
    expect(json.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
    expect(json.hookSpecificOutput.additionalContext).toContain('hooked fact');

    // dead bus → empty stdout (degrade, never throws)
    const out2 = execFileSync('bash', [HOOK], {
      input: '{}',
      env: { ...process.env, TOWER_NOTIFY_URL: 'http://127.0.0.1:1', TOWER_SESSION: s.id },
    }).toString();
    expect(out2.trim()).toBe('');
  } finally { await srv.stop(); }
});

test('7: SessionStart context = standing instruction + 3 stacked digests (no session layer)', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedDigest(srv, 'preferences/digest.md', 'PREF: tabs not spaces');
    seedDigest(srv, `memory/project/${s.project}/digest.md`, 'PROJ: monorepo');
    seedDigest(srv, 'features/auth/digest.md', 'FEAT: JWT chosen');
    const r = await post(srv.baseURL, `/api/sessions/${s.id}/transcript`, { transcriptId: 't1', source: 'startup' });
    const ctx = r.json.context;
    expect(ctx).toContain('Capture once per turn');     // standing instruction (§7a PREAMBLE)
    expect(ctx).toContain('never write the same fact to two scopes'); // §7a routing rule
    expect(ctx).toContain('## about this workspace (Agent Tower)');   // §7b self-awareness primer (default on)
    expect(ctx).toContain('## preferences');
    expect(ctx).toContain(`## project · ${s.project}`);
    expect(ctx).toContain('## feature · auth');
    expect(ctx).not.toMatch(/## session/);              // NO session layer
    // precedence order preferences → project → feature
    expect(ctx.indexOf('## preferences')).toBeLessThan(ctx.indexOf('## project'));
    expect(ctx.indexOf('## project')).toBeLessThan(ctx.indexOf('## feature'));

    // a missing layer is OMITTED: a session in a feature with NO feature digest drops that
    // layer (but still gets the shared preferences + project digests).
    const bare = await newSession(srv.baseURL, { feature: 'Bare' }); // no features/bare/digest.md
    const r2 = await post(srv.baseURL, `/api/sessions/${bare.id}/transcript`, { transcriptId: 'tb', source: 'startup' });
    expect(r2.json.context).toContain('## preferences');     // shared global layer present
    expect(r2.json.context).not.toContain('## feature · bare'); // missing feature layer omitted
  } finally { await srv.stop(); }
});

test('7b: cross-project digest injected when shareMemory + an added dir maps to a tracked project', async () => {
  const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-otherproj-'));
  const srv = await startServer();
  try {
    const owner = await newSession(srv.baseURL, { path: otherDir, feature: 'X' }); // registers otherDir's project
    seedDigest(srv, `memory/project/${owner.project}/digest.md`, 'OTHER: shared insight');

    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    await post(srv.baseURL, `/api/sessions/${s.id}/add-dir`, { dir: otherDir });
    await post(srv.baseURL, `/api/sessions/${s.id}/share-memory`, { value: true });
    const r = await post(srv.baseURL, `/api/sessions/${s.id}/transcript`, { transcriptId: 't2', source: 'startup' });
    expect(r.json.context).toContain(`## shared · ${owner.project}`);
    expect(r.json.context).toContain('shared insight');
  } finally { await srv.stop(); fs.rmSync(otherDir, { recursive: true, force: true }); }
});

test('8: §17 backstop — startup/resume folds + clears pending into the SessionStart block', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    fs.writeFileSync(pendingFile(srv, s.id), '- **[feature memory · auth]** backstop fact — kept\n');
    const r = await post(srv.baseURL, `/api/sessions/${s.id}/transcript`, { transcriptId: 't3', source: 'resume' });
    expect(r.json.context).toContain('pending memory updates');
    expect(r.json.context).toContain('backstop fact');
    expect(fs.readFileSync(pendingFile(srv, s.id), 'utf8')).toBe(''); // cleared after folding
  } finally { await srv.stop(); }
});

test('8b: §7b self-awareness primer is injected by default and omitted when selfAwareness off', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    // default on → primer present (key on a primer-UNIQUE phrase; list_siblings/open_picker are
    // not in the PREAMBLE, so they discriminate the primer from the capture preamble).
    const on = await post(srv.baseURL, `/api/sessions/${s.id}/transcript`, { transcriptId: 'sa1', source: 'startup' });
    expect(on.json.context).toContain('## about this workspace (Agent Tower)');
    expect(on.json.context).toContain('list_siblings');
    expect(on.json.context).toContain('open_picker');
    // toggle off → primer omitted; the capture preamble (gated separately) is unaffected
    await api(srv.baseURL, 'PATCH', '/api/settings', { selfAwareness: false });
    const off = await post(srv.baseURL, `/api/sessions/${s.id}/transcript`, { transcriptId: 'sa2', source: 'startup' });
    expect(off.json.context).not.toContain('## about this workspace (Agent Tower)');
    expect(off.json.context).toContain('Capture once per turn'); // PREAMBLE still present (perTurnCapture on)
  } finally { await srv.stop(); }
});

test('9: MCP remember enum drops session → [feature, project]; recall adds preferences', () => {
  const { TOOLS } = require('../../mcp/tower-mcp');
  const remember = TOOLS.find((t) => t.name === 'remember');
  const recall = TOOLS.find((t) => t.name === 'recall');
  expect(remember.inputSchema.properties.scope.enum).toEqual(['feature', 'project']);
  expect(remember.inputSchema.properties.scope.enum).not.toContain('session');
  expect(recall.inputSchema.properties.scope.enum).toEqual(['feature', 'project', 'preferences']);
  expect(recall.inputSchema.properties.scope.enum).not.toContain('session');
});
