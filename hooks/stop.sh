#!/usr/bin/env bash
# Stop hook: posts status:'active' (ready) to the server — Claude finished a turn.
# The server's reactions — first-Stop naming heuristic (lib/vault/naming.js) and cost
# recompute (Plan 5) — are keyed on source:'stop', not on the resulting status.
# Stop does NO digest work (spec §Module 4). curls 127.0.0.1.
set -euo pipefail
[ -n "${FLEET_SESSION:-}" ] || exit 0
[ -n "${FLEET_NOTIFY_URL:-}" ] || exit 0
cat >/dev/null  # drain stdin
curl -s -XPOST "$FLEET_NOTIFY_URL/api/sessions/$FLEET_SESSION/status" \
  -H 'content-type: application/json' \
  -d '{"status":"active","source":"stop"}' >/dev/null 2>&1 || true
