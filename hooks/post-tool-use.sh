#!/usr/bin/env bash
# PostToolUse hook (Plan 2 slice): backup add-dir sync. When a tool changes the
# project's .claude/settings.json (where added dirs live), nudge the server to
# re-read it (it also watches the file). Plan 3/Plan 5 APPEND their artifact/diff
# matchers to the same PostToolUse block — they do not replace this. curls 127.0.0.1.
set -euo pipefail
[ -n "${FLEET_SESSION:-}" ] || exit 0
[ -n "${FLEET_NOTIFY_URL:-}" ] || exit 0

INPUT="$(cat)"
# Only act on a write to a settings.json (cheap heuristic; the server reconciles).
FILE="$(node -e '
  let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{
    let j={}; try{j=JSON.parse(s)}catch{}
    let inp=j.tool_input||{};
    process.stdout.write(inp.file_path||inp.path||"");
  });' <<<"$INPUT" || true)"

case "$FILE" in
  */.claude/settings.json|*/.claude/settings.local.json)
    DIR="$(node -e 'const p=require("path");process.stdout.write(p.dirname(p.dirname(process.argv[1]||"")))' "$FILE" || true)"
    [ -n "$DIR" ] && curl -s -XPOST "$FLEET_NOTIFY_URL/api/sessions/$FLEET_SESSION/add-dir" \
      -H 'content-type: application/json' -d "{\"dir\": $(node -e 'process.stdout.write(JSON.stringify(process.argv[1]||""))' "$DIR")}" >/dev/null 2>&1 || true
    ;;
esac
exit 0
