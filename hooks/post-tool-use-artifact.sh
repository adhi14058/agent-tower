#!/usr/bin/env bash
# PostToolUse backup signal (Plan 3, Task 4). A deterministic backstop: if the
# html-over-md skill's curl notify is skipped or fails, this fires on any Write/Edit
# of an *.html file UNDER $TOWER_ARTIFACTS_DIR and POSTs the same /api/artifacts
# endpoint. Task 1's idempotency makes a double-signal harmless. curls 127.0.0.1.
#
# Appended (NOT a rewrite) to Plan 2's canonical PostToolUse "Write|Edit" block in
# .claude/settings.json. Exits 0 always — it must never block the tool.
set -euo pipefail

# Only act inside a Tower session with the bus URL + the artifacts dir known.
[ -n "${TOWER_SESSION:-}" ] || exit 0
[ -n "${TOWER_NOTIFY_URL:-}" ] || exit 0
[ -n "${TOWER_ARTIFACTS_DIR:-}" ] || exit 0

INPUT="$(cat)"
# Extract tool_name + the written file path (file_path for both Write and Edit).
FILE="$(node -e '
  let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{
    let j={}; try{j=JSON.parse(s)}catch{}
    let inp=j.tool_input||{};
    process.stdout.write(inp.file_path||inp.path||"");
  });' <<<"$INPUT" || true)"
TOOL="$(node -e '
  let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{
    let j={}; try{j=JSON.parse(s)}catch{}
    process.stdout.write(j.tool_name||"");
  });' <<<"$INPUT" || true)"

# Guard: only Write/Edit of an *.html file. (The matcher is already Write|Edit, but
# the same block may carry other hooks, so re-check here.)
case "$TOOL" in Write|Edit) : ;; *) exit 0 ;; esac
case "$FILE" in *.html) : ;; *) exit 0 ;; esac
[ -n "$FILE" ] || exit 0

# The file must live under $TOWER_ARTIFACTS_DIR in an artifacts/<slug>/ layout.
# Derive <slug> = the path segment immediately after the artifacts dir; skip stray
# html that isn't an artifact entry (e.g. a nested asset dir's html, or html elsewhere).
SLUG="$(node -e '
  const path = require("path");
  process.stdout.write((function(){
    const root = process.argv[1] || "";
    const file = process.argv[2] || "";
    const rel = path.relative(root, file);
    // rel must be inside root (no leading ..) and have the form <slug>/<...>.
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return "";
    const parts = rel.split(path.sep);
    if (parts.length < 2) return ""; // a file directly in artifacts/ is not an artifact
    return parts[0];
  })());
' "$TOWER_ARTIFACTS_DIR" "$FILE" || true)"
[ -n "$SLUG" ] || exit 0

curl -fsS -XPOST "$TOWER_NOTIFY_URL/api/artifacts" \
  -H 'content-type: application/json' \
  -d "{\"project\":\"$TOWER_PROJECT\",\"feature\":\"$TOWER_FEATURE\",\"session\":\"$TOWER_SESSION\",\"slug\":\"$SLUG\",\"source\":\"hook\"}" \
  >/dev/null 2>&1 || true
exit 0
