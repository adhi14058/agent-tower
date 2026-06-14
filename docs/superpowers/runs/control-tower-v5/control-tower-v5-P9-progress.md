# P9 — Theme 3b AI Rename MCP — Progress Log

## Status: DONE

## Tasks completed

### Task 1: rename route — source rules + ≤5-word clamp
- **File:** `server/routes/sessions.ts`
- Rewrote the rename handler to accept `source` param (`agent` → `name_source:'auto'`; default `manual` → `name_source:'manual'`; agent never clobbers manual).
- Added ≤5-word clamp (words.split on whitespace, slice to 5).
- The handler now handles both live sessions AND dormant (disk-only) sessions via `readSessionMeta` fallback.
- Added `POST /api/sessions/:id/rename-with-ai` route: unlocks `name_source` to `'auto'` and injects `/rename\r` into PTY.
- Kept existing `renamed` broadcast; added `name_source` field to the broadcast payload.
- Preserved `session.label = name` for live sessions.

### Task 2: rename MCP tool + /rename command + preamble
- **File:** `mcp/fleet-mcp.js` — added `rename` tool to TOOLS + `toRequest` case (pure ASCII quotes throughout).
- **File:** `lib/vault/context.js` — added "Name your session" preamble line to PREAMBLE template.
- **File:** `skills/fleet-user/skills/fleet-rename/SKILL.md` — created new skill.

### Task 3: "Rename with AI" context action
- **File:** `web/src/components/SessionTree.tsx` — added `{ label: 'Rename with AI', onClick: ... }` after "Rename" in `sessionMenu`.
- Route added as part of Task 1.

## Verification results

| Check | Result |
|-------|--------|
| `npm run typecheck` (server) | PASS |
| `cd web && npx tsc --noEmit` (web) | PASS |
| `node -e "require('./mcp/fleet-mcp')"` | PASS (no output, no SyntaxError) |
| `npm run build` | PASS |
| `npx playwright test test/e2e/ai-rename.spec.js` | 3/3 PASS |

## REVIEW-ME

### Decision: ws test uses helper API correctly
The plan snippet used `ws.on('message', ...)` and `ws.send(JSON.stringify(...))` which doesn't match `test/helpers/ws.js`'s API (which has `.ws` for raw socket, `.send(obj)` that already JSON-stringifies, and `.waitForOutput`). Fixed the test to use `connect().open()`, `ws.send({...})`, and `ws.waitForOutput(s.id, '/rename')` per the actual helper, eliminating the brittle `sleep(300)`.

### Decision: dormant session support in rename
The plan snippet uses `session ? session.meta : readSessionMeta(req.params.id)` for the persisted meta. The original handler only handled live sessions (404 on dormant). The new handler handles both — consistent with the `move` route pattern.

### Decision: broadcast path for dormant renames
For live sessions: `deps.broadcast(session, ...)`. For dormant (no live session): `deps.broadcastAll(...)`. Same pattern as `move` route.

### Decision: ASCII-only in fleet-mcp.js
Used `<=` (ASCII less-than-or-equal) in descriptions instead of `≤` to stay unambiguously ASCII. The file loads cleanly.

## Pre-flagged out-of-lane breakage (for orchestrator)

`test/e2e/mcp-facade.spec.js:25` asserts the exact tool list:
```javascript
expect(mcp.TOOLS.map((t) => t.name).sort()).toEqual(['list_siblings', 'open_picker', 'propose_preference', 'recall', 'remember']);
```
After P9 adds `rename`, TOOLS has 6 entries — this assertion will fail. The orchestrator must update `mcp-facade.spec.js:25` to include `'rename'` in the sorted array.
