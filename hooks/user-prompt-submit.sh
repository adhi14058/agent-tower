#!/usr/bin/env bash
# UserPromptSubmit hook (spec v4 §7/§11): on prompt submit, fetch + CLEAR this session's
# pending memory deltas from the local bus and inject them as additionalContext for the
# agent's next turn (the running-log → live-session flow). The /prompt endpoint also marks
# the session working. Curls 127.0.0.1 only (invariant 11); degrades to empty on failure.
set -uo pipefail
[ -n "${FLEET_NOTIFY_URL:-}" ] || exit 0
[ -n "${FLEET_SESSION:-}" ] || exit 0
cat >/dev/null 2>&1 || true  # drain stdin (SIGPIPE parity with stop.sh)

RESP="$(curl -s -XPOST "$FLEET_NOTIFY_URL/api/sessions/$FLEET_SESSION/prompt" \
  -H 'content-type: application/json' -d '{}' 2>/dev/null || true)"

# Emit the pending deltas as additionalContext (omit the block entirely if empty).
printf '%s' "$RESP" | node -e '
  let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{
    let ctx=""; try { ctx=(JSON.parse(s).additionalContext)||""; } catch {}
    if (!ctx) return;
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: ctx }
    }));
  });' 2>/dev/null || true
