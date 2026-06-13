# Theme 2c — Command System Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make tower "/" commands appear in Claude's own menu in user sessions (fixing "/remember doesn't show up") and let UI-flavored ones open tower overlays — via a user-session plugin + an `open_picker` MCP tool, with no raw-input interception.

**Architecture (callback model):** Every "/" command is a real Claude slash command defined in a new repo-local plugin `skills/fleet-user/`, loaded into **user** sessions via `--plugin-dir` (today only *ops* sessions load one — the root cause). Agent-executed commands (`/remember`, `/recall`, `/preference`) call existing fleet MCP tools. Tower-callback commands (`/artifact`, `/gallery`, `/vault`) call a new `open_picker(kind)` MCP tool → `POST /api/ui/open-picker` → `broadcastAll({type:'open_picker'})` → the client opens the matching overlay. (`/rename` + its MCP tool ship in Theme 3.) The ⌘K "link artifact" action already landed in the Theme-1 sharing plan.

**Tech Stack:** CJS (`mcp/fleet-mcp.js`), TS (`server/**`), Claude plugin (`skills/fleet-user/**` — SKILL.md per command), React+TS (`web/**`), Playwright e2e (fake-`claude` shim for the spawn-arg assertion; the live "/" menu needs real `claude`, which the suite never runs).

**Green gate:** `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`

---

## File Structure

**Create:**
- `skills/fleet-user/.claude-plugin/plugin.json`
- `skills/fleet-user/skills/{fleet-remember,fleet-recall,fleet-preference,fleet-artifact,fleet-gallery,fleet-vault}/SKILL.md`
- `server/routes/ui.ts` — `POST /api/ui/open-picker` → `broadcastAll`.
- `test/e2e/command-system.spec.js`

**Modify:**
- `server/config.ts` — `withFleetConfig` appends `--plugin-dir <fleet-user>` for user sessions.
- `mcp/fleet-mcp.js` — add the `open_picker` tool + `toRequest` case.
- `server/index.ts` — mount `makeUiRouter`.
- `server/types.ts` + `web/src/types.ts` — `open_picker` server message.
- `web/src/App.tsx` — `onMessage('open_picker', …)` opens the overlay.

---

## Task 1: User-session plugin + `--plugin-dir`

**Files:**
- Create: `skills/fleet-user/.claude-plugin/plugin.json` + the six `SKILL.md`
- Modify: `server/config.ts`
- Test: `test/e2e/command-system.spec.js`

- [ ] **Step 1: Write the failing test** (new `test/e2e/command-system.spec.js`) — a user `claude` session spawns with the user plugin-dir

```javascript
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('../helpers/server');
const { connect, sleep } = require('../helpers/ws');
const CWD = process.cwd();
async function post(b, p, body) { const r = await fetch(`${b}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, json: await r.json().catch(() => null) }; }
async function newSession(b, extra) { const r = await post(b, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) }); expect(r.status).toBe(201); return r.json; }

