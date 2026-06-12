# Persisted sessions in the tree + server TS modularization — design

- **Date:** 2026-06-12
- **Status:** Approved (brainstorm) — pending spec review
- **Scope:** Two coupled efforts in one spec, sequenced: (A) decompose the `server.js`
  monolith into a modular TypeScript `server/` folder; (B) surface persisted (stopped)
  sessions in the Feature▸Session tree, built inside that new structure.

## Context & motivation

The Feature▸Session tree shows sessions from `GET /api/sessions`, which returns **only
live, in-memory PTYs** (`[...sessions.values()]`, `server.js`). Every session also has a
durable `meta.json` on disk under
`vault/projects/<project>/features/<feature>/sessions/<id>/`, plus a resumable transcript.
But the moment a session's PTY exits — or the server restarts — its row disappears from the
tree even though it is fully resumable. After a restart the tree is empty until you create
new sessions.

**Goal:** show those dormant sessions inline in the tree, visually marked, and resume one
with a single click. The user also asked to take this opportunity to break `server.js` out of
its single-file form into a modular TypeScript `server/` folder.

## Decisions locked during brainstorming

1. **Visual treatment (chosen: "C — just another status").** A stopped session renders
   inline in the same list as live ones, distinguished only by a dot **color** (slate). No
   separate "resumable" sub-group, no dimming.
2. **Click action: resume instantly.** Clicking a stopped row spawns `claude --resume`
   immediately and switches to the new live terminal.
3. **Scope: all non-archived.** Every persisted session under its feature is shown except
   ones explicitly archived.
4. **`×` on a stopped row = archive (hide), with a confirmation dialog first.** Never a hard
   delete (invariant 9). `×` on a *live* row keeps today's DELETE-PTY behavior.
5. **Migration scope: `server.js` → TS `server/`; `lib/` stays JS** (imported via
   `allowJs`), migrated opportunistically later.
6. **Run/build: `tsx`** — run TypeScript directly, no compile/`dist` step. Type-checking is
   a separate `tsc --noEmit` gate.

---

## Part A — Server TypeScript modularization

### Goals / non-goals

- **Goal:** `server.js` (936 lines) becomes a `server/` folder of focused TS modules with
  clear boundaries; behavior is **identical** (the existing e2e suite is the contract).
- **Non-goal:** migrating `lib/` to TS, or any behavior change. Part A is a pure refactor;
  the feature (Part B) is layered on only after the port is green.

### Tooling

- **`tsconfig.json`** (server-oriented): `target` ES2022, `module` `NodeNext`,
  `moduleResolution` `NodeNext`, `esModuleInterop: true`, `allowJs: true` (so `lib/*.js`
  imports type as `any` without migration), `checkJs: false`, `strict: true`,
  `noEmit: true`, `skipLibCheck: true`. Scope `include` to `server/**/*`.
- **Dev deps:** `tsx`, `typescript`, `@types/node`, `@types/express`, `@types/ws`.
  `node-pty` ships its own types.
- **`package.json` scripts:**
  - `start`: `tsx server/index.ts` (replaces `node server.js`).
  - `typecheck`: `tsc --noEmit` (new; CI/pre-merge gate, since `tsx` does not type-check).
  - `build`, `dev`, `test` unchanged in intent (`build` still Vite→`public/`; `dev` still
    Vite + proxy to `:3000`).
- **e2e harness:** `test/helpers/server.js` boots the real server on an ephemeral port — it
  spawns `tsx server/index.ts` (cwd repo root) instead of `node server.js`. Deterministic
  `CMD`/hermetic vault env unchanged.

### The `deps`-context (dependency injection) pattern

Route modules are **factories**: `makeSessionsRouter(deps) → express.Router`. `deps` is a
small typed context object carrying shared state and primitives —
`{ sessions, transcripts, spawnSession, summarize, broadcast, broadcastAll, listPersisted,
orchestrator, … }`. This keeps the core PTY/registry state in one module (`registry.ts`),
makes each route file independently readable, and means no module reaches into another's
internals. `index.ts` constructs `deps` once and threads it to every factory.

### Module breakdown

