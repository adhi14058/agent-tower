# Theme 3b — AI Rename MCP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the agent name its own session (≤5 words) via a `rename` MCP tool, with the right `name_source` rules — automatic agent names never clobber a manual name, but an explicit "Rename with AI" does (#16).

**Architecture:** The `rename` route gains a `source` param: `manual` (UI, default) always wins and sets `name_source:'manual'`; `agent` (the MCP tool) sets `name_source:'auto'` **only if** the current source isn't `manual`. A SessionStart preamble line tells the agent to call `rename` once it understands the task (the existing first-prompt transcript heuristic stays as a fallback — it already skips once a name is `auto`). The context-menu **"Rename with AI"** hits a new `rename-with-ai` route that unlocks `name_source` to `auto` then injects `/rename` into the PTY, so the agent's rename applies even over a manual name.

**Tech Stack:** TS (`server/routes/sessions.ts`), CJS (`mcp/fleet-mcp.js`, `lib/vault/context.js`), Claude plugin (`skills/fleet-user/skills/fleet-rename/SKILL.md`), React+TS (the 2a session-row menu), Playwright e2e. Builds on Theme 2c (the user plugin) + Theme 2a (the context menu).

**Green gate:** `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`

---

## File Structure

**Create:** `skills/fleet-user/skills/fleet-rename/SKILL.md`

**Modify:**
- `server/routes/sessions.ts:140-151` — `rename` accepts `source`; ≤5-word clamp; `name_source` rules. Add `POST …/rename-with-ai`.
- `mcp/fleet-mcp.js` — add the `rename` tool + `toRequest` case.
- `lib/vault/context.js:38-46` — add the "rename early" preamble line.
- `web/src/components/SessionTree.tsx` — the 2a `sessionMenu` gains "Rename with AI".
- Test: `test/e2e/ai-rename.spec.js` (new).

---

## Task 1: `rename` route — source rules + ≤5-word clamp

**Files:**
- Modify: `server/routes/sessions.ts:140-151`
- Test: `test/e2e/ai-rename.spec.js`

- [ ] **Step 1: Write the failing test** (new `test/e2e/ai-rename.spec.js`)

```javascript
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server');
const CWD = process.cwd();
async function post(b, p, body) { const r = await fetch(`${b}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, json: await r.json().catch(() => null) }; }
async function newSession(b, extra) { const r = await post(b, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) }); expect(r.status).toBe(201); return r.json; }
const meta = (v, id) => JSON.parse(fs.readFileSync(path.join(v, 'sessions', id, 'meta.json'), 'utf8'));

test('rename: agent source sets auto + clamps to 5 words; manual wins; agent never clobbers manual', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    // agent rename: 7 words → clamped to 5, name_source auto
    await post(srv.baseURL, `/api/sessions/${s.id}/rename`, { name: 'one two three four five six seven', source: 'agent' });
    let m = meta(srv.vaultDir, s.id);
    expect(m.name).toBe('one two three four five');
    expect(m.name_source).toBe('auto');
    // manual rename wins
    await post(srv.baseURL, `/api/sessions/${s.id}/rename`, { name: 'my manual name' });
    expect(meta(srv.vaultDir, s.id).name_source).toBe('manual');
    // a subsequent AGENT rename is a no-op over manual
    await post(srv.baseURL, `/api/sessions/${s.id}/rename`, { name: 'agent override attempt', source: 'agent' });
    m = meta(srv.vaultDir, s.id);
    expect(m.name).toBe('my manual name');
    expect(m.name_source).toBe('manual');
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/ai-rename.spec.js -g "agent source sets auto"`
Expected: FAIL — the route ignores `source`, always sets `name_source:'manual'`, and doesn't clamp.

- [ ] **Step 3: Rewrite the rename handler** (`server/routes/sessions.ts:140-151`)

```typescript
  r.post('/api/sessions/:id/rename', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    const persisted = session ? session.meta : readSessionMeta(req.params.id);
    if (!persisted) return res.status(404).json({ error: 'no such session' });
    const source = (req.body || {}).source === 'agent' ? 'agent' : 'manual';
    let name = String((req.body || {}).name || '').trim();
    if (!name) return res.status(400).json({ error: 'name is required' });
    const words = name.split(/\s+/);
    if (words.length > 5) name = words.slice(0, 5).join(' ');   // ≤5 words (#16)
    // Agent renames never clobber a manual name.
    if (source === 'agent' && persisted.name_source === 'manual') return res.json({ ok: true, name: persisted.name, skipped: true });
    persisted.name = name;
    persisted.name_source = source === 'agent' ? 'auto' : 'manual';
    writeSessionMeta(req.params.id, persisted);
    if (session) deps.broadcast(session, { type: 'renamed', sessionId: session.id, name, name_source: persisted.name_source } as any);
    else deps.broadcastAll({ type: 'renamed', sessionId: req.params.id, name, name_source: persisted.name_source } as any);
    res.json({ ok: true, name });
  });
