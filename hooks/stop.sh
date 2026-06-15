#!/usr/bin/env bash
# Stop hook: Claude finished a turn (your turn now). Posts source:'stop' to the server,
# which DERIVES the resulting state (needs-you) from the source — the `status` value in
# the body is ignored for this source (spec §2a). Stop does NO digest work
# (spec §Module 4). curls 127.0.0.1.
set -euo pipefail
[ -n "${TOWER_SESSION:-}" ] || exit 0
[ -n "${TOWER_NOTIFY_URL:-}" ] || exit 0
cat >/dev/null  # drain stdin
curl -s -XPOST "$TOWER_NOTIFY_URL/api/sessions/$TOWER_SESSION/status" \
  -H 'content-type: application/json' \
  -d '{"source":"stop"}' >/dev/null 2>&1 || true
