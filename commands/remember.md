---
description: Capture a durable fact into Tower memory at the right scope(s)
argument-hint: "[scope?] [note?]"
---

Capture the salient, non-obvious fact into Tower memory using the `remember` tool
from the Tower MCP server.

Arguments: **$ARGUMENTS**

How to interpret the arguments:

- If the first word is one of `session`, `feature`, or `project`, treat it as an
  explicit **scope hint** and the rest of the line as the note text. Call
  `remember` once at exactly that scope.
- Otherwise, treat the whole of `$ARGUMENTS` as the note text. If `$ARGUMENTS` is
  empty, summarize the single most salient, durable fact from the recent exchange
  (a decision, a gotcha, a constraint) in one or two sentences.

Choosing the scope when there is no explicit hint:

- Default to **session** scope.
- Promote to **feature** scope if the fact applies to the whole feature, not just
  this session.
- Promote to **project** scope if the fact is a project-wide convention or constraint.
- If a fact is relevant at more than one level, call `remember` once **per relevant
  scope** (e.g. both `feature` and `project`) — do not duplicate the same fact at
  the same scope.

Keep each note short and self-contained: state the fact, why it matters, and any
trigger ("when X, do Y"). Do not capture transient or obvious information.
