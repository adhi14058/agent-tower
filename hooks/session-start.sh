#!/usr/bin/env bash
# SessionStart hook (Plan 2). Reconcile the session↔transcript map (invariant 2):
# POST the transcript id + source to the server, which keeps the SAME Tower session
# id and (Plan 2 seam) returns the assembled SessionStart context block. We emit
# that block to the model via stdout JSON `hookSpecificOutput.additionalContext`.
#
# Identity comes from the in-PTY env (TOWER_SESSION / TOWER_NOTIFY_URL), NOT from a
# client path. The hook curls 127.0.0.1 only (invariant 11). A hook cannot set env.
set -uo pipefail

[ -n "${TOWER_SESSION:-}" ] || exit 0
[ -n "${TOWER_NOTIFY_URL:-}" ] || exit 0

INPUT="$(cat)"

# Build the transcript-reconcile request body from Claude's stdin JSON with node
# (robust vs. bash string-munging; emits a ready-to-send JSON object).
BODY="$(printf '%s' "$INPUT" | node -e '
  let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{
    let j={}; try{j=JSON.parse(s)}catch{}
    process.stdout.write(JSON.stringify({
      transcriptId: j.transcript_path || "",
      source: j.source || "startup",
    }));
  });')"

# Reconcile + fetch the assembled context in one round-trip.
RESP="$(curl -s -XPOST "$TOWER_NOTIFY_URL/api/sessions/$TOWER_SESSION/transcript" \
  -H 'content-type: application/json' -d "$BODY")"

# Mark active.
curl -s -XPOST "$TOWER_NOTIFY_URL/api/sessions/$TOWER_SESSION/status" \
  -H 'content-type: application/json' -d '{"status":"active","source":"session-start"}' >/dev/null 2>&1 || true

# Emit the server-assembled context block as additionalContext (omit if absent).
printf '%s' "$RESP" | node -e '
  let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{
    let ctx=""; try { ctx=(JSON.parse(s).context)||""; } catch {}
    if (!ctx) return;
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: ctx }
    }));
  });'
