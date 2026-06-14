#!/usr/bin/env bash
# Notification hook (Plan 2): the session needs the user. Ping status=needs-you.
# Matcher is left conservative in settings.json — the server's PTY-cadence backstop
# (out of this plan's scope to build) is the safety net, so we don't depend on the
# matcher being perfect. curls 127.0.0.1 only.
set -euo pipefail
[ -n "${TOWER_SESSION:-}" ] || exit 0
[ -n "${TOWER_NOTIFY_URL:-}" ] || exit 0
cat >/dev/null  # drain stdin (notification payload unused here)
curl -s -XPOST "$TOWER_NOTIFY_URL/api/sessions/$TOWER_SESSION/status" \
  -H 'content-type: application/json' \
  -d '{"status":"needs-you","source":"notification"}' >/dev/null 2>&1 || true
