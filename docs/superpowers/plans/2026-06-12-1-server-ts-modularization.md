# Server TypeScript Modularization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Decompose the 936-line `server.js` monolith into a modular TypeScript `server/` folder, behavior-identical, run via `tsx`.

**Architecture:** Pure refactor — a mechanical move of existing code into focused TS modules wired by a `deps`-context object. `lib/` stays JavaScript, imported via `allowJs`. The **full existing Playwright e2e suite passing is the contract** that behavior was preserved. No feature code is added here (that's Plan 2).

**Tech Stack:** Node, TypeScript (run with `tsx`, no build step), Express, `ws`, `node-pty`, Playwright (e2e only — this repo has NO unit/TDD tests; CLAUDE.md mandate).

---

## Testing note (repo mandate overrides the skill's TDD pattern)

CLAUDE.md: *"Testing is end-to-end only — no TDD, no unit tests."* So this plan has **no failing-unit-test-first steps**. The single test gate for the whole port is: **`npm test` (the existing suite) stays green** after the swap. Commit only when green.

## File structure (what moves where)

`server.js` is read-only reference during the port; each section moves verbatim (bodies unchanged) into a typed module, with only import lines and `deps` wiring rewritten and type annotations added at boundaries. Source line ranges below are from the current `server.js`.

| New file | Responsibility | Moves from `server.js` |
|---|---|---|
| `server/config.ts` | env constants (`DEFAULT_CMD`, `PORT`, `BUFFER_LIMIT`, `RESUME_BASE`, `ENABLE_TOOL_SEARCH`), `tokenize()`, `withFleetConfig()`, `optionalRequire()` | ~37–93, 187–194, 67–88 |
| `server/types.ts` | `Session`, `SessionSummary`, WS message unions (mirror `web/src/types.ts`) | (new typings, no logic) |
| `server/registry.ts` | `sessions` Map, `transcripts` Map, `spawnSession()`, `summarize()`, `setStatus()`, `nextSessionLabel()`, `autoTrackFromSettings()`, PTY `onData`/`onExit` | 89–306 |
| `server/broadcast.ts` | `allSockets` set, `broadcast()`, `broadcastAll()` | 94–113 |
| `server/ops/register.ts` | `Orchestrator` construction + all `registerOp()`, `newestVaultMtime()`, `isVaultIdle()`, `orchestrator.on('op', …)` | 308–376 |
| `server/ws.ts` | `wss` `'connection'` handler (attach/resume/input/resize/detach/close) | 872–923 |
| `server/routes/sessions.ts` | `/api/sessions` CRUD + `:id/{rename,move,duplicate,restart,add-dir,resume}` + bus `:id/{status,transcript}` | 385–525, 827–870 |
| `server/routes/projects.ts` | `GET /api/projects` | 380–384 |
| `server/routes/features.ts` | `GET/POST /api/features` | 527–541 |
| `server/routes/artifacts.ts` | `POST /api/artifacts` + mount `artifactsRouter` | 543–571 |
| `server/routes/ops.ts` | `/api/ops*`, `/api/conflicts*` | 573–675 |
| `server/routes/graph.ts` | `GET /api/graph` | 676–711 |
| `server/routes/diff.ts` | `/api/sessions/:id/{diff,stage,unstage,commit}` + `sessionCwd()` | 712–763 |
| `server/routes/cost.ts` | `GET /api/sessions/:id/cost` | 764–774 |
| `server/routes/inbox.ts` | `GET /api/inbox` | 775–805 |
| `server/routes/files.ts` | `GET /api/sessions/:id/{files,file}` + mount `filesRouter`, `memoryRouter`, `sessionBusRouter` | 806–824 + the `app.use(...)` mounts |
| `server/index.ts` | build `app`/`server`/`wss`, construct `deps`, mount all routers, register ops, `rebuildManifest()`, `ensureGraphifyignore()`, `server.listen()` + boot log | 1–66, 925–936 |

**The `deps` context** (constructed once in `index.ts`, threaded to every router factory and to `ws.ts`):

```ts
// server/types.ts
export interface Deps {
  sessions: Map<string, Session>;
  transcripts: Map<string, string>;
  spawnSession: (project: SpawnInput) => Session;
  summarize: (s: Session) => SessionSummary;
  setStatus: (s: Session, next: SessionStatus) => void;
  broadcast: (s: Session, msg: ServerMessage) => void;
  broadcastAll: (msg: ServerMessage) => void;
  orchestrator: Orchestrator;
}
```

Each route module exports a factory: `export function makeSessionsRouter(deps: Deps): express.Router`.

---

### Task 1: TypeScript tooling

**Files:**
- Create: `tsconfig.json`
- Modify: `package.json` (scripts + devDependencies)

- [ ] **Step 1: Create `tsconfig.json` (server-scoped)**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "CommonJS",
    "moduleResolution": "node",
    "esModuleInterop": true,
    "allowJs": true,
    "checkJs": false,
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "forceConsistentCasingInFileNames": true
  },
  "include": ["server/**/*.ts"]
}
```

- [ ] **Step 2: Add deps + scripts to `package.json`**

Add to `devDependencies`: `"tsx": "^4.19.2"`, `"@types/express": "^4.17.21"`, `"@types/ws": "^8.5.13"`. Change/add scripts:

```json
"start": "tsx server/index.ts",
"typecheck": "tsc --noEmit"
```

(`build`, `dev`, `test` unchanged.)

- [ ] **Step 3: Install**

Run: `npm install`
Expected: `tsx`, `@types/express`, `@types/ws` resolved; no native rebuild errors.

- [ ] **Step 4: Sanity-check tsx can run a trivial TS entry**

Create a throwaway `server/index.ts` containing `console.log('Claude web terminal:  boot-check');` then run `npx tsx server/index.ts`.
Expected: prints the line and exits. (It will be overwritten in Task 8.)

- [ ] **Step 5: Commit**

```bash
git add tsconfig.json package.json package-lock.json
git commit -m "build: add tsx + tsconfig for server TS port"
```

---

### Task 2: `config.ts` + `types.ts`

**Files:**
- Create: `server/config.ts`, `server/types.ts`

- [ ] **Step 1: Move config**

Into `server/config.ts`, move verbatim (bodies unchanged): the `DEFAULT_CMD`/`PORT`/`BUFFER_LIMIT`/`RESUME_BASE`/`ENABLE_TOOL_SEARCH` constant derivations (server.js ~37–66), `optionalRequire()` (67–73), `tokenize()` (74–88), `withFleetConfig()` (187–194). Convert `const X = require(...)` for Node built-ins to `import` where the dep is typed (`import path from 'path'`); keep `optionalRequire`'s internal `require()` as-is (allowed under CommonJS target). Export every symbol the other modules need: `export { DEFAULT_CMD, PORT, BUFFER_LIMIT, RESUME_BASE, tokenize, withFleetConfig, optionalRequire };`

- [ ] **Step 2: Author `server/types.ts`**

Define `Session` (the registry record shape — mirror the object built at server.js 238–259, all fields incl. `pty`, `buffer`, `clients: Set<WebSocket>`, `reserved`, `lastActivity`, `_replaced?`, `_settingsWatcher?`), `SpawnInput` (the `project` arg shape of `spawnSession`: `{ path; project?; name?; feature?; id?; cmd?; meta?; env? }`), `SessionSummary` + `SessionStatus` + `ServerMessage` (copy from `web/src/types.ts` verbatim so the wire contract is identical), and the `Deps` interface (above).

- [ ] **Step 3: Typecheck**

Run: `npm run typecheck`
Expected: PASS (these two files have no cross-module deps yet).

- [ ] **Step 4: Commit**

```bash
git add server/config.ts server/types.ts
git commit -m "refactor(server): extract config + types modules"
```

---

### Task 3: `registry.ts` + `broadcast.ts`

**Files:**
- Create: `server/registry.ts`, `server/broadcast.ts`

- [ ] **Step 1: Move broadcast**

Into `server/broadcast.ts`, move `allSockets` (the `Set` from server.js ~63), `broadcast()` (94–105), `broadcastAll()` (106–113). Export `export const allSockets = new Set<WebSocket>(); export function broadcast(...); export function broadcastAll(...);`. `broadcast` iterates `session.clients`; `broadcastAll` iterates `allSockets` — bodies unchanged.

- [ ] **Step 2: Move registry**

Into `server/registry.ts`, move the `sessions` Map + `transcripts` Map (server.js ~58–62), `nextSessionLabel()` (89–93), `setStatus()` (114–151), `autoTrackFromSettings()` (152–186), and `spawnSession()` (195–287) + `summarize()` (289–306). Bodies move verbatim. Rewire imports: `broadcast`/`broadcastAll` from `./broadcast`; `DEFAULT_CMD`/`tokenize`/`withFleetConfig` from `./config`; `lib/*` imports unchanged (now `import`). Keep the PTY `onData` ring-buffer and `onExit` guard EXACTLY (invariant: PTY killed only on DELETE or onExit; `onExit` deletes only if `sessions.get(id) === session`).

- [ ] **Step 3: Typecheck**

Run: `npm run typecheck`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add server/registry.ts server/broadcast.ts
git commit -m "refactor(server): extract registry + broadcast (PTY core)"
```

---

### Task 4: `ops/register.ts`

**Files:**
- Create: `server/ops/register.ts`

- [ ] **Step 1: Move ops wiring**

Move server.js 308–376 verbatim: `Orchestrator` construction, every `orchestrator.registerOp(...)`, `newestVaultMtime()`, `isVaultIdle()`, and `orchestrator.on('op', op => broadcastAll(...))`. Export a factory `export function makeOrchestrator(deps: Pick<Deps,'sessions'|'spawnSession'|'broadcastAll'>): Orchestrator` that returns the wired orchestrator (the handlers that spawn internal sessions need `spawnSession`). Keep `lib/ops/*` and `lib/conflicts` imports unchanged.

- [ ] **Step 2: Typecheck → Commit**

Run: `npm run typecheck` (Expected: PASS)
```bash
git add server/ops/register.ts
git commit -m "refactor(server): extract ops orchestrator wiring"
```

---

### Task 5: `ws.ts`

**Files:**
- Create: `server/ws.ts`

- [ ] **Step 1: Move the connection handler**

Export `export function attachWebSocket(wss: WebSocketServer, deps: Deps): void`. Inside, move server.js 874–923 verbatim (attach replays buffer once; resume re-subscribes with NO replay; input/resize/detach; `close` removes the socket from `allSockets` + each session's `clients` but never kills PTYs). Source `sessions`/`setStatus`/`allSockets` from `deps`/`./broadcast`. **Preserve the attach-once and resume-no-replay invariants exactly.**

- [ ] **Step 2: Typecheck → Commit**

Run: `npm run typecheck` (Expected: PASS)
```bash
git add server/ws.ts
git commit -m "refactor(server): extract websocket handler"
```

---

### Task 6: `routes/*.ts`

**Files:**
- Create: `server/routes/{sessions,projects,features,artifacts,ops,graph,diff,cost,inbox,files}.ts`

- [ ] **Step 1: Create each router factory**

For each file, export `export function make<Name>Router(deps: Deps): express.Router`, build `const r = express.Router()`, and move the corresponding `app.<verb>(...)` handlers from the line ranges in the File-structure table — **bodies verbatim**, only `app.` → `r.` and pulling `sessions`/`spawnSession`/`summarize`/`broadcast`/`broadcastAll`/`orchestrator` from `deps`. `routes/files.ts` also returns the three `app.use` mounts as `r.use(filesRouter)` etc. Keep all `lib/*` imports. `routes/diff.ts` keeps the local `sessionCwd()` helper.

- [ ] **Step 2: Typecheck after each file**

Run: `npm run typecheck`
Expected: PASS (a router with no consumer yet still type-checks).

- [ ] **Step 3: Commit (one commit per 2–3 routers is fine)**

```bash
git add server/routes/
git commit -m "refactor(server): split REST handlers into route modules"
```

---

### Task 7: `index.ts` wiring + cutover

**Files:**
- Create: `server/index.ts` (overwriting the Task-1 stub)
- Modify: `test/helpers/server.js:35`
- Delete: `server.js`

- [ ] **Step 1: Write `server/index.ts`**

Recreate the top/bottom of server.js (1–66, 925–936): `import express`, build `app`, `app.use(express.json())` and any existing middleware/`express.static('public')`, create `http.createServer(app)` and `new WebSocketServer({ server })`. Then:

```ts
const deps: Deps = { sessions, transcripts, spawnSession, summarize, setStatus, broadcast, broadcastAll, orchestrator: makeOrchestrator({ sessions, spawnSession, broadcastAll }) };
app.use(makeProjectsRouter(deps));
app.use(makeSessionsRouter(deps));
app.use(makeFeaturesRouter(deps));
app.use(makeArtifactsRouter(deps));
app.use(makeOpsRouter(deps));
app.use(makeGraphRouter(deps));
app.use(makeDiffRouter(deps));
app.use(makeCostRouter(deps));
app.use(makeInboxRouter(deps));
app.use(makeFilesRouter(deps));
attachWebSocket(wss, deps);
rebuildManifest();
try { ensureGraphifyignore(VAULT_ROOT); } catch { /* non-fatal */ }
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Claude web terminal:  http://127.0.0.1:${PORT}`);
  console.log(`Default command:  ${DEFAULT_CMD}`);
});
```

**Preserve the exact boot log string `Claude web terminal:`** — the e2e harness waits on it. Preserve `127.0.0.1` bind (SECURITY invariant). Keep route registration order matching server.js (some `:id` routes vs static collisions depend on order).

- [ ] **Step 2: Point the e2e harness at tsx**

In `test/helpers/server.js`, change the spawn (line 35) from:
```js
const child = spawn('node', ['server.js'], {
```
to:
```js
const child = spawn(path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx'), ['server/index.ts'], {
```

- [ ] **Step 3: Delete `server.js`**

Run: `git rm server.js`

- [ ] **Step 4: Typecheck**

Run: `npm run typecheck`
Expected: PASS (no unresolved symbols).

- [ ] **Step 5: Smoke-boot**

Run: `npm start` in a scratch shell; confirm it prints `Claude web terminal:  http://127.0.0.1:3000` and serves `GET /api/projects`. Stop it.

- [ ] **Step 6: Full e2e gate (the contract)**

Run: `npm test`
Expected: the ENTIRE existing suite passes — identical to pre-port. This proves behavior was preserved. If anything fails, the port changed behavior; fix the offending module before committing.

- [ ] **Step 7: Commit**

```bash
git add server/index.ts test/helpers/server.js
git rm server.js
git commit -m "refactor(server): cut over to modular tsx server/ (e2e green)"
```

---

## Self-review (completed during authoring)

- **Spec coverage:** Every server.js line range is assigned a destination module (table). `lib/` untouched (allowJs). `tsx` run, `typecheck` gate, harness swap, `server.js` deletion all have tasks. ✓
- **Placeholders:** none — port steps cite exact line ranges + the deps interface; new code (`index.ts`, tsconfig, harness edit) is shown in full. ✓
- **Type consistency:** `Deps`, `makeXRouter(deps)`, `attachWebSocket(wss, deps)`, `makeOrchestrator(...)` names are used identically across Tasks 2–7. ✓
- **Invariants preserved:** registry-decoupled-from-sockets, attach-once/resume-no-replay, `127.0.0.1` bind, boot-log string, route order — each called out in its task. ✓

## After this plan

Plan 2 (`2026-06-12-2-persisted-sessions-in-tree.md`) layers the feature onto these modules.