```
server/
  index.ts          entry: express app, http server, WebSocketServer, mount routers,
                    register ops, rebuildManifest() at boot, server.listen()
  config.ts         env (CMD/DEFAULT_CMD, PORT, ENABLE_TOOL_SEARCH, FLEET_* , RESUME_BASE),
                    BUFFER_LIMIT, tokenize(), withFleetConfig(), optionalRequire()
  types.ts          Session, SessionSummary, WS client→server / server→client message unions
  registry.ts       sessions Map, transcripts Map; spawnSession(), summarize(),
                    setStatus(), nextSessionLabel(), autoTrackFromSettings(); PTY onData
                    buffer ring + onExit guard.  Invariants: registry decoupled from
                    sockets (PTY killed only on DELETE or onExit, never WS close);
                    onExit only deletes if registry entry is still the same object.
  broadcast.ts      allSockets set; broadcast(session,msg), broadcastAll(msg)
  ws.ts             wss 'connection': attach / input / resize / detach / resume.
                    Invariants: attach replays buffer exactly once then streams; resume
                    re-subscribes WITHOUT replay; switching is client-side show/hide.
  persisted.ts      NEW (Part B) — enumerate vault meta.json, merge with live, dedup by
                    transcriptId, archive flag. (See Part B.)
  ops/register.ts   Orchestrator construction + registerOp(...) wiring; newestVaultMtime(),
                    isVaultIdle(); orchestrator.on('op', …) → broadcastAll.
  routes/
    sessions.ts     GET/POST/DELETE /api/sessions, :id/rename|move|duplicate|restart|
                    add-dir|resume|archive(new); bus: :id/status, :id/transcript
    projects.ts     GET /api/projects
    features.ts     GET/POST /api/features
    artifacts.ts    POST /api/artifacts; mounts artifactsRouter
    ops.ts          /api/ops*, /api/conflicts*
    graph.ts        GET /api/graph
    diff.ts         /api/sessions/:id/diff|stage|unstage|commit
    cost.ts         GET /api/sessions/:id/cost
    inbox.ts        GET /api/inbox
    files.ts        /api/sessions/:id/files|file; mounts filesRouter, memoryRouter,
                    sessionBusRouter
```

`lib/` is untouched and imported as today (`import { listProjects } from '../lib/projects'`),
typed `any` under `allowJs`.

### Migration approach

`server.js` is ported in **one pass** into the modules above — a mechanical move, not a
rewrite: the same code lands in a typed home. `server.js` is then deleted and `npm start` +
the test harness point at `server/index.ts`. The **full existing e2e suite passing is the
proof** behavior was preserved. No feature code is added in this step.

---

## Part B — Persisted sessions in the tree

### Server

**Enumeration (`persisted.ts`).** Index every `sessions/<id>/meta.json` into the **manifest**
(extend `lib/vault/manifest.js`'s `indexFile`) so the list is derived at boot
(`rebuildManifest`) and refreshed on writes (`reindexScope`) — the tree reads from memory,
not a per-request disk walk. From each `meta.json` + its path, derive a record:
`{ id, name, name_source, tags, status, cost, transcriptId, createdAt, project(segment),
feature(segment), cwd, archived }`. **Skip** the reserved `internal` project segment.
Maintain an `id → { project, feature }` index so `resume`/`archive` resolve scope
server-side (never trusting the client).

**Merge into `GET /api/sessions`.** Return live registry sessions ∪ persisted records:

- **Dedup by `transcriptId`, not `id`** (critical): a persisted record whose `transcriptId`
  is present in the live `transcripts` map is **suppressed** — because `/resume` spawns a
  *fresh* UUID, so an id-keyed dedup would show the same conversation twice (one live, one
  stopped) the instant you resume. `transcriptId` dedup is correct whether `claude --resume`
  *continues* the transcript (live row wins; stopped row collapses) or *forks* a new id
  (stopped row remains as a pre-divergence checkpoint).
- Each summary gains **`running: boolean`**. Persisted-only rows: `running:false`, derived
  status **`'stopped'`** (ignoring any stale `meta.status`), `projectPath = cwd = meta.cwd`,
  `projectName` looked up from `listProjects()` by path (fallback: cwd basename).
- Records with `archived:true` are filtered out (scope decision 3).
- Reserved sessions stay filtered (decision: enumerator skips `internal`; live filter
  unchanged).

**Extend `POST /api/sessions/:id/resume`.** Today, when `:id` isn't live it falls back to
`process.cwd()` for the spawn's cwd/project/feature — wrong for a stopped row. Resolve the
stopped session's `{ cwd, project, feature, transcriptId }` from the persisted index (or
accept them in the body) and spawn `claude --resume <transcriptId>` in the **correct** scope.
Rows with `transcriptId === null` are **non-resumable** (rendered disabled; the route 400s).

