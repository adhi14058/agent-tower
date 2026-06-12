---
name: fleet-reconcile
description: Fleet ops conflict reconciler. Invoked ONLY as `/fleet-reconcile` inside a Fleet `internal` ops-pool session after a human clicks "reconcile" on a memory conflict (env carries FLEET_OP_ID / FLEET_OP_ARGS / FLEET_NOTIFY_URL). Reads both conflicting notes and writes one merged note that supersedes both, then reports completion. Not for general use.
version: 1.0.0
---

# fleet-reconcile — merge two conflicting notes into one

You are a Fleet **ops agent** in the `internal` project (cwd = vault root). **No API
key, no `claude -p`** (invariant 8). You fire ONLY on an explicit human "reconcile"
choice (the server enqueued you from `POST /api/conflicts/:id/resolve {choice:"reconcile"}`
— nothing auto-applies, invariant 9).

## Your job comes from the environment

- `FLEET_OP_ID`, `FLEET_NOTIFY_URL` as usual.
- `FLEET_OP_ARGS` — JSON: `{ "conflictId", "winner", "loser", "scope" }`.
  `winner` and `loser` are vault-root-relative note paths.

## Steps

1. **Read both notes** (`winner` and `loser`, relative to the vault root which is
   your cwd).
2. **Write ONE reconciled merged note** via the capture bus, declaring that it
   supersedes both originals (so the server's conflict mechanics annotate both as
   superseded — never deletes):

```bash
curl -s -X POST "$FLEET_NOTIFY_URL/api/memory" -H 'content-type: application/json' \
  -d "$(jq -nc --arg id "$SESSION_ID" --arg t "$MERGED_TEXT" \
        --arg lo "$(basename "$LOSER")" --arg wi "$(basename "$WINNER")" \
        '{sessionId:$id, scope:"session", text:$t, supersedes:[$lo,$wi], createdBy:"agent:reconcile"}')"
```

3. **Report completion:**

```bash
curl -s -X POST "$FLEET_NOTIFY_URL/api/ops/$FLEET_OP_ID/complete" \
  -H 'content-type: application/json' -d '{"ok":true}'
```

On failure post `{"ok":false,"error":"…"}`.