test('command system: a user (claude) session spawns with --plugin-dir fleet-user', async () => {
  // fake `claude` that echoes its argv then behaves like cat
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fakebin-'));
  fs.writeFileSync(path.join(bin, 'claude'), '#!/usr/bin/env bash\necho "ARGV:$@"\ncat\n');
  fs.chmodSync(path.join(bin, 'claude'), 0o755);
  const srv = await startServer({ env: { PATH: `${bin}:${process.env.PATH}` } });
  try {
    const s = await newSession(srv.baseURL, { cmd: 'claude', feature: 'Auth' });
    const ws = await connect(srv.wsURL);
    ws.send(JSON.stringify({ type: 'attach', sessionId: s.id }));
    let buf = '';
    ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'output') buf += m.data; });
    await sleep(700);
    expect(buf).toContain('--plugin-dir');
    expect(buf).toMatch(/skills[/\\]fleet-user/);
    ws.close();
  } finally { await srv.stop(); fs.rmSync(bin, { recursive: true, force: true }); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/command-system.spec.js -g "user .claude. session spawns"`
Expected: FAIL — `withFleetConfig` adds only `--settings`/`--mcp-config`.

- [ ] **Step 3: Append the user plugin-dir** in `server/config.ts` — add the constant + the extra flag in `withFleetConfig`:

```typescript
const FLEET_USER_PLUGIN = path.join(REPO_ROOT, 'skills', 'fleet-user');
// inside withFleetConfig, after the --mcp-config push:
  if (fs.existsSync(FLEET_USER_PLUGIN)) extra.push('--plugin-dir', FLEET_USER_PLUGIN);
```

- [ ] **Step 4: Create the plugin manifest** `skills/fleet-user/.claude-plugin/plugin.json`

```json
{
  "name": "fleet-user",
  "description": "Fleet user-session slash commands (/remember, /recall, /preference, /artifact, /gallery, /vault). Loaded into USER sessions via `claude --plugin-dir <repo>/skills/fleet-user`. Separate from fleet-ops; never bundles the internal ops skills.",
  "version": "1.0.0",
  "author": { "name": "Fleet" }
}
```

- [ ] **Step 5: Create the six SKILL.md command files**

`skills/fleet-user/skills/fleet-remember/SKILL.md`:
```markdown
---
name: fleet-remember
description: Capture the single most salient durable fact from the current turn into Fleet memory. Invoke as /remember (optionally with a scope + note).
version: 1.0.0
---
# /remember
Call the Fleet MCP tool `remember(scope, text)`. Use `scope:"project"` for facts true of the whole repo; otherwise `scope:"feature"`. Keep `text` to one short line. If the user typed a note after `/remember`, use it as `text`.
```

`skills/fleet-user/skills/fleet-recall/SKILL.md`:
```markdown
---
name: fleet-recall
description: Retrieve scoped Fleet memory notes matching a query. Invoke as /recall <query>.
version: 1.0.0
---
# /recall
Call the Fleet MCP tool `recall(scope, query)` with the user's query. Default `scope:"feature"` unless they ask for project/preferences. Summarize the returned notes briefly.
```

`skills/fleet-user/skills/fleet-preference/SKILL.md`:
```markdown
---
name: fleet-preference
description: Propose a durable user/workflow preference for later approval. Invoke as /preference <text>.
version: 1.0.0
---
# /preference
Call the Fleet MCP tool `propose_preference(text)` with the preference the user stated.
```

`skills/fleet-user/skills/fleet-artifact/SKILL.md`:
```markdown
---
name: fleet-artifact
description: Open the tower's artifact picker to link an existing artifact into this session. Invoke as /artifact.
version: 1.0.0
---
# /artifact
Call the Fleet MCP tool `open_picker(kind:"artifact")`. This asks the tower UI to open the link-artifact picker for the current session; the human picks. Do nothing else.
```

`skills/fleet-user/skills/fleet-gallery/SKILL.md`:
```markdown
---
name: fleet-gallery
description: Open the tower's artifact gallery. Invoke as /gallery.
version: 1.0.0
---
# /gallery
Call the Fleet MCP tool `open_picker(kind:"gallery")`. The tower opens the global gallery. Do nothing else.
```

`skills/fleet-user/skills/fleet-vault/SKILL.md`:
```markdown
---
name: fleet-vault
description: Open the tower's vault browser. Invoke as /vault.
version: 1.0.0
---
# /vault
Call the Fleet MCP tool `open_picker(kind:"vault")`. The tower opens the vault page. Do nothing else.
```

- [ ] **Step 6: Run the test + commit**

Run: `npx playwright test test/e2e/command-system.spec.js -g "user .claude. session spawns"`
Expected: PASS.

```bash
git add server/config.ts skills/fleet-user test/e2e/command-system.spec.js
git commit -m "feat(commands): user-session plugin (fleet-user) loaded via --plugin-dir; / commands appear in Claude's menu"
```

---

## Task 2: `open_picker` MCP tool → tower overlay

**Files:**
- Create: `server/routes/ui.ts`
- Modify: `mcp/fleet-mcp.js`, `server/index.ts`, `server/types.ts`, `web/src/types.ts`, `web/src/App.tsx`
- Test: `test/e2e/command-system.spec.js`

- [ ] **Step 1: Write the failing test** — the open-picker REST endpoint broadcasts an `open_picker` frame (append)

```javascript
test('command system: POST /api/ui/open-picker broadcasts an open_picker frame to all sockets', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const ws = await connect(srv.wsURL);
    ws.send(JSON.stringify({ type: 'attach', sessionId: s.id }));
    const frames = [];
    ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'open_picker') frames.push(m); });
    const r = await post(srv.baseURL, '/api/ui/open-picker', { sessionId: s.id, kind: 'vault' });
    expect(r.status).toBe(200);
    await sleep(300);
    expect(frames).toEqual([expect.objectContaining({ type: 'open_picker', kind: 'vault', sessionId: s.id })]);
    ws.close();
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/command-system.spec.js -g "broadcasts an open_picker frame"`
Expected: FAIL — route 404.

- [ ] **Step 3: Create `server/routes/ui.ts`**

```typescript
import express from 'express';
import type { Deps } from '../types';