**New `POST /api/sessions/:id/archive`.** Resolve the session's scope from the persisted
index, write `archived:true` into its `meta.json` via the atomic writer, `reindexScope` so
the enumerator drops it, then `broadcast('tree')`. Idempotent. Never deletes (invariant 9).

**Broadcast `tree` on exit/resume** so a row flips live↔stopped without a manual refresh.

### Frontend

- **`types.ts`:** add `running?: boolean` to `SessionSummary`; allow `'stopped'` in
  `SessionStatus`.
- **`SessionTree.tsx`:** add `STATUS_COLOR['stopped']` (slate, e.g. `#5a6a8c`) and a low
  `STATUS_RANK['stopped']` (≤ `exited`). Rendering stays uniform (choice C). `onCloseSession`
  branches: running → today's DELETE; stopped → **confirm dialog**, then `POST :id/archive`.
- **`App.tsx`:**
  - `activate(id)`: if `running`, behave as today (show terminal). If not, `POST
    :id/resume` with its `transcriptId`; on the returned live session, add it to `sessions`,
    set `activeId`, let `Terminals` attach. (If resume returns `'focus'`, just activate the
    existing live id.)
  - **Boot** picks the first **running** session for auto-activation — never a stopped one
    (auto-resuming on page load would silently spawn a `claude`). If none are running, land
    on the project view without activating.
  - `closeSession(id)` branches running vs stopped as above (confirm + archive).
- **`Terminals.tsx`:** mount/attach an xterm **only for `running` sessions**. A stopped row
  has no PTY; attaching would target a non-existent server session.

### Data shape additions (`SessionSummary`)

```
running: boolean          // true = live PTY in registry; false = persisted-only
status: … | 'stopped'     // derived for running:false rows
// projectPath / cwd / project / feature / transcriptId / name / tags / cost as today,
// sourced from meta.json + path for persisted rows
```

## Edge cases & invariants held

- **Attach-once replay:** a resumed session is a new live id → fresh terminal; no double
  attach. Switching visible sessions stays pure show/hide.
- **Registry decoupled from sockets:** unchanged; persisted enumeration is read-only over
  disk/manifest and never spawns a PTY.
- **transcriptId dedup** prevents the live+stopped double after resume.
- **Boot never auto-spawns** (first *running* session only).
- **Null transcript** rows are disabled (non-resumable).
- **Reserved/internal** sessions excluded from both live and persisted lists.
- **No hard delete** (archive flag, invariant 9); structural writes via the atomic writer.

## Testing (end-to-end only, per repo mandate)

Using `test/helpers/server.js` (real server on an ephemeral port, hermetic temp vault,
deterministic `CMD`, no live `claude`):

- **Part A regression:** the entire existing e2e suite passes against `tsx server/index.ts`
  — the contract that the port preserved behavior.
- **Enumeration:** seed the vault with stopped `meta.json` session dirs (no live PTY) → `GET
  /api/sessions` includes them with `running:false`, `status:'stopped'`, correct
  `feature`/`projectPath`.
- **Resume on activate:** with a deterministic `FLEET_RESUME_CMD` (e.g. `cat`/echo, never
  real `claude`), activating a stopped session spawns a new live session in the right scope;
  assert `running:true` appears and the stopped row collapses (transcriptId dedup).
- **Dedup:** a persisted record sharing a live session's `transcriptId` does not appear
  twice (live wins).
- **Archive:** `POST :id/archive` writes `archived:true` and the row disappears from the
  list; re-posting is idempotent; the file is never deleted.
- **Reserved hidden;** null-transcript row disabled / 400s on resume.

## Build order (each step keeps e2e green)

1. **TS tooling** — `tsconfig.json`, deps, `start`/`typecheck` scripts.
2. **Port** `server.js` → `server/*.ts`, behavior-identical; switch `start` + test harness;
   full e2e green.
3. **Feature server** — `persisted.ts` + manifest indexing, merge into `/api/sessions`,
   `/resume` scope fix, `/archive` route.
4. **Feature frontend** — types, slate `stopped` dot, activate-resumes, `Terminals`
   running-only, `×`→confirm→archive, boot picks running.
5. **e2e** — enumeration, resume, dedup, archive, reserved/null-transcript.

## Open item (verify during implementation, not blocking)

Whether `claude --resume <T>` **continues** transcript `T` or **forks** a new transcript id.
`transcriptId` dedup is robust either way (continuation → stopped row collapses into the
live one; fork → stopped row remains as a pre-divergence checkpoint). Confirm which, and
document the observed behavior where the dedup lives.
