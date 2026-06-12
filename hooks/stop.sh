#!/usr/bin/env bash
# Stop hook (Plan 2): thin idle ping. The server's reactions to this — cost
# recompute (Plan 5) and the first-Stop naming heuristic (Plan 1, lib/vault/naming.js)
# — are NOT built here. Stop does NO digest work (spec §Module 4). curls 127.0.0.1.
set -euo pipefail
[ -n "${FLEET_SESSION:-}" ] || exit 0
[ -n "${FLEET_NOTIFY_URL:-}" ] || exit 0
cat >/dev/null  # drain stdin
curl -s -XPOST "$FLEET_NOTIFY_URL/api/sessions/$FLEET_SESSION/status" \
  -H 'content-type: application/json' \
  -d '{"status":"active","source":"stop"}' >/dev/null 2>&1 || true
