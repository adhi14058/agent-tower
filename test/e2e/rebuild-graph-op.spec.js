// Module 5: the rebuild-graph op. The handler's branches (idle-gate defer vs.
// spawn-one-session-and-wait) are tested IN-PROCESS with injected stubs, mirroring
// ops-orchestrator.spec.js — the harness boots server.js as a CHILD process, so a
// stubbed spawnSession/isVaultIdle/enqueue can't reach the orchestrator inside it.
// A single OUT-OF-PROCESS probe then confirms server.js actually registered the op.
const fs = require('fs');
const os = require('os');
const path = require('path');
// The in-process handler calls ensureGraphifyignore(VAULT_ROOT). paths.js captures
// VAULT_ROOT from TOWER_VAULT_DIR at first require, so point it at a hermetic temp
// dir BEFORE requiring rebuildGraph/paths — otherwise the unit test would touch the
// real ~/.agent-tower/vault.
process.env.TOWER_VAULT_DIR = process.env.TOWER_VAULT_DIR
  || fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-rg-vault-'));
const { test, expect } = require('@playwright/test');
const { Orchestrator } = require('../../lib/ops/orchestrator');
const { makeRebuildGraphHandler } = require('../../lib/rebuildGraph');
const { VAULT_ROOT } = require('../../lib/vault/paths');
const { startServer } = require('../helpers/server');

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

function makeStubs({ idle }) {
  const spawned = [];
  const enqueued = [];
  const writes = [];
  const spawnSession = (descriptor) => {
    const id = `sess-${spawned.length + 1}`;
    spawned.push({ id, descriptor });
    return { id, pty: { write: (data) => writes.push(data) } };
  };
  const enqueue = (o) => { enqueued.push(o); return { id: `enq-${enqueued.length}` }; };
  return { spawnSession, enqueue, writes, spawned, enqueued, isVaultIdle: () => idle };
}

test('rebuild-graph (idle): spawns ONE internal session under the global lock, stays running until POST /complete settles it', async () => {
  const o = new Orchestrator({ cap: 3, backoffMs: () => 0 });
  const stubs = makeStubs({ idle: true });
  o.registerOp('rebuild-graph', makeRebuildGraphHandler({
    spawnSession: stubs.spawnSession,
    notifyUrl: 'http://127.0.0.1:9999',
    isVaultIdle: stubs.isVaultIdle,
    enqueue: stubs.enqueue,
  }));

  const op = o.enqueue({ name: 'rebuild-graph', scope: 'global' });
  await tick();

  // Still running (never-self-resolving promise) — settled only by complete()/fail().
  expect(o.get(op.id).state).toBe('running');

  // Exactly one internal session, cwd = VAULT_ROOT, with the TOWER_OP_* env.
  expect(stubs.spawned.length).toBe(1);
  const d = stubs.spawned[0].descriptor;
  expect(d.path).toBe(VAULT_ROOT);
  expect(d.name).toBe('internal');
  expect(d.env.TOWER_OP_ID).toBe(op.id);
  expect(d.env.TOWER_NOTIFY_URL).toBe('http://127.0.0.1:9999');
  expect(JSON.parse(d.env.TOWER_OP_ARGS)).toHaveProperty('fanoutCap');

  // The PTY received the /graphify --update prompt with the fan-out instruction.
  expect(stubs.writes.length).toBe(1);
  expect(stubs.writes[0]).toContain('/graphify --update');
  expect(stubs.writes[0]).toContain('cap parallel extraction subagents');
  expect(stubs.writes[0]).toContain('/api/ops/$TOWER_OP_ID/complete');

  // op.sessionId wired to the watch terminal.
  expect(o.get(op.id).sessionId).toBe('sess-1');

  // Simulated POST /api/ops/:id/complete {ok:true} settles it.
  o.complete(op.id);
  await tick();
  expect(o.get(op.id).state).toBe('done');

  // No re-enqueue happened on the idle path.
  expect(stubs.enqueued.length).toBe(0);
});

test('rebuild-graph (not idle): defers — logs, re-enqueues itself scope:global, releases the lock (no spawn)', async () => {
  const o = new Orchestrator({ cap: 3, backoffMs: () => 0 });
  const stubs = makeStubs({ idle: false });
  o.registerOp('rebuild-graph', makeRebuildGraphHandler({
    spawnSession: stubs.spawnSession,
    notifyUrl: 'http://127.0.0.1:9999',
    isVaultIdle: stubs.isVaultIdle,
    enqueue: stubs.enqueue,
    retryMs: 10, // near-zero defer delay so the re-enqueue is observable fast
  }));

  const op = o.enqueue({ name: 'rebuild-graph', scope: 'global' });
  await tick();

  // The handler resolved (lock released) — the op is 'done', NOT still running.
  expect(o.get(op.id).state).toBe('done');
  // No session was spawned on the defer path.
  expect(stubs.spawned.length).toBe(0);
  // A defer log was appended.
  expect(o.get(op.id).log.some((l) => /not idle/.test(l.line))).toBe(true);

  // The deferred re-enqueue (scope:'global') fired after the retry delay.
  await tick(40);
  expect(stubs.enqueued.length).toBe(1);
  expect(stubs.enqueued[0]).toMatchObject({ name: 'rebuild-graph', scope: 'global' });
});

test('rebuild-graph is registered in server.js with scope:global (POST /api/ops accepts it; idle gate defers on a busy vault)', async () => {
  // CMD='cat' (harness default) + a fresh temp vault. The server writes its own
  // .graphifyignore/web.json at boot, so the real isVaultIdle sees a recent write and
  // takes the DEFER branch — confirming both the registration AND the idle gate
  // without running graphify. (A non-registered op would 400 "unknown op".)
  const srv = await startServer({ env: { TOWER_GRAPH_IDLE_MS: '999999999' } });
  try {
    const res = await fetch(`${srv.baseURL}/api/ops`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'rebuild-graph', scope: 'global' }),
    });
    expect(res.status).toBe(201);
    const op = await res.json();
    expect(op.name).toBe('rebuild-graph');
    expect(op.scopeKeys).toContain('global');
  } finally {
    await srv.stop();
  }
});