```
(`readSessionMeta`/`writeSessionMeta` are already imported in this file.)

- [ ] **Step 4: Run the test — passes**

Run: `npx playwright test test/e2e/ai-rename.spec.js -g "agent source sets auto" && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/routes/sessions.ts test/e2e/ai-rename.spec.js
git commit -m "feat(sessions): rename source rules (agent→auto, manual wins) + ≤5-word clamp (#16)"
```

---

## Task 2: The `rename` MCP tool + command + preamble

**Files:**
- Modify: `mcp/fleet-mcp.js`, `lib/vault/context.js:38-46`
- Create: `skills/fleet-user/skills/fleet-rename/SKILL.md`
- Test: `test/e2e/ai-rename.spec.js`

- [ ] **Step 1: Add the `rename` tool** in `mcp/fleet-mcp.js` — push to `TOOLS`:

```javascript
  {
    name: 'rename',
    description: 'Rename THIS session to a concise ≤5-word label once you understand the task. The server clamps to 5 words. Does not override a name the user set manually.',
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'A ≤5-word label.' } }, required: ['name'] },
  },
```
and a `toRequest` case:

```javascript
    case 'rename':
      return { method: 'POST', url: `${base}/api/sessions/${encodeURIComponent(session)}/rename`, body: { name: args.name, source: 'agent' } };
