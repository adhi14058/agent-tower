// Module 4 ops orchestrator: lock-serialization, concurrency cap, retry→needs-you,
// and the scope-path lock substrate. IN-PROCESS (requires the real lib directly with
// a controllable handler) because the harness boots server.js as a child process —
// no monkeypatch reaches the orchestrator inside it. The endpoint-level lock
// serialization is additionally asserted out-of-process in ops-mechanical.spec.js.
const { test, expect } = require('@playwright/test');
const { LockTable, scopesOverlap, scopeKey } = require('../../lib/ops/locks');
const { Orchestrator } = require('../../lib/ops/orchestrator');

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

test('locks: scopeKey + segment-wise overlap + ordered acquisition', () => {
  expect(scopeKey({ project: 'api', feature: 'Auth', session: 'S1' })).toBe('api/Auth/S1');
  expect(scopeKey('global')).toBe('global');
  expect(scopesOverlap('api/Auth', 'api/Auth/S1')).toBe(true);   // ancestor/descendant
  expect(scopesOverlap('api/Auth', 'api/AuthV2')).toBe(false);   // NOT a string-prefix bug
  expect(scopesOverlap('global', 'preferences')).toBe(true);     // global blocks everything

  const t = new LockTable();
  t.acquire('op1', ['api/Auth']);
  expect(t.canAcquire(['api/Auth/S1'])).toBe(false);             // child blocked by parent
  expect(t.canAcquire(['api/Refactor'])).toBe(true);             // sibling free
  expect(t.acquire('op2', ['api/Refactor', 'api/Auth-x'])).toEqual(['api/Auth-x', 'api/Refactor']); // sorted
  t.release('op1');
  expect(t.canAcquire(['api/Auth/S1'])).toBe(true);              // freed after release
});

test('orchestrator: two ops contending the SAME scope serialize (one running, one queued); then both complete', async () => {
  const o = new Orchestrator({ cap: 5, maxRetries: 2, backoffMs: () => 0 });
  const R = {};
  o.registerOp('slow', (op) => new Promise((res) => { R[op.id] = res; }));

  const a = o.enqueue({ name: 'slow', scope: { project: 'api', feature: 'Auth' } });
  const b = o.enqueue({ name: 'slow', scope: { project: 'api', feature: 'Auth', session: 'S1' } }); // overlaps a

  await tick();
  expect(o.get(a.id).state).toBe('running');
  expect(o.get(b.id).state).toBe('queued');   // LOCK SERIALIZES overlapping scopes

  R[a.id]();                                   // a completes -> releases the lock
  await tick();
  expect(o.get(a.id).state).toBe('done');
  expect(o.get(b.id).state).toBe('running');   // b promoted after a released

  R[b.id]();
  await tick();
  expect(o.get(b.id).state).toBe('done');
});

test('orchestrator: a DIFFERENT scope runs concurrently up to the cap; the cap caps total concurrency', async () => {
  const o = new Orchestrator({ cap: 2, backoffMs: () => 0 });
  const R = {};
  o.registerOp('slow', (op) => new Promise((res) => { R[op.id] = res; }));

  const a = o.enqueue({ name: 'slow', scope: 'a' });
  const b = o.enqueue({ name: 'slow', scope: 'b' });   // different scope -> concurrent
  const c = o.enqueue({ name: 'slow', scope: 'c' });   // 3rd, but cap is 2

  await tick();
  expect(o.get(a.id).state).toBe('running');
  expect(o.get(b.id).state).toBe('running');           // non-overlapping run concurrently
  expect(o.get(c.id).state).toBe('queued');            // CAP caps total concurrency

  R[a.id]();
  await tick();
  expect(o.get(c.id).state).toBe('running');           // promoted once cap headroom opens
});

test('orchestrator: a failing op retries then goes needs-you; retry() re-runs it', async () => {
  const o = new Orchestrator({ cap: 2, maxRetries: 2, backoffMs: () => 0 });
  let attempts = 0;
  o.registerOp('bad', () => { attempts++; return Promise.reject(new Error('boom')); });

  const op = o.enqueue({ name: 'bad', scope: 'x' });
  await tick(30);
  expect(o.get(op.id).state).toBe('needs-you');        // failed -> retried -> needs-you
  expect(o.get(op.id).retries).toBe(2);                // exhausted the budget
  expect(attempts).toBe(3);                            // initial + 2 retries

  const r = o.retry(op.id);
  expect(r).toBeTruthy();
  expect(o.get(op.id).retries).toBe(0);                // budget reset on manual retry
  await tick(30);
  expect(o.get(op.id).state).toBe('needs-you');        // still fails, lands back in needs-you
  expect(attempts).toBe(6);
});

test('orchestrator: enqueue throws on an unknown op name', () => {
  const o = new Orchestrator({});
  expect(() => o.enqueue({ name: 'nope', scope: 'x' })).toThrow(/unknown op: nope/);
});

test('orchestrator: semantic-style handler never self-resolves; complete() settles it', async () => {
  const o = new Orchestrator({ cap: 2, backoffMs: () => 0 });
  o.registerOp('sem', () => new Promise(() => {}));    // never resolves
  const op = o.enqueue({ name: 'sem', scope: 's' });
  await tick();
  expect(o.get(op.id).state).toBe('running');
  o.complete(op.id);                                   // the localhost callback settles it
  await tick();
  expect(o.get(op.id).state).toBe('done');
});
