---
name: fleet-remember
description: Capture the single most salient durable fact from the current turn into Fleet memory. Invoke as /remember (optionally with a scope + note).
version: 1.0.0
---
# /remember
Call the Fleet MCP tool `remember(scope, text)`. Use `scope:"project"` for facts true of the whole repo; otherwise `scope:"feature"`. Keep `text` to one short line. If the user typed a note after `/remember`, use it as `text`.
