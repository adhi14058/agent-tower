#!/usr/bin/env bash
# Notification hook: the session needs the user. Posts source:'notification'; the server
# DERIVES needs-you from the source (spec §2a — the body `status` is ignored). The matcher
# is left conservative in settings.json — the server's PTY-cadence backstop (out of this
# plan's scope to build) is the safety net, so we don't depend on the matcher being
# perfect. curls 127.0.0.1 only.
set -euo pipefail
[ -n "${TOWER_SESSION:-}" ] || exit 0
[ -n "${TOWER_NOTIFY_URL:-}" ] || exit 0
cat >/dev/null  # drain stdin (notification payload unused here)
curl -s -XPOST "$TOWER_NOTIFY_URL/api/sessions/$TOWER_SESSION/status" \
  -H 'content-type: application/json' \
  -d '{"source":"notification"}' >/dev/null 2>&1 || true
