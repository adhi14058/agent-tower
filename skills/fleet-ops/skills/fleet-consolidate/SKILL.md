---
name: fleet-consolidate
description: Fleet ops retention-policy runner. Invoked ONLY as `/fleet-consolidate` inside a Fleet `internal` ops-pool session (env carries FLEET_OP_ID / FLEET_OP_ARGS / FLEET_NOTIFY_URL). When a scope exceeds the consolidation threshold it merges/dedupes notes, archives the originals (never deletes), and re-summarizes. Not for general use.
version: 1.0.0
---

# fleet-consolidate — run the retention policy on a scope

You are a Fleet **ops agent** in the `internal` project (cwd = vault root). **No API
key, no `claude -p`** (invariant 8). You RUN the retention policy: the threshold is
the server's `CONSOLIDATE_THRESHOLD_N` and the archive convention is `memory/_archive/`.

## Your job comes from the environment

- `FLEET_OP_ID`, `FLEET_NOTIFY_URL` as usual.
- `FLEET_OP_ARGS` — JSON: `{ "scope", "scopeDir" }`. `scopeDir/memory/` holds the
  live notes.

## Steps

1. **Count live notes** in `"$scopeDir"/memory/` (skip `_archive/` and any note
   carrying `superseded-by`). If the count is at/under threshold, there's nothing to
   do — just report completion.
2. **Identify redundant / duplicate notes** and **write merged replacement note(s)**
   via the capture bus (`POST $FLEET_NOTIFY_URL/api/memory` with the consolidated
   prose) so the live set stays small enough that bounded `recall` stays complete.
3. **Archive the originals — never delete** (invariant 9). The mechanical `archive`
   op moves them to `memory/_archive/`. Request it on the bus:

```bash
curl -s -X POST "$FLEET_NOTIFY_URL/api/ops" -H 'content-type: application/json' \
  -d "$(jq -nc --arg s "$SCOPE" --arg md "$SCOPE_DIR/memory" --arg sd "$SCOPE_DIR" \
        --argjson notes "$REDUNDANT_JSON_ARRAY" \
        '{name:"archive", scope:$s, args:{memoryDir:$md, scopeDir:$sd, notes:$notes}}')"
```

4. Optionally chain a re-summary (`POST /api/ops {name:"summarize", scope, args:{scopeDir, level}}`).
5. **Report completion:**

```bash
curl -s -X POST "$FLEET_NOTIFY_URL/api/ops/$FLEET_OP_ID/complete" \
  -H 'content-type: application/json' -d '{"ok":true}'
```

On failure post `{"ok":false,"error":"…"}`.
