#!/usr/bin/env bash
# UserPromptSubmit hook: the user submitted a prompt → Claude is working.
set -euo pipefail
[ -n "${FLEET_NOTIFY_URL:-}" ] || exit 0
[ -n "${FLEET_SESSION:-}" ] || exit 0
cat >/dev/null 2>&1 || true  # drain stdin (SIGPIPE parity with stop.sh)
curl -s -XPOST "$FLEET_NOTIFY_URL/api/sessions/$FLEET_SESSION/status" \
  -H 'content-type: application/json' \
  -d '{"status":"working","source":"user-prompt-submit"}' >/dev/null 2>&1 || true
