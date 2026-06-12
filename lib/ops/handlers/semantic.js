// The agent-pool bridge for SEMANTIC ops (invariant 8 — no Anthropic API key, no
// `claude -p`). Each spawns a pooled Claude Code session in the `internal` reserved
// project (cwd = vault root), writes the `/fleet-*` slash command into the fresh
// PTY, and returns a NEVER-resolving promise: the op stays "running" until the skill
// curls POST $FLEET_NOTIFY_URL/api/ops/$FLEET_OP_ID/complete, which calls the
// orchestrator's complete()/fail(). FLEET_OP_ID/NOTIFY_URL/OP_ARGS are injected via
// spawnSession's `env` passthrough (Module 1's descriptor contract).
const { INTERNAL_PROJECT } = require('../internalProject.js');

// Semantic op name -> the slash command that runs its skill (Module 5 maps
// rebuild-graph -> /graphify --update via its own handler).
const SLASH_COMMANDS = {
  'rehome-memory': 'fleet-rehome-memory',
  consolidate: 'fleet-consolidate',
  summarize: 'fleet-summarize',
  reconcile: 'fleet-reconcile',
};

// opName -> handler. `cmd` lets the orchestrator point the ops-session PTY at the
// repo-local skills plugin (e.g. `claude … --plugin-dir <repo>/skills/fleet-ops`)
// so the user's global ~/.claude is never touched.
function makeSemanticHandler({ opName, spawnSession, notifyUrl, cmd }) {
  const slash = SLASH_COMMANDS[opName];
  if (!slash) throw new Error(`no slash command for semantic op: ${opName}`);
  return function semanticHandler(op) {
    const session = spawnSession({
      path: INTERNAL_PROJECT.path,
      name: INTERNAL_PROJECT.name, // cwd = vault root
      ...(cmd ? { cmd } : {}),
      env: {
        FLEET_OP_ID: op.id,
        FLEET_NOTIFY_URL: notifyUrl,
        FLEET_OP_ARGS: JSON.stringify(op.args || {}),
      },
    });
    op.sessionId = session.id;               // wire the watch-terminal
    op.appendLog(`spawned ops agent ${session.id} → /${slash}`);
    session.pty.write(`/${slash}\r`);        // trigger the skill in the fresh PTY
    return new Promise(() => {});            // NEVER self-resolves; complete()/fail() settle it
  };
}

module.exports = { makeSemanticHandler, SLASH_COMMANDS };
