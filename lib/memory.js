// Frozen seam (Module 1): server.js's POST /api/sessions/:id/transcript handler
// does `require('./lib/memory').buildSessionStartContext(session)`. The assembly
// itself lives in lib/vault/context.js (the plan's produced-interface name); this
// is the thin re-export at the path the server expects. Keep both names in sync.
const { buildSessionStartContext } = require('./vault/context');

module.exports = { buildSessionStartContext };
