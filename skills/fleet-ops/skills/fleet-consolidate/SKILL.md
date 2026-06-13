---
name: fleet-consolidate
description: Fleet ops retention-policy runner. Invoked ONLY as `/fleet-consolidate` inside a Fleet `internal` ops-pool session (env carries FLEET_OP_ID / FLEET_OP_ARGS / FLEET_NOTIFY_URL). When a scope's live running-log exceeds the consolidation threshold it merges/dedupes notes, archives the originals (never deletes), and re-summarizes. Not for general use.
version: 1.1.0
---

# fleet-consolidate — run the retention policy on a scope

You are a Fleet **ops agent** in the `internal` project (cwd = vault root). **No API
key, no `claude -p`** (invariant 8). You RUN the retention policy on the flat,
scope-as-data vault: the live notes sit in a single flat directory and originals are
archived to `<notesDir>/_archive/`.

## Your job comes from the environment

- `FLEET_OP_ID`, `FLEET_NOTIFY_URL` as usual.
- `FLEET_OP_ARGS` — JSON: `{ "scope", "key", "notesDir", "archiveDir" }`.
  **`notesDir` is the leaf directory that holds the live notes directly** (e.g.
  `memory/feature/<fid>` or `memory/project/<pseg>`). Do NOT append `/memory/` to it —
  in the flat vault `notesDir` already IS the notes directory.

## Steps

1. **Count live notes** directly in `"$notesDir"` (skip the `_archive/` subdir and any
   note whose frontmatter carries `superseded-by`). If at/under threshold, nothing to do —
   report completion.
2. **Identify redundant / duplicate notes** and **write merged replacement note(s)** via
   the capture bus. You are a RESERVED ops session, so pass the op's target `key` explicitly
   (the server homes the merged note into the target scope, not your own):
   `POST $FLEET_NOTIFY_URL/api/memory` with `{sessionId: "$FLEET_SESSION", scope: "$SCOPE", key: "$KEY", text: "<merged prose>"}`.
   This keeps the live set small enough that bounded `recall` stays complete.
3. **Archive the originals — never delete** (invariant 9). Request the mechanical `archive`
   op on the bus, passing the FLAT `{scope, key, notesDir}` + the redundant basenames:

```bash
curl -s -X POST "$FLEET_NOTIFY_URL/api/ops" -H 'content-type: application/json' \
  -d "$(jq -nc --arg s "$SCOPE" --arg k "$KEY" --arg nd "$NOTES_DIR" \
        --argjson notes "$REDUNDANT_JSON_ARRAY" \
        '{name:"archive", scope:("consolidate:"+$s+":"+$k), args:{scope:$s, key:$k, notesDir:$nd, notes:$notes}}')"
```

4. Optionally chain a re-summary (`POST /api/ops {name:"summarize", scope, args:{scope, key, scopeDir, level}}`).
5. **Report completion:**

```bash
curl -s -X POST "$FLEET_NOTIFY_URL/api/ops/$FLEET_OP_ID/complete" \
  -H 'content-type: application/json' -d '{"ok":true}'
```

On failure post `{"ok":false,"error":"…"}`.
