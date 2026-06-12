// The `internal` reserved project: identity + guard. Ops agents (semantic ops) run
// as pooled sessions in this project with cwd = the vault root, so they can read
// every scope's memory/ and write notes back through POST /api/memory. The picker
// (GET /api/projects) and the normal session listing (GET /api/sessions) hide it;
// it surfaces only through the ops API.
const { VAULT_ROOT } = require('../vault/paths');

const INTERNAL_PROJECT = Object.freeze({ name: 'internal', path: VAULT_ROOT, reserved: true });

function isInternalPath(p) {
  return p === INTERNAL_PROJECT.path;
}

module.exports = { INTERNAL_PROJECT, isInternalPath };
