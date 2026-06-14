# P7 — Theme 2c Command System: Progress Log

**Branch:** `worktree-agent-ab2436dd8d3d76544`  
**Date:** 2026-06-14  
**Status:** DONE

---

## Work Log

### Task 1: User-session plugin + `--plugin-dir`

1. Read plan file and all shared files to be modified.
2. Called advisor — key finding: read `skills/fleet-ops` as ground truth for plugin layout before trusting plan's schema.
3. Verified `skills/fleet-ops/.claude-plugin/plugin.json` and SKILL.md frontmatter format (name/description/version in YAML front matter).
4. Created all `skills/fleet-user/**` directories and files:
   - `.claude-plugin/plugin.json` — matches fleet-ops plugin.json schema exactly
   - `skills/fleet-{remember,recall,preference,artifact,gallery,vault}/SKILL.md` — proper YAML frontmatter + body
5. Added `FLEET_USER_PLUGIN` constant + `fs.existsSync` guard in `server/config.ts#withFleetConfig` after the `--mcp-config` push.
6. Wrote `test/e2e/command-system.spec.js` — Task 1 test uses a fake `claude` shim that echoes argv, then asserts `--plugin-dir` and `skills/fleet-user` appear in output.
7. Initial test failed: plan's `await connect(...)` is wrong (connect is synchronous; the api object has an `.open()` method to await). Fixed to use `connect(); await c.open();` with the helper's `.waitForOutput()` and `.send()` API.
8. Tests passed on first run after fix. Committed as Task 1.

### Task 2: `open_picker` MCP tool → tower overlay

1. Created `server/routes/ui.ts` — `makeUiRouter` with `POST /api/ui/open-picker` that validates `kind` and calls `broadcastAll`.
2. Added `OpenPickerMessage` interface to both `server/types.ts` and `web/src/types.ts` — additive, no changes to existing union members.
3. Mounted `makeUiRouter(deps)` in `server/index.ts` after `makeLiveRouter`.
4. Added `open_picker` tool + `toRequest` case to `mcp/fleet-mcp.js` — additive to existing TOOLS array and switch.
5. Added `useEffect(() => onMessage('open_picker', ...), [onMessage])` in `web/src/App.tsx` — after the vault bus, before ⌘K, using existing `setView`/`setActiveId`/`setPaletteOpen` in scope.
6. Appended Task 2 test to `command-system.spec.js` — uses `waitFor` predicate for the `open_picker` frame.
7. Both typechecks passed (server + web). Both tests passed. Committed as Task 2.

---

## REVIEW-ME

### R1: Test API deviation from plan
**What:** The plan's test code uses `await connect(srv.wsURL)` and `ws.send(JSON.stringify(...))` and `ws.on('message', ...)`. The actual helper `connect()` is synchronous and returns an api object (not a Promise), its `send()` already stringifies, and messages are collected via `messages` array + `waitFor`/`waitForOutput`.  
**Decision:** Fixed to use `c.open()` + `c.send({...})` + `c.waitForOutput()` / `c.waitFor()` per the actual helper API. This is the correct pattern used by all other tests in the suite.  
**Ruled out:** Following the plan's test code literally — it would never work with the actual ws helper.

### R2: Mount order of `makeUiRouter`
**What:** Plan says "mount `makeUiRouter`" without specifying order relative to other routers.  
**Decision:** Mounted after `makeLiveRouter` (last in the list). All routes are disjoint (`/api/ui/open-picker` doesn't conflict with any existing prefix). Mount order is non-critical per the CLAUDE.md comment.  
**Ruled out:** Mounting before static (`express.static`) — would be wrong position; before `express.json()` — parse middleware must be first.

### R3: `open_picker` in `App.tsx` — `m.sessionId` narrowing
**What:** `OpenPickerMessage.sessionId` is `string | null`. The `artifact` branch needs to conditionally call `setActiveId(m.sessionId)` only when non-null.  
**Decision:** Used `if (m.sessionId) setActiveId(m.sessionId)` — standard JS nullish guard, exactly matching the plan's code. TypeScript is satisfied (the null case is excluded by the `if`).  
**Ruled out:** Calling `setActiveId(null)` when sessionId is null — would deactivate the current session unnecessarily.
