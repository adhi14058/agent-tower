---
name: fleet-rehome-memory
description: Tower ops follow-up to a mechanical session `move`. Invoked ONLY as `/fleet-rehome-memory` inside a Tower `internal` ops-pool session (env carries TOWER_OP_ID / TOWER_OP_ARGS / TOWER_NOTIFY_URL). Fixes [[links]] in the moved notes and folds their salient facts into the new feature's memory, then reports completion. Not for general use.
version: 1.0.0
---

# fleet-rehome-memory — fold a moved session's notes into its new home

You are a Tower **ops agent** in the `internal` project (cwd = vault root), spawned
after a mechanical `move` already relocated a session folder on disk. **No API key,
no `claude -p`** — you do the prose work yourself (invariant 8).

## Your job comes from the environment

- `TOWER_OP_ID`, `TOWER_NOTIFY_URL` as usual.
- `TOWER_OP_ARGS` — JSON: `{ "session", "sessionDir", "fromScope", "toScope", "sessionId" }`.
  `sessionDir` is the moved session's new absolute path; strip `/sessions/<session>`
  off it to get the **new feature dir**. `fromScope` is the old feature's slash scope.

## Steps

1. **Fix dangling `[[links]]`** in the moved session's `"$sessionDir"/memory/*.md`
   that still point at the old feature; rewrite them to the new feature.
2. **Fold salient facts** from the moved notes into the **new feature's** memory by
   posting genuinely-new prose (never edit structure / never move files yourself —
   invariant 4). Use the capture bus:

```bash
curl -s -X POST "$TOWER_NOTIFY_URL/api/memory" -H 'content-type: application/json' \
  -d "$(jq -nc --arg id "$SESSION_ID" --arg t "$TEXT" '{sessionId:$id, scope:"feature", text:$t, createdBy:"system:rehome"}')"
```

3. **Report completion** so the op (which holds BOTH feature locks) is released:

```bash
curl -s -X POST "$TOWER_NOTIFY_URL/api/ops/$TOWER_OP_ID/complete" \
  -H 'content-type: application/json' -d '{"ok":true}'
```

On failure post `{"ok":false,"error":"…"}` instead.
