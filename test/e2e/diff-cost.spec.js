// Module 5: git diff/stage/commit over a REAL temp git repo, and transcript cost.
// Out-of-process against the real server.js. A session's cwd is its spawn `path`,
// so we point one at a temp repo; the cost route resolves the session's transcriptId
// (an absolute path is accepted as-is) and prices fixture usage against the table.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer } = require('../helpers/server');

async function post(baseURL, p, body) {
  const res = await fetch(`${baseURL}${p}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function get(baseURL, p) {
  const res = await fetch(`${baseURL}${p}`);
  return { status: res.status, json: await res.json().catch(() => null) };
}

function gitInit(dir) {
  const run = (args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' });
  run(['init', '-q']);
  run(['config', 'user.email', 'test@example.com']);
  run(['config', 'user.name', 'Test']);
  run(['config', 'commit.gpgsign', 'false']);
  return run;
}

test('diff/stage/commit: a real temp git repo wired to a session', async () => {
  const srv = await startServer();
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-repo-'));
  try {
    const run = gitInit(repo);
    fs.writeFileSync(path.join(repo, 'tracked.txt'), 'one\n');
    run(['add', 'tracked.txt']);
    run(['commit', '-q', '-m', 'initial']);
    // Modify the tracked file (unstaged) and add an untracked file.
    fs.writeFileSync(path.join(repo, 'tracked.txt'), 'one\ntwo\n');
    fs.writeFileSync(path.join(repo, 'untracked.txt'), 'new\n');

    // Wire a session whose cwd is the repo (cmd 'cat' = harmless deterministic PTY).
    const sess = await post(srv.baseURL, '/api/sessions', { path: repo, cmd: 'cat' });
    expect(sess.status).toBe(201);
    const id = sess.json.id;

    // Initial diff: tracked is unstaged-modified; untracked shows untracked:true.
    let diff = await get(srv.baseURL, `/api/sessions/${id}/diff`);
    expect(diff.status).toBe(200);
    expect(diff.json.isRepo).toBe(true);
    const tracked = diff.json.files.find((f) => f.path === 'tracked.txt');
    const untracked = diff.json.files.find((f) => f.path === 'untracked.txt');
    expect(tracked).toBeTruthy();
    expect(tracked.staged).toBe(false);
    expect(untracked.untracked).toBe(true);
    expect(diff.json.unstaged.text).toContain('+two');

    // Stage tracked.txt -> shows staged.
    const staged = await post(srv.baseURL, `/api/sessions/${id}/stage`, { path: 'tracked.txt' });
    expect(staged.status).toBe(200);
    diff = await get(srv.baseURL, `/api/sessions/${id}/diff`);
    const trackedAfter = diff.json.files.find((f) => f.path === 'tracked.txt');
    expect(trackedAfter.staged).toBe(true);
    expect(diff.json.staged.text).toContain('+two');

    // Commit -> git log has the commit (asserted via git -C in the test).
    const committed = await post(srv.baseURL, `/api/sessions/${id}/commit`, { message: 'add two' });
    expect(committed.status).toBe(200);
    expect(committed.json.ok).toBe(true);
    expect(committed.json.sha).toMatch(/^[0-9a-f]{40}$/);
    const subject = execFileSync('git', ['-C', repo, 'log', '-1', '--pretty=%s'], { encoding: 'utf8' }).trim();
    expect(subject).toBe('add two');

    // Empty message -> 400.
    const empty = await post(srv.baseURL, `/api/sessions/${id}/commit`, { message: '' });
    expect(empty.status).toBe(400);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    await srv.stop();
  }
});

test('diff: a session whose cwd is NOT a git repo degrades to { isRepo:false }', async () => {
  const srv = await startServer();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-norepo-'));
  try {
    const sess = await post(srv.baseURL, '/api/sessions', { path: dir, cmd: 'cat' });
    const diff = await get(srv.baseURL, `/api/sessions/${sess.json.id}/diff`);
    expect(diff.status).toBe(200);
    expect(diff.json.isRepo).toBe(false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    await srv.stop();
  }
});

test('cost: a fixture transcript with usage prices to a numeric total; a no-usage transcript -> available:false', async () => {
  const srv = await startServer();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-cost-'));
  try {
    // Fixture transcript with usage on assistant message records. Model is a real
    // price-table key so it prices. Hand-computable: input 1000, output 500,
    // cacheRead 200, cacheWrite 100 against claude-sonnet-4-0 (3/15/0.3/3.75 per 1M).
    const withUsage = path.join(dir, 'usage.jsonl');
    fs.writeFileSync(withUsage, [
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' } }),
      JSON.stringify({ type: 'assistant', message: { role: 'assistant', model: 'claude-sonnet-4-0', usage: { input_tokens: 600, output_tokens: 300, cache_read_input_tokens: 200, cache_creation_input_tokens: 100 } } }),
      JSON.stringify({ type: 'assistant', message: { role: 'assistant', model: 'claude-sonnet-4-0', usage: { input_tokens: 400, output_tokens: 200 } } }),
    ].join('\n'));

    const noUsage = path.join(dir, 'nousage.jsonl');
    fs.writeFileSync(noUsage, [
      JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' } }),
      JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: 'no usage here' } }),
    ].join('\n'));

    // Hand-computed expected cost: summed input=1000, output=500, cacheRead=200, cacheWrite=100.
    // (1000*3 + 500*15 + 200*0.3 + 100*3.75) / 1e6 = (3000 + 7500 + 60 + 375)/1e6 = 10935/1e6
    const expected = Number((10935 / 1e6).toFixed(4));

    const sess = await post(srv.baseURL, '/api/sessions', { path: dir, cmd: 'cat' });
    const id = sess.json.id;
    // Set the session's transcript to the absolute fixture path (the resolver accepts it).
    await post(srv.baseURL, `/api/sessions/${id}/transcript`, { transcriptId: withUsage });

    const cost = await get(srv.baseURL, `/api/sessions/${id}/cost`);
    expect(cost.status).toBe(200);
    expect(cost.json.available).toBe(true);
    expect(cost.json.model).toBe('claude-sonnet-4-0');
    expect(cost.json.usage).toMatchObject({ input: 1000, output: 500, cacheRead: 200, cacheWrite: 100 });
    expect(typeof cost.json.costUsd).toBe('number');
    expect(cost.json.costUsd).toBeCloseTo(expected, 6);

    // No-usage transcript -> available:false with a reason.
    const sess2 = await post(srv.baseURL, '/api/sessions', { path: dir, cmd: 'cat' });
    await post(srv.baseURL, `/api/sessions/${sess2.json.id}/transcript`, { transcriptId: noUsage });
    const cost2 = await get(srv.baseURL, `/api/sessions/${sess2.json.id}/cost`);
    expect(cost2.json.available).toBe(false);
    expect(cost2.json.reason).toBeTruthy();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    await srv.stop();
  }
});
