import path from 'path';
import fs from 'fs';
import { REPO_ROOT, PORT, DEFAULT_CMD, tokenize } from '../config';
import { sessions, spawnSession } from '../registry';
import { broadcastAll } from '../broadcast';

// lib (CommonJS, allowJs → any)
const { Orchestrator } = require('../../lib/ops/orchestrator');
const { makeMoveHandler } = require('../../lib/ops/handlers/move');
const { makeArchiveHandler } = require('../../lib/ops/handlers/archive');
const { makeRebuildIndexesHandler } = require('../../lib/ops/handlers/rebuildIndexes');
const { makeMergeHandler } = require('../../lib/ops/handlers/merge');
const { makeSemanticHandler } = require('../../lib/ops/handlers/semantic');
const { makeRebuildGraphHandler } = require('../../lib/rebuildGraph');
const { rebuildWebIndex, writeWebIndex, getWebIndex } = require('../../lib/vault/webindex');
const graph = require('../../lib/graph');

// --- Ops orchestrator (Module 4) --------------------------------------------
// Op-agnostic engine: a registry of named handlers, one-per-scope-path locks, a
// FIFO queue, a global concurrency cap, and retry-with-backoff. Mechanical ops run
// as server code (instant, on-disk); semantic ops spawn a pooled session in the
// `internal` reserved project that runs a /tower-* skill and curls the completion
// callback. Module 5 registers `rebuild-graph` (scope:'global') with zero engine
// edits via orchestrator.registerOp(name, handler).
const OPS_CAP = Number(process.env.TOWER_OPS_CAP || 3); // spec §8 `internal` cap
const NOTIFY_URL = `http://127.0.0.1:${PORT}`;
const orchestrator = new Orchestrator({ cap: OPS_CAP });

// Ops-pool sessions load the four tower-* skills from the REPO-LOCAL plugin (so the
// user's global ~/.claude is never polluted) via --plugin-dir. Other commands (the
// deterministic `cat` in tests) ignore the flag; only `claude` understands it.
const OPS_PLUGIN_DIR = path.join(REPO_ROOT, 'skills', 'tower-ops');
const OPS_CMD = (() => {
  const base = process.env.TOWER_OPS_CMD || process.env.CMD || DEFAULT_CMD;
  const [file] = tokenize(base);
  if (path.basename(file) === 'claude' && fs.existsSync(OPS_PLUGIN_DIR)) {
    return `${base} --plugin-dir ${OPS_PLUGIN_DIR}`;
  }
  return base;
})();

// Mechanical handlers (server code, run instantly).
// `move` is a flat field-rewrite (reassign a session's feature) — no deps needed.
orchestrator.registerOp('move', makeMoveHandler());
orchestrator.registerOp('archive', makeArchiveHandler());
orchestrator.registerOp('rebuild-indexes', makeRebuildIndexesHandler({ rebuildWebIndex, writeWebIndex }));
orchestrator.registerOp('merge', makeMergeHandler({
  enqueue: (o: any) => orchestrator.enqueue(o),
}));
// Semantic handlers (agent in the pool; settled by the localhost completion bus).
for (const opName of ['rehome-memory', 'consolidate', 'summarize', 'reconcile']) {
  orchestrator.registerOp(opName, makeSemanticHandler({
    opName, spawnSession, notifyUrl: NOTIFY_URL, cmd: OPS_CMD,
  }));
}

// Module 5: the single global graph build. "Idle" = the global graph lock is ours
// (the orchestrator guarantees exclusivity for scope:'global') AND the vault is
// quiescent — no session is actively running and the newest vault write is older
// than IDLE_MS. Not idle => the handler defers (re-enqueues + releases the lock).
const GRAPH_IDLE_MS = Number(process.env.TOWER_GRAPH_IDLE_MS || 60_000);
function newestVaultMtime() {
  const m = getWebIndex();
  let newest = graph.newestNoteMtime(m);
  for (const f of Object.values((m && m.files) || {})) {
    if (f && typeof (f as any).mtime === 'number' && (f as any).mtime > newest) newest = (f as any).mtime;
  }
  return newest;
}
function isVaultIdle(now = Date.now) {
  // "Busy" under the six-state model (§2a) = a turn in flight (`working`). new/idle/
  // needs-you sessions aren't actively churning the vault, so they don't block a rebuild.
  const noneRunning = [...sessions.values()].every((s) => s.status !== 'working');
  if (!noneRunning) return false;
  const newest = newestVaultMtime();
  if (!newest) return true; // empty vault — nothing to wait on
  return now() - newest >= GRAPH_IDLE_MS;
}
orchestrator.registerOp('rebuild-graph', makeRebuildGraphHandler({
  spawnSession,
  notifyUrl: NOTIFY_URL,
  isVaultIdle,
  enqueue: (o: any) => orchestrator.enqueue(o),
  cmd: OPS_CMD,
}));
// Every op state change rides the multiplexed socket as one more frame type.
orchestrator.on('op', (op: any) => broadcastAll({ type: 'op', op }));

export { orchestrator };
export { isVaultIdle, newestVaultMtime };
