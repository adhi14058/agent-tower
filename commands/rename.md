---
description: Rename the current Tower session (sets a manual name)
---

Rename this Tower session to: **$ARGUMENTS**

Run exactly this (the session id and notify URL are already in your environment):

```bash
curl -s -XPOST "$TOWER_NOTIFY_URL/api/sessions/$TOWER_SESSION/rename" \
  -H 'content-type: application/json' \
  -d "{\"name\": \"$ARGUMENTS\"}"
```

This sets the session's name with `name_source: "manual"`, so the automatic
first-prompt naming heuristic will never overwrite it.