const KINDS = new Set(['artifact', 'gallery', 'vault']);

export function makeUiRouter(deps: Deps): express.Router {
  const r = express.Router();
  r.post('/api/ui/open-picker', (req, res) => {
    const { sessionId, kind } = req.body || {};
    if (!KINDS.has(kind)) return res.status(400).json({ error: 'unknown picker kind' });
    deps.broadcastAll({ type: 'open_picker', kind, sessionId: sessionId || null } as any);
    res.json({ ok: true });
  });
  return r;
}
```

- [ ] **Step 4: Mount it + type the frame** — `server/index.ts`: `app.use(makeUiRouter(deps));`. `server/types.ts` `ServerMessage` union: `| { type: 'open_picker'; kind: 'artifact' | 'gallery' | 'vault'; sessionId: string | null }`. `web/src/types.ts`: add the matching `OpenPickerMessage` to its `ServerMessage` union.

- [ ] **Step 5: Add the `open_picker` MCP tool** in `mcp/fleet-mcp.js` — push to `TOOLS`:

```javascript
  {
    name: 'open_picker',
    description: 'Ask the Fleet tower UI to open an overlay for the human: kind "artifact" (link-artifact picker for this session), "gallery", or "vault". A pure UI callback — returns immediately.',
    inputSchema: { type: 'object', properties: { kind: { type: 'string', enum: ['artifact', 'gallery', 'vault'] } }, required: ['kind'] },
  },
```
and a `toRequest` case:

```javascript
    case 'open_picker':
      return { method: 'POST', url: `${base}/api/ui/open-picker`, body: { sessionId: session, kind: args.kind } };
```

- [ ] **Step 6: Handle the frame in `web/src/App.tsx`** — subscribe and open the overlay:

```typescript
useEffect(() => onMessage('open_picker', (m) => {
  if (m.kind === 'gallery') setView({ kind: 'global', key: 'gallery' });
  else if (m.kind === 'vault') setView({ kind: 'global', key: 'vault' });
  else if (m.kind === 'artifact') { if (m.sessionId) setActiveId(m.sessionId); setPaletteOpen(true); } // ⌘K link-artifact (Theme-1 sharing action)
}), [onMessage]);
```

- [ ] **Step 7: Run the test + full gate**

Run: `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add server/routes/ui.ts mcp/fleet-mcp.js server/index.ts server/types.ts web/src/types.ts web/src/App.tsx test/e2e/command-system.spec.js
git commit -m "feat(commands): open_picker MCP tool → /api/ui/open-picker → tower opens the overlay (callback model)"
```

---

## Self-Review

**Spec coverage (§2.3):**
- User-session plugin loaded via `--plugin-dir` (fixes "/remember doesn't show up") → Task 1. ✓
- Agent-executed commands (`/remember`, `/recall`, `/preference`) → Task 1 SKILL.md → existing fleet MCP tools. ✓
- Tower-callback commands (`/artifact`, `/gallery`, `/vault`) via `open_picker` → Tasks 1 (commands) + 2 (tool + callback). ✓
- ⌘K palette "link artifact" → already shipped in the Theme-1 sharing plan; `open_picker(kind:'artifact')` reuses it (Task 2 Step 6). ✓
- No raw-input interception (callback model) → confirmed: everything rides Claude's slash machinery + the `broadcastAll` bus. ✓
- **Deferred to Theme 3:** `/rename` + the `rename` MCP tool (tied to §3.2's tool).

**Placeholder scan:** none. The live "/" menu can't be asserted (the suite never runs real `claude`); Task 1 verifies the *wiring* (spawn argv via a fake-`claude` shim) and the SKILL.md files exist; Task 2 verifies the callback path end-to-end.

**Type consistency:** the `open_picker` frame shape (`type/kind/sessionId`) is identical in `server/routes/ui.ts`, `server/types.ts`, `web/src/types.ts`, and the `App.tsx` subscriber; `open_picker(kind)` enum (`artifact|gallery|vault`) matches across the MCP tool, the REST `KINDS` guard, and the client switch.

---

## Theme 2 complete

Three green-gate-shippable plans: **2a context-menu primitive → 2b vault three-pane + mutations → 2c command system.** Recommended order is 2a → 2b → 2c (2b consumes 2a's primitive; 2c is independent but naturally last). Themes 3–5 become their own plans next.