```

- [ ] **Step 2: Add the preamble line** in `lib/vault/context.js` PREAMBLE (after the memory paragraph):

```javascript
// append inside the PREAMBLE template string:
`\n**Name your session.** Once you understand the task, call \`rename(name)\` once with a ≤5-word label. Skip if the user already named it.`
```

- [ ] **Step 3: Create the command** `skills/fleet-user/skills/fleet-rename/SKILL.md`

```markdown
---
name: fleet-rename
description: Rename the current session to a concise ≤5-word label. Invoke as /rename (optionally with the name).
version: 1.0.0
---
# /rename
Call the Fleet MCP tool `rename(name)` with a ≤5-word label that captures this session's task. If the user typed a name after `/rename`, use it.
```

- [ ] **Step 4: Verify the tool wiring** (the MCP `toRequest` is pure + unit-importable per its design) — add a quick assertion test (append to `test/e2e/ai-rename.spec.js`):

```javascript
test('rename tool maps to POST /rename with source:agent', () => {
  const { toRequest } = require('../../mcp/fleet-mcp');
  const req = toRequest('rename', { name: 'fix the proxy' }, { FLEET_SESSION: 'abc', FLEET_NOTIFY_URL: 'http://x' });
  expect(req).toMatchObject({ method: 'POST', url: 'http://x/api/sessions/abc/rename', body: { name: 'fix the proxy', source: 'agent' } });
});
```

- [ ] **Step 5: Run + commit**

Run: `npx playwright test test/e2e/ai-rename.spec.js && npm run typecheck`
Expected: PASS.

```bash
git add mcp/fleet-mcp.js lib/vault/context.js skills/fleet-user/skills/fleet-rename test/e2e/ai-rename.spec.js
git commit -m "feat(commands): rename MCP tool + /rename command + 'name your session' preamble (#16)"
```

---

## Task 3: "Rename with AI" context action

**Files:**
- Modify: `server/routes/sessions.ts`, `web/src/components/SessionTree.tsx`
- Test: `test/e2e/ai-rename.spec.js`

- [ ] **Step 1: Write the failing test** (append) — rename-with-ai unlocks + injects `/rename`

```javascript
const { connect, sleep } = require('../helpers/ws');
test('rename-with-ai: unlocks a manual name to auto and injects /rename into the PTY', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    await post(srv.baseURL, `/api/sessions/${s.id}/rename`, { name: 'manual name' });   // manual lock
    const ws = await connect(srv.wsURL); ws.send(JSON.stringify({ type: 'attach', sessionId: s.id }));
    let buf = ''; ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'output') buf += m.data; });
    const r = await post(srv.baseURL, `/api/sessions/${s.id}/rename-with-ai`, {});
    expect(r.status).toBe(200);
    await sleep(300);
    expect(meta(srv.vaultDir, s.id).name_source).toBe('auto');   // unlocked
    expect(buf).toContain('/rename');                            // cat echoed the injected command
    ws.close();
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/ai-rename.spec.js -g "rename-with-ai"`
Expected: FAIL — route 404.

- [ ] **Step 3: Add the route** in `server/routes/sessions.ts`

```typescript
  r.post('/api/sessions/:id/rename-with-ai', (req: express.Request, res: express.Response) => {
    const session = deps.sessions.get(req.params.id);
    const persisted = session ? session.meta : readSessionMeta(req.params.id);
    if (!persisted) return res.status(404).json({ error: 'no such session' });
    persisted.name_source = 'auto';                     // unlock so the agent rename applies
    writeSessionMeta(req.params.id, persisted);
    if (session) { try { session.pty.write('/rename\r'); } catch { /* ignore */ } }
    res.json({ ok: true });
  });
```

- [ ] **Step 4: Wire the context-menu item** in `web/src/components/SessionTree.tsx` — add to the 2a `sessionMenu(s)` array (after "Rename"):

```typescript
  { label: 'Rename with AI', onClick: () => fetch(`/api/sessions/${s.id}/rename-with-ai`, { method: 'POST' }) },
```

- [ ] **Step 5: Run the full gate + commit**

Run: `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`
Expected: PASS.

```bash
git add server/routes/sessions.ts web/src/components/SessionTree.tsx test/e2e/ai-rename.spec.js
git commit -m "feat(sessions): 'Rename with AI' unlocks + triggers an agent rename even over a manual name (#16)"
```

---

## Self-Review

**Spec coverage (§3.2):**
- `rename(name)` MCP tool, ≤5 words enforced → Tasks 1 (clamp) + 2 (tool). ✓
- Replaces the first-prompt heuristic via a SessionStart instruction → Task 2 (preamble); the heuristic stays as a fallback (already skips once `auto`). ✓
- `name_source`: agent → `auto`, manual always wins, agent never clobbers manual → Task 1. ✓
- "Rename with AI" applies even over a manual name → Task 3 (unlock → inject). ✓
- `slug` separate from `name` → unchanged (rename never touches slug). ✓

**Placeholder scan:** none. The live agent actually choosing a name needs real `claude` (not run in-suite) — Task 2 asserts the tool *mapping* + the command/preamble exist; Task 3 asserts the unlock + injection wiring.

**Type consistency:** the rename route's `{ name, source }` body matches the MCP `toRequest` output (`source:'agent'`); `name_source` values (`default|auto|manual`) used consistently; the `Rename with AI` menu item is a `MenuItem` (Theme-2a type).
