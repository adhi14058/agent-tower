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
const { VAULT_ROOT } = require('../../lib/vault/paths');
const { reindexScope, rebuildManifest, writeManifest, getManifest } = require('../../lib/vault/manifest');
const graph = require('../../lib/graph');

// --- Ops orchestrator (Module 4) --------------------------------------------
// Op-agnostic engine: a registry of named handlers, one-per-scope-path locks, a
// FIFO queue, a global concurrency cap, and retry-with-backoff. Mechanical ops run
// as server code (instant, on-disk); semantic ops spawn a pooled session in the
// `internal` reserved project that runs a /fleet-* skill and curls the completion
// callback. Module 5 registers `rebuild-graph` (scope:'global') with zero engine
// edits via orchestrator.registerOp(name, handler).
const OPS_CAP = Number(process.env.FLEET_OPS_CAP || 3); // spec §8 `internal` cap
const NOTIFY_URL = `http://127.0.0.1:${PORT}`;
const orchestrator = new Orchestrator({ cap: OPS_CAP });

// Ops-pool sessions load the four fleet-* skills from the REPO-LOCAL plugin (so the
// user's global ~/.claude is never polluted) via --plugin-dir. Other commands (the
// deterministic `cat` in tests) ignore the flag; only `claude` understands it.
const OPS_PLUGIN_DIR = path.join(REPO_ROOT, 'skills', 'fleet-ops');
const OPS_CMD = (() => {
  const base = process.env.FLEET_OPS_CMD || process.env.CMD || DEFAULT_CMD;
  const [file] = tokenize(base);
  if (path.basename(file) === 'claude' && fs.existsSync(OPS_PLUGIN_DIR)) {
    return `${base} --plugin-dir ${OPS_PLUGIN_DIR}`;
  }
  return base;
})();

// Mechanical handlers (server code, run instantly).
orchestrator.registerOp('move', makeMoveHandler({
  vaultRoot: VAULT_ROOT, reindexScope, enqueue: (o: any) => orchestrator.enqueue(o),
}));
orchestrator.registerOp('archive', makeArchiveHandler({ reindexScope }));
orchestrator.registerOp('rebuild-indexes', makeRebuildIndexesHandler({ rebuildManifest, writeManifest }));
orchestrator.registerOp('merge', makeMergeHandler({
  reindexScope, enqueue: (o: any) => orchestrator.enqueue(o),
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
const GRAPH_IDLE_MS = Number(process.env.FLEET_GRAPH_IDLE_MS || 60_000);
function newestVaultMtime() {
  const m = getManifest();
  let newest = graph.newestNoteMtime(m);
  for (const f of Object.values((m && m.files) || {})) {
    if (f && typeof (f as any).mtime === 'number' && (f as any).mtime > newest) newest = (f as any).mtime;
  }
  return newest;
}
function isVaultIdle(now = Date.now) {
  const noneRunning = [...sessions.values()].every((s) => s.status !== 'active' && s.status !== 'working');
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
