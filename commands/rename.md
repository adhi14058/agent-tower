---
description: Rename the current Fleet session (sets a manual name)
---

Rename this Fleet session to: **$ARGUMENTS**

Run exactly this (the session id and notify URL are already in your environment):

```bash
curl -s -XPOST "$FLEET_NOTIFY_URL/api/sessions/$FLEET_SESSION/rename" \
  -H 'content-type: application/json' \
  -d "{\"name\": \"$ARGUMENTS\"}"
```

This sets the session's name with `name_source: "manual"`, so the automatic
first-prompt naming heuristic will never overwrite it.
