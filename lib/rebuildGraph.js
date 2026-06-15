// The `rebuild-graph` ops handler. Registered into Module 4's orchestrator with
// scope:'global' (the single exclusive graph lock). When promoted it:
//   (a) ensures vault/.graphifyignore exists (Module 2's idempotent backstop),
//   (b) IDLE-GATES — if the vault isn't quiescent, appends a log + re-enqueues
//       itself after a delay and RESOLVES (releasing the global lock so other ops
//       can run in the meantime), then the deferred copy retries later,
//   (c) otherwise spawns ONE `internal` session (cwd = VAULT_ROOT) whose initial
//       prompt runs `/graphify --update` with an explicit fan-out cap and curls the
//       completion bus when finished,
//   (d) returns a NEVER-self-resolving promise — the orchestrator settles it via
//       POST /api/ops/:id/complete (long-running interactive agent; no `claude -p`,
//       no API key — the skill dispatches its own extraction subagents).
const { VAULT_ROOT } = require('./vault/paths.js');
// .graphifyignore is owned by Module 2 (single source of truth) — import its
// idempotent backstop rather than reimplement it, so there is zero content drift.
const { ensureGraphifyignore } = require('./vault/graphifyignore.js');

// Fan-out cap: the graphify extraction subagents run INSIDE this PTY and are NOT
// counted by Module 4's `internal` concurrency cap (spec §Module 5), so we cap them
// explicitly via the prompt — limit the skill's parallel extraction batch.
const FANOUT_CAP = Number(process.env.TOWER_GRAPHIFY_FANOUT || 4);

// "Idle" = the orchestrator's global graph lock is ours (Module 4 guarantees
// exclusivity for scope:'global') AND the vault is quiescent. Not idle => DEFER:
// re-enqueue self after the retry delay and resolve THIS run as a no-op.
const IDLE_MS = Number(process.env.TOWER_GRAPH_IDLE_MS || 60_000);
function idleRetryMs() { return Number(process.env.TOWER_GRAPH_IDLE_RETRY_MS || 120_000); }

// §7d — decouple the prompt TEXT from the submit `\r` (same fix as semantic.js):
// writing `prompt + '\r'` in one shot submits before Claude's TUI has painted its
// input prompt, so the `\r` is swallowed and the command sits unsubmitted. Poll the
// session output buffer until the TUI has rendered something (bounded tries, so it
// always terminates), write the prompt, then send the bare `\r` as a SEPARATE,
// slightly-delayed write so it registers as a discrete submit.
function submitWhenReady(session, line, { tries = 40, intervalMs = 150, submitDelayMs = 250 } = {}) {
  let n = 0;
  const ready = () => session.buffer && session.buffer.length > 0; // TUI has painted something
  const tick = () => {
    n += 1;
    if (ready() || n >= tries) {
      try { session.pty.write(line); } catch { /* ignore */ }
      setTimeout(() => { try { session.pty.write('\r'); } catch { /* ignore */ } }, submitDelayMs);
      return;
    }
    setTimeout(tick, intervalMs);
  };
  tick();
}

// makeRebuildGraphHandler({ spawnSession, notifyUrl, isVaultIdle, enqueue, cmd?, now?, retryMs? })
//   spawnSession : Module 1's PTY spawner (descriptor in, session out)
//   notifyUrl    : e.g. 'http://127.0.0.1:<port>' (the skill curls $TOWER_NOTIFY_URL)
//   isVaultIdle  : (now) => boolean — server builds this from the registry + vault age
//   enqueue      : (opDescriptor) => op — orchestrator.enqueue, for the idle re-defer
//   cmd          : optional CMD override (e.g. point at the repo-local plugin dir)
//   now          : injectable clock (tests)
//   retryMs      : optional defer delay override (tests); else env / default
function makeRebuildGraphHandler({ spawnSession, notifyUrl, isVaultIdle, enqueue, cmd, now = Date.now, retryMs }) {
  return function rebuildGraphHandler(op /*, orchestrator */) {
    const root = VAULT_ROOT;
    try { ensureGraphifyignore(root); } catch { /* non-fatal backstop */ }

    if (typeof isVaultIdle === 'function' && !isVaultIdle(now)) {
      const delay = retryMs != null ? retryMs : idleRetryMs();
      op.appendLog(`vault not idle — deferring rebuild-graph ~${delay}ms`);
      const t = setTimeout(() => {
        try { enqueue({ name: 'rebuild-graph', scope: 'global', triggeredBy: 'idle-defer' }); }
        catch { /* orchestrator gone — ignore */ }
      }, delay);
      if (t.unref) t.unref(); // don't keep the process alive on the defer timer
      return Promise.resolve(); // releases the global lock; the deferred copy retries later
    }

    const descriptor = {
      path: root,
      name: 'internal',
      reserved: true,
      ...(cmd ? { cmd } : {}),
      env: {
        TOWER_OP_ID: op.id,
        TOWER_NOTIFY_URL: notifyUrl,
        TOWER_OP_ARGS: JSON.stringify({ ...(op.args || {}), fanoutCap: FANOUT_CAP }),
      },
    };
    const session = spawnSession(descriptor);
    op.sessionId = session.id; // Ops-page watch terminal
    op.appendLog(`spawned graph agent ${session.id} → /graphify --update (fan-out ≤ ${FANOUT_CAP})`);

    // The prompt runs the skill AND pins the fan-out: the skill dispatches its own
    // extraction subagents, so we instruct it to cap the parallel batch, then curl
    // the localhost completion bus when finished.
    const prompt = `/graphify --update ${root}`
      + ` — cap parallel extraction subagents at ${FANOUT_CAP};`
      + ` when finished, curl -s -XPOST $TOWER_NOTIFY_URL/api/ops/$TOWER_OP_ID/complete`
      + ` -H 'content-type: application/json' -d '{"ok":true}'`;
    submitWhenReady(session, prompt); // §7d: write text, then submit once the TUI is ready

    // Defer to the localhost completion bus (POST /api/ops/:id/complete).
    return new Promise(() => {}); // never self-resolves; orchestrator settles it
  };
}

module.exports = { makeRebuildGraphHandler, FANOUT_CAP, IDLE_MS, idleRetryMs };
