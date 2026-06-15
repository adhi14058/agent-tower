---
description: Capture a durable fact into Tower memory at the right scope
argument-hint: "[scope?] [note?]"
---

Capture the salient, durable, non-obvious fact into Tower memory using the
`remember` tool from the Tower MCP server.

Arguments: **$ARGUMENTS**

How to interpret the arguments:

- If the first word is `project` or `feature`, treat it as an explicit **scope hint** and
  the rest of the line as the note text. Call `remember` once at exactly that scope
  (`remember` accepts only `feature` and `project`).
- If the first word is `preferences`, call `propose_preference` with the rest of the line
  instead — preferences are proposed, not written directly via `remember`.
- Otherwise, treat the whole of `$ARGUMENTS` as the note text. If `$ARGUMENTS` is
  empty, summarize the single most salient, durable fact from the recent exchange
  (a decision, a gotcha, a constraint) in one or two sentences.

Choosing the scope when there is no explicit hint — pick exactly one, and **never
write the same fact to two scopes**:

- Default to **feature** scope: this work-thread's decisions, current state, what was
  tried and why.
- Promote to **project** scope only when the fact is clearly repo-wide: an architecture
  invariant, a convention, a build/test command, a gotcha reusable across every feature
  in the repo.
- For something true across **all** projects (your working style, a convention you always
  want), prefer **preferences** — usually surfaced via `propose_preference` rather than
  written directly.

Keep each note short and self-contained: state the fact, why it matters, and any
trigger ("when X, do Y"). Do not capture transient or obvious information.
