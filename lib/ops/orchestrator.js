// The op-agnostic ops engine: a registry of named handlers, per-scope-path lock
// table, FIFO queue, global concurrency cap, retry-with-backoff, and the
// queued -> running -> done|failed|needs-you lifecycle. Mechanical ops resolve
// their handler promise (= success); semantic ops return a never-resolving promise
// and are settled later by complete()/fail() from the localhost completion bus.
//
// The engine knows nothing op-specific: Module 5 registers `rebuild-graph` with
// scope:'global' via registerOp(name, handler) and zero engine edits. Lock + cap
// are orthogonal — cap bounds total concurrency even across non-overlapping
// scopes; the lock serializes overlapping scopes regardless of cap headroom.
const { EventEmitter } = require('events');
const crypto = require('crypto');
const { LockTable, scopeKey } = require('./locks');

const DEFAULT_BACKOFF = (n) => Math.min(30_000, 1000 * 2 ** n);

class Orchestrator extends EventEmitter {
  constructor({ cap = 2, maxRetries = 2, backoffMs = DEFAULT_BACKOFF } = {}) {
    super();
    this.cap = cap;
    this.maxRetries = maxRetries;
    this.backoffMs = backoffMs;
    this.handlers = new Map();   // name -> handler(op, orchestrator) => Promise
    this.ops = new Map();        // id -> record
    this.queue = [];             // FIFO arrival order of op ids
    this.running = new Set();    // ids currently running
    this.locks = new LockTable();
  }

  // Register a handler by op name. handler(op, orchestrator) returns a promise:
  // for mechanical ops, resolving = success; for semantic ops the promise never
  // resolves and the op is settled by complete()/fail().
  registerOp(name, handler) {
    this.handlers.set(name, handler);
  }

  get(id) { return this.ops.get(id); }

  // Enqueue an op. `scope` may be a descriptor, 'global', 'preferences', an
  // already-slashed key, or an ARRAY of any of those (multi-scope ops like
  // move/rehome-memory lock several scopes at once). Throws on an unknown name.
  enqueue({ name, scope, args = {}, triggeredBy = 'you' }) {
    if (!this.handlers.has(name)) throw new Error(`unknown op: ${name}`);
    const scopes = Array.isArray(scope) ? scope : [scope];
    const op = {
      id: crypto.randomUUID(),
      name,
      args,
      triggeredBy,
      scopeKeys: scopes.map(scopeKey),
      state: 'queued',
      retries: 0,
      log: [],
      sessionId: null,
      createdAt: Date.now(),
      startedAt: null,
      endedAt: null,
      error: null,
      appendLog: (line) => this.appendLog(op.id, line),
    };
    this.ops.set(op.id, op);
    this.queue.push(op.id);
    this._emit(op);
    this._pump();
    return op;
  }

  // Promote queued ops while there is cap headroom and their scopes are free.
  // A lock-blocked op is SKIPPED (left queued) — a later non-overlapping op can
  // still be promoted past it, but FIFO order is preserved among acquirable ops.
  _pump() {
    if (this.running.size >= this.cap) return;
    for (const id of [...this.queue]) {
      if (this.running.size >= this.cap) break;
      const op = this.ops.get(id);
      if (!op || op.state !== 'queued') continue;
      if (!this.locks.canAcquire(op.scopeKeys)) continue; // overlapping scope busy
      this._start(op);
    }
  }

  _start(op) {
    this.locks.acquire(op.id, op.scopeKeys);
    this.running.add(op.id);
    this.queue = this.queue.filter((qid) => qid !== op.id);
    op.state = 'running';
    op.startedAt = Date.now();
    this._emit(op);
    const handler = this.handlers.get(op.name);
    Promise.resolve()
      .then(() => handler(op, this))
      .then(() => this._settle(op, null))
      .catch((err) => this._settle(op, err));
  }

  // Settle a running op. Guarded so a completion-bus callback that already settled
  // the op (semantic ops) isn't double-settled by the handler promise / vice versa.
  _settle(op, err) {
    if (op.state !== 'running') return; // already settled (e.g. via complete/fail)
    this.running.delete(op.id);
    this.locks.release(op.id);
    op.endedAt = Date.now();
    if (!err) {
      op.state = 'done';
      op.error = null;
    } else {
      op.error = err && err.message ? err.message : String(err);
      if (op.retries < this.maxRetries) {
        op.retries++;
        op.state = 'queued';
        op.startedAt = null;
        op.endedAt = null;
        this._emit(op);
        const delay = this.backoffMs(op.retries);
        const requeue = () => {
          if (op.state !== 'queued') return;
          if (!this.queue.includes(op.id)) this.queue.push(op.id);
          this._pump();
        };
        if (delay > 0) { const t = setTimeout(requeue, delay); if (t.unref) t.unref(); }
        else requeue();
        return;
      }
      op.state = 'needs-you';
    }
    this._emit(op);
    this._pump();
  }

  // Public settle hooks for semantic ops, invoked from POST /api/ops/:id/complete.
  // No-op unless the op is still running (the never-resolving handler promise is
  // the "still running" sentinel).
  complete(id) {
    const op = this.ops.get(id);
    if (op && op.state === 'running') this._settle(op, null);
  }

  fail(id, msg) {
    const op = this.ops.get(id);
    if (op && op.state === 'running') this._settle(op, new Error(msg || 'op failed'));
  }

  // Re-run a terminal op. Resets the retry budget, re-queues, pumps.
  retry(id) {
    const op = this.ops.get(id);
    if (!op || (op.state !== 'needs-you' && op.state !== 'failed')) return null;
    op.retries = 0;
    op.error = null;
    op.state = 'queued';
    op.startedAt = null;
    op.endedAt = null;
    if (!this.queue.includes(op.id)) this.queue.push(op.id);
    this._emit(op);
    this._pump();
    return op;
  }

  appendLog(id, line) {
    const op = this.ops.get(id);
    if (!op) return;
    op.log.push({ at: Date.now(), line: String(line) });
    this._emit(op);
  }

  // { running, queue, recent } — running newest-started first, queue in FIFO
  // arrival order, recent (done|failed|needs-you) newest-ended first.
  list() {
    const running = [...this.running]
      .map((id) => this._public(this.ops.get(id)))
      .filter(Boolean)
      .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
    const queue = this.queue
      .map((id) => this._public(this.ops.get(id)))
      .filter((o) => o && o.state === 'queued');
    const recent = [...this.ops.values()]
      .filter((o) => o.state === 'done' || o.state === 'failed' || o.state === 'needs-you')
      .sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0))
      .map((o) => this._public(o));
    return { running, queue, recent };
  }

  // Wire-safe public projection (drops the heavy log/args internals + the
  // appendLog closure). Includes scopeKeys so the Ops page shows the scope lock.
  _public(op) {
    if (!op) return null;
    return {
      id: op.id,
      name: op.name,
      args: op.args,
      triggeredBy: op.triggeredBy,
      scopeKeys: op.scopeKeys,
      state: op.state,
      retries: op.retries,
      sessionId: op.sessionId,
      error: op.error,
      createdAt: op.createdAt,
      startedAt: op.startedAt,
      endedAt: op.endedAt,
      log: op.log,
    };
  }

  _emit(op) {
    this.emit('op', this._public(op));
  }
}

module.exports = { Orchestrator };
