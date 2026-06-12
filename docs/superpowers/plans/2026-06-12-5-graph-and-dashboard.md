# Graph, Dashboard & Insights Implementation Plan

**Goal:** Build the read-only / insight surfaces of the Agent Control Tower — the `rebuild-graph` ops agent (runs the `/graphify --update` skill over the vault under Plan 4's single global graph lock, idle-gated, capped fan-out, honoring `.graphifyignore`), the Cytoscape Memory-graph page (filters · node inspector · faded superseded nodes · Conflicts + Proposed-preferences sections) with a live link/backlink-index fallback, the Home dashboard, the cross-project Needs-you inbox, and the per-session Diff and Cost tabs — all themed with Phosphor.

**Architecture:** A small set of CommonJS server modules (`lib/graph.js`, `lib/rebuildGraph.js`, `lib/priceTable.js`, `lib/cost.js`, `lib/diff.js`, `lib/home.js`, `lib/inbox.js`) expose REST endpoints the React frontend renders. `rebuild-graph` is **registered into Plan 4's orchestrator** (`registerOp('rebuild-graph', handler)`, `scope: 'global'`) and, when promoted, idle-gates then spawns one `internal`-project PTY with `cwd = VAULT_ROOT` whose initial prompt runs `/graphify --update` with a fan-out cap; it returns a never-self-resolving promise settled by Plan 4's `POST /api/ops/:id/complete` bus. The Memory page reads `graphify-out/graph.json` (normalized to `{ nodes, edges }`) and **falls back to Plan 2's manifest backlink index** rendered through the *same* normalizer + Cytoscape view when `graph.json` is stale/absent. Home and Inbox aggregate over the session registry, the ops orchestrator's `list()`, transcripts, the manifest, and graphify's `cost.json`. The Diff tab shells `git` on a session's cwd; the Cost tab parses transcript usage against a bundled per-model price table.

**Tech Stack:** Node.js (`express` + `ws` + `node-pty`, existing) · React + Tailwind (Vite, from Plan 1) · **Cytoscape.js + fcose** (CDN/npm) for the graph · **Playwright** (the e2e harness from Plan 1) · the **`frontend-design` skill** + **Phosphor tokens (spec Appendix A)** for every UI surface (Memory-graph page, Home dashboard, Needs-you inbox, Diff/Cost tabs) · git shelled out via `child_process.execFile` · graphify (pinned version) run as a slash command by the `rebuild-graph` ops agent.

**Execution:** Build module-by-module, no TDD, no unit tests; run the E2E Acceptance check at the end of each task.

---

## Contracts

These are the interfaces this plan consumes from sibling plans and the spec, copied verbatim from their sources. If a consumed symbol is missing at execution time, the depended-on plan has not merged yet: stub it behind the interface (return empty / `"unavailable"`) so this plan's surfaces still render, and swap in the real call when that plan lands. This plan does **not** build the ops infra, the conflict mechanics, or any vault/memory internals.

### From Plan 1 (shell & sessions) — consumed

- **Session registry** in `server.js`: `sessions: Map<id, session>` where a session carries (MVP) `id, projectPath, projectName, label, pty, buffer, clients:Set<ws>` plus Plan-1-added fields `status` (`running`/`idle`/`needs-you`/`exited`), `cost`, `cwd`, `meta`, `transcriptId`. The MVP `summarize(s)` and `broadcast(session, msg)` helpers exist.
- **React app shell:** avatar rail with global views (Home `▦`, Memory `◔`, Vault `▤`, Ops `⚒`, Inbox `⚑`), a router, and a **tabbed panel** whose tab order is fixed: `Artifacts · Notes · Diff · Cost · Files · Memory`. This plan fills the **Diff** and **Cost** tab slots and registers the **Home**, **Memory**, **Inbox** routes.
- **WebSocket** (one per page, session-tagged) + `broadcast(session, msg)`.
- **Vite build + Tailwind theme generated from Phosphor tokens**; the Playwright e2e harness with a way to seed fixture server state (a `--fixture <dir>` boot flag or `FLEET_FIXTURE_DIR` env — Plan 1's harness convention; this plan assumes the harness can boot the server pointed at a fixture vault + fixture sessions JSON).
- **Frontend API convention:** plain `fetch('/api/...')`. This plan adds typed wrappers in `web/src/lib/insightsApi.js` (or merges into Plan 1's `api.js` if it owns one).
- A git-shell helper may exist as `lib/git.js`; if so reuse it, else this plan owns git shelling in `lib/diff.js`.

### From Plan 2 (vault & memory) — consumed

- **Vault root** (authoritative owner). Canonical accessor (Plan 1/2): `const { VAULT_ROOT } = require('./lib/vault/paths.js')` (env `FLEET_VAULT_DIR`, default `~/.fleet/vault`). This plan imports `VAULT_ROOT` directly from `lib/vault/paths.js` — no local wrapper. Plan 2 owns this module; this plan only consumes the canonical export.
- **Manifest** (invariant 12, derived/rebuildable): canonical accessor `lib/vault/manifest.js → getManifest()` (Plan 1/2) returns `{ artifacts:{...}, backlinks:{...}, files:{...}, notes:{...} }`. **`backlinks` maps note-path → `{ links: string[], backlinks: string[] }`; `notes` maps note-path → `{ title, scope, project, feature, session, superseded, supersededBy }`.** This is the **live-fallback graph data source**.
- `GET /api/preferences/proposed` (proposed-preferences inbox list) + `POST /api/preferences/proposed/:id/approve` and `POST /api/preferences/proposed/:id/dismiss` (Plan 2's approve/dismiss routes). This plan **renders** the list and wires approve/dismiss to those `:id` routes; Plan 2 owns the write/promote side. `propose_preference(text)` (MCP) and `recall(scope, query)` exist (not directly consumed here).

### From Plan 4 (ops & integration) — consumed, and where `rebuild-graph` registers

Orchestrator, `lib/ops/orchestrator.js`, class `Orchestrator extends EventEmitter` (verbatim surface this plan calls):

```js
registerOp(name, handler)                       // name -> async (op, orchestrator) => Promise
enqueue({ name, scope, args = {}, triggeredBy = 'you' })  // scope: {project,feature?,session?} | 'global' | 'preferences' | array
get(id)
complete(id)                                    // settle a running op as success
fail(id, message)                               // settle a running op as failure
appendLog(id, line)
retry(id)
list()  // -> { running:[...], queue:[...], recent:[...] }  (each op via _public)
// _public(op) shape, broadcast on the 'op' event:
//   { id, name, args, triggeredBy, scopeKeys, state, retries, sessionId, error, createdAt, startedAt, endedAt }
//   state ∈ 'queued' | 'running' | 'done' | 'failed' | 'needs-you'
```

- **The single global graph lock is the sentinel scope `'global'`** — its lock is exclusive against everything. **`rebuild-graph` is registered with `scope: 'global'`**, so only one graph build runs and it blocks/queues behind any other op (and vice-versa). This plan does **not** build the LockTable/queue/cap — it registers a handler name.
- `_start(op)` calls `handler(op, this)`. **A handler that resolves its returned promise = success; a handler that defers to the localhost callback returns a promise it never self-resolves** — the orchestrator settles it via `complete()/fail()`. This is the path `rebuild-graph` uses (long-running PTY agent).
- **Semantic-op spawn pattern** (this plan mirrors it, but with its *own* handler — `rebuild-graph` is NOT in Plan 4's `SLASH_COMMANDS` table): spawn an `internal` PTY via Plan 1's `spawnSession(descriptor)`; set `op.sessionId = session.id` (the Ops-page watch terminal); inject env; write the slash command into the PTY; the skill curls completion. Verbatim env contract:

```js
descriptor.env = {
  FLEET_OP_ID:    op.id,
  FLEET_NOTIFY_URL: notifyUrl,            // e.g. 'http://127.0.0.1:3000'
  FLEET_OP_ARGS:  JSON.stringify(op.args || {}),
}
session.pty.write('/' + slash + '\r')     // for us: '/graphify --update'
return new Promise(() => {})              // never self-resolves
```

- **`internal` project descriptor**, `lib/ops/internalProject.js`:

```js
const INTERNAL_PROJECT = Object.freeze({ name: 'internal', path: VAULT_ROOT, reserved: true });
```

- **Completion bus** (Plan 4 owns the route): `POST /api/ops/:id/complete` body `{ ok, error?, digest?, scopeDir? }` → `orchestrator.complete(id)` or `orchestrator.fail(id, error)`. `POST /api/ops/:id/log` body `{ line }`.
- **Conflict mechanics** (Plan 4 owns; this plan renders): spec §7 verbatim — `GET /api/conflicts` returns `conflicts.listConflicts(VAULT_ROOT)` (a list; each item has an `id`, a winner note, a loser note, timestamps, and `supersededBy` state). `POST /api/conflicts/:id/resolve` body `{ choice, text, title }`, `choice ∈ 'keep-winner' | 'keep-loser' | 'write-your-own' | 'reconcile'` (Plan 4 throws on any other value). `reconcile` returns `202 { reconcile: <op> }` (Plan 4 spawns the agent); the mechanical choices return the annotated note (never deletes — invariant 9; superseded notes render faded).

### From the spec — verbatim

Protocol (§7) — the REST endpoints this plan OWNS (adds to `server.js`):

```
GET  /api/graph
GET  /api/sessions/:id/diff
POST /api/sessions/:id/stage
GET  /api/sessions/:id/cost
GET  /api/inbox
```

(Plus this plan adds `POST /api/sessions/:id/commit` and `GET /api/home` — aggregation endpoints implied by §Module 5 "Home stats" and §6 screen 1 but not enumerated as bare lines in §7. The §7 list already names `GET /api/conflicts` + `POST …/resolve` and `GET/POST /api/preferences/proposed`, owned by Plans 4/2 and only *rendered* here.)

WS server→client message types relevant here (§7): `output | exit + artifact | status | renamed | cost | tree | memory`. This plan reacts to `status`, `cost`, and the orchestrator's `op` events (re-broadcast by Plan 4) to live-update Home/Inbox counters; it never re-attaches a terminal.

Phosphor design tokens (Appendix A) — every UI surface in this plan is built with the **`frontend-design` skill** themed to these (Tailwind theme is generated from them by Plan 1):

```css
--bg-0:#0a0e0c; --bg-1:#0e1411; --bg-2:#15201a; --bg-terminal:#0a0e0c;
--text-1:#cfe3d6; --text-2:#8aa896; --text-3:#5c7567;
--border-1:#16241d; --border-2:#284334;
--accent:#4ade80; --accent-text:#04130a;
--ok:#4ade80; --warn:#d9b45b; --err:#e07070;
--font-ui:"JetBrains Mono",ui-monospace,monospace; --font-mono:"JetBrains Mono",ui-monospace,monospace;
--radius-sm:2px; --radius-md:4px; --gap:8px;
```

Component rules (Appendix A): **no filled buttons** (1px border, text `--text-1`, accent border on hover); **section labels render like code comments** (`# sessions` in `--text-3`); **never** scanlines/glow/CRT; **status colors** `--ok`=active, `--warn`=needs-you, `--err`=exited/failed (drive tree/rail dots + Home counters); the **artifact iframe** keeps its own light editorial style with a **2px border**. Cytoscape cluster colors key off `--accent`/`--text-*`; **faded superseded nodes**; node text is **escaped** (LLM/vault-derived — spec §12).

Graphify execution facts (spec §Module 5 + skill `references/update.md`, confirmed): `rebuild-graph` runs the **`/graphify --update` skill**, **cwd = vault root**, **no `claude -p`, no API key** (the skill dispatches its own extraction subagents in the agent pool). Output is `graphify-out/graph.json` (community clusters + god nodes) + `cost.json`. A prose vault is **semantic-dominant** (structural extraction ≈ empty); `--update` + per-file cache hold each run to `~ceil(changed_notes / 22)` extraction subagents. Those subagents run *inside* the ops PTY and are **not** counted by the `internal` cap, so the fan-out must be capped **explicitly via the prompt**. Pin the graphify version (`graph.json` schema is not contractually stable).

---

## Conventions

- **No TDD, no unit tests.** Build a module, then run its **E2E Acceptance** block (Playwright over fixtures, or a real temp git repo, or a server-level fixture probe). Acceptance is the gate, not a pre-written failing test.
- **Pure cores, thin edges.** Parsing / normalizing / pricing / graph-mapping logic lives in pure functions so the thin Express handlers and React components are trivial; the E2E exercises them end-to-end through the real surface (we do not unit-test the cores in isolation).
- **Escape vault/LLM-derived text** wherever rendered — graph node labels, inspector body, conflict note text, diff paths (spec §12).
- **Phosphor + frontend-design:** every page/tab in this plan is generated with the `frontend-design` skill using the Appendix-A tokens above.
- **Interface stubs:** when Plan 2/4 symbols are absent, the accessor/handler degrades (empty graph → live fallback → empty; missing manifest → `{}`; missing orchestrator → in-process shim that throws on enqueue so the page shows the disconnected state). Never block on a sibling plan.
- **Fixtures live under `test/fixtures/`** (server) and `web/e2e/fixtures/` (Playwright). The fixture `graph.json`, fixture transcript, fixture manifest, and fixture sessions/ops/conflicts/preferences JSON are committed once in Task 1 and reused.
- **Commit cadence:** one commit per task after its E2E Acceptance passes; commit messages end with the repo's `Co-Authored-By` trailer.
- **Module format:** CommonJS for `lib/*` (matches the MVP `server.js`/`lib/projects.js`); ESM/JSX for `web/src/*` (Vite). Match whatever Plan 1 standardized if it differs — one style per file.

---

## Task 1: Fixtures + vault-root accessor + price table (shared foundation)

This task ships the data every later E2E reads, plus the two pure helpers with no honest standalone acceptance (folded in here, exercised by the Cost and Graph tasks).

**Files:**
- Create `lib/priceTable.js` — bundled per-model price table + `priceFor(model)`.
- Create `test/fixtures/graph.json` — a small graphify-shaped graph: ≥2 communities, ≥1 god node, edges with `confidence`, ≥1 node marked superseded, and one node whose `label` contains HTML metacharacters (`<img src=x onerror=alert(1)>`) to prove escaping.
- Create `test/fixtures/manifest.json` — `{ backlinks, notes, files, artifacts }` describing the same notes (so the live-fallback graph is comparable).
- Create `test/fixtures/transcript.jsonl` — a transcript with `usage` fields (input/output/cache tokens) and a `model`, plus a second fixture `transcript-nousage.jsonl` with the usage fields absent (drives "unavailable").
- Create `test/fixtures/{sessions,ops,conflicts,preferences}.json` — seed state for Home/Inbox/Memory Playwright runs.
- *(The committed `vault/.graphifyignore` is owned by Plan 2; this plan does not create it — the `rebuild-graph` op only ensures it exists at runtime via Plan 2's imported `ensureGraphifyignore`, Task 4.)*

**Build:**
- Vault root: import `const { VAULT_ROOT } = require('./vault/paths.js')` (Plan 2's canonical module) wherever this plan needs the path — no local wrapper module. If Plan 2 hasn't merged at execution time, stub `lib/vault/paths.js` behind the same export (`module.exports = { VAULT_ROOT: process.env.FLEET_VAULT_DIR || path.join(os.homedir(), '.fleet', 'vault') }`) and let Plan 2 replace it.
- `lib/priceTable.js`: a frozen object `PRICES = { '<model-id>': { input, output, cacheRead, cacheWrite } }` (USD per **1M** tokens) covering the current Claude model family, with a `default`/`unknown` sentinel. **Pull the actual model IDs + per-million prices from the `claude-api` skill reference at build time — do not hardcode prices from memory.** `priceFor(model)` normalizes the id (strip date/region prefixes like `us.anthropic.`, the `[1m]` suffix) and returns the row or `null` (→ caller degrades to "unavailable"). Pure, no I/O.
- The `.graphifyignore` (committed file + the eight verbatim globs `digest.md` … `_archive/`) is **owned by Plan 2** (`lib/vault/policy.js` `GRAPHIFYIGNORE_LINES` + `lib/vault/graphifyignore.js` `ensureGraphifyignore`). This plan does not author it; the `rebuild-graph` op imports `ensureGraphifyignore` from Plan 2 as a runtime backstop (Task 4) — single source of truth, no content drift.

**E2E Acceptance:** at the shell, `node -e "const {priceFor}=require('./lib/priceTable'); ..."` asserts `priceFor('claude-opus-4-8[1m]')` returns a numeric `input` and `priceFor('made-up-model')` returns `null`; `node -e "JSON.parse(require('fs').readFileSync('test/fixtures/graph.json'))"` exits 0 and the file contains a superseded node + the HTML-metachar label; `require('./lib/vault/paths.js').VAULT_ROOT` is a non-empty absolute path. (The full `GET /api/graph` fixture probe lands in Task 3, which consumes these.) Commit.

---

## Task 2: Graph reader + normalizer + live-fallback (`lib/graph.js`)

**Files:**
- Create `lib/graph.js`.

**Build:** one module, three pure-ish functions, no Express here.
- `readGraphJson(root)` — read `<root>/graphify-out/graph.json`; return `null` on missing/parse error. Also read sibling `cost.json` (best-effort, for Home).
- `isStale(graphPath, manifest)` — staleness = `graph.json` mtime older than the newest note mtime in the manifest (or a configurable max-age fallback, default 24h). Missing graph ⇒ stale.
- `normalize(input) -> { nodes, edges }` — the **single canonical shape** both sources map into. From graphify `graph.json`: `nodes = [{ id, label, community, isGod, superseded, supersededBy, type, source_location }]`, `edges = [{ id, source, target, confidence, relation }]`. **Do not escape here** — escaping happens at render (Tasks 10/12) so the API stays raw and the consumer owns DOM safety; record this decision in a comment.
- `liveFallbackGraph(manifest)` — build the *same* `{ nodes, edges }` from `manifest.backlinks` + `manifest.notes`: one node per note (`label` = note title, `community` synthesized from `scope`/`project`, `superseded`/`supersededBy` from `notes[path]`), one edge per `[[link]]`/backlink pair (`relation: 'link'`, `confidence: 1`). No god nodes, no communities beyond scope grouping — that's the honest degraded view.

**E2E Acceptance:** a `node -e` shim calls `normalize(<fixture graph.json>)` and `liveFallbackGraph(<fixture manifest.json>)` and asserts both return the canonical `{nodes,edges}` shape, the superseded node is preserved in each, and the node sets are comparable (same note set). (The HTTP-level branch selection is asserted in Task 3.) Commit.

---

## Task 3: `GET /api/graph` (graphify-or-live)

**Files:**
- Modify `server.js` — mount the route.

**Build:**
- `GET /api/graph`: `const { VAULT_ROOT } = require('./lib/vault/paths.js')`; `const m = getManifest()`; `const g = readGraphJson(VAULT_ROOT)`. If `g && !isStale(graphPath, m)` → respond `{ source:'graphify', graph: normalize(g), cost: g.cost ?? null, asOf:<graph mtime> }`. Else → `{ source:'live', graph: liveFallbackGraph(m), cost:null, asOf:null, stale:true }`. If the manifest is also absent → `{ source:'empty', graph:{ nodes:[], edges:[] } }` (drives the Memory page empty state).
- Thin handler over Task 2's functions; wrap in try/catch → 200 with `source:'empty'` rather than 500 (an insight surface should degrade, not error).

**E2E Acceptance:** Playwright `request` against the harness:
1. Boot with fixture `graph.json` fresh ⇒ `source:'graphify'`, nodes include the god node + the superseded node + the HTML-metachar label, edges carry `confidence`.
2. Boot with `graph.json` removed but fixture manifest present ⇒ `source:'live'`, `stale:true`, node set derived from backlinks.
3. Boot with neither ⇒ `source:'empty'`, empty arrays, HTTP 200.
Commit.

---

## Task 4: `rebuild-graph` op — idle gate + capped `/graphify --update` runner

This is the subtlest server task. Build the handler as an injectable factory so the E2E can stub `spawnSession`, the idle signal, and `now()`.

**Files:**
- Create `lib/rebuildGraph.js`.
- Modify `server.js` — `orchestrator.registerOp('rebuild-graph', makeRebuildGraphHandler({...}))`; ensure `vault/.graphifyignore` exists at the vault root before any build.

**Build (full code for the subtle parts):**

```js
// lib/rebuildGraph.js
const fs = require('fs');
const path = require('path');
const { VAULT_ROOT } = require('./vault/paths.js');
// .graphifyignore is owned by Plan 2 (single source of truth) — import its idempotent
// backstop rather than reimplement it here, so there is zero content drift (N2).
const { ensureGraphifyignore } = require('./vault/graphifyignore.js');

// Fan-out cap: the graphify extraction subagents run INSIDE this PTY and are
// NOT counted by Plan 4's `internal` concurrency cap (spec §Module 5), so we
// cap them explicitly via the prompt — limit the skill's parallel batch.
const FANOUT_CAP = Number(process.env.FLEET_GRAPHIFY_FANOUT || 4);

// "Idle" = the orchestrator's global graph lock is ours (Plan 4 guarantees
// exclusivity for scope:'global'), AND the vault is quiescent: no session is
// actively producing output and the newest vault write is older than IDLE_MS.
// Not idle ⇒ DEFER: re-enqueue self after IDLE_RETRY_MS and resolve THIS run as
// a no-op (so the global lock is released for other ops in the meantime).
const IDLE_MS = Number(process.env.FLEET_GRAPH_IDLE_MS || 60_000);
const IDLE_RETRY_MS = Number(process.env.FLEET_GRAPH_IDLE_RETRY_MS || 120_000);

function makeRebuildGraphHandler({ spawnSession, notifyUrl, isVaultIdle, enqueue, now = Date.now }) {
  return function rebuildGraphHandler(op /*, orchestrator */) {
    const root = VAULT_ROOT;
    ensureGraphifyignore(root);

    if (!isVaultIdle(now)) {
      op.appendLog(`vault not idle — deferring rebuild-graph ~${IDLE_RETRY_MS}ms`);
      setTimeout(() => enqueue({ name: 'rebuild-graph', scope: 'global', triggeredBy: 'idle-defer' }), IDLE_RETRY_MS);
      return Promise.resolve(); // releases the global lock; the deferred copy retries later
    }

    const descriptor = {
      path: root, name: 'internal', reserved: true,
      cmd: process.env.CMD || 'claude --dangerously-skip-permissions --ide',
      env: {
        FLEET_OP_ID: op.id,
        FLEET_NOTIFY_URL: notifyUrl,
        FLEET_OP_ARGS: JSON.stringify({ ...(op.args || {}), fanoutCap: FANOUT_CAP }),
      },
    };
    const session = spawnSession(descriptor);
    op.sessionId = session.id;            // Ops-page watch terminal
    op.appendLog(`spawned graph agent ${session.id} → /graphify --update (fan-out ≤ ${FANOUT_CAP})`);

    // The prompt runs the skill AND pins the fan-out: the skill dispatches its
    // own extraction subagents, so we instruct it to cap the parallel batch.
    const prompt = `/graphify --update ${root}`
      + ` — cap parallel extraction subagents at ${FANOUT_CAP};`
      + ` when finished, curl -s -XPOST $FLEET_NOTIFY_URL/api/ops/$FLEET_OP_ID/complete`
      + ` -H 'content-type: application/json' -d '{"ok":true}'`;
    session.pty.write(prompt + '\r');

    // Defer to the localhost completion bus (POST /api/ops/:id/complete).
    return new Promise(() => {}); // never self-resolves; orchestrator settles it
  };
}

// ensureGraphifyignore is imported from Plan 2's lib/vault/graphifyignore.js (top of file) — not redefined here (N2).

module.exports = { makeRebuildGraphHandler, FANOUT_CAP, IDLE_MS };
```

- In `server.js`: build the real `isVaultIdle(now)` from the session registry + vault write age — `[...sessions.values()].every(s => s.status !== 'running')` AND `now() - newestVaultMtime() >= IDLE_MS`. Pass `spawnSession` (Plan 1), `notifyUrl` (`http://127.0.0.1:${PORT}`), and `enqueue: (o) => orchestrator.enqueue(o)`.
- The nightly trigger (spec §8) is Plan 4's scheduler enqueuing `{ name:'rebuild-graph', scope:'global' }`; a manual **Rebuild graph** button on the Memory page also `POST /api/ops { name:'rebuild-graph', scope:'global' }` (Plan 4's `POST /api/ops`).

**E2E Acceptance:** server-level with a **stubbed `spawnSession`** and a stub/real orchestrator that records `enqueue`/`registerOp` (no real graphify, no real PTY):
1. Register the handler; enqueue `{ name:'rebuild-graph', scope:'global' }` with `isVaultIdle → true`; assert the stub `spawnSession` was called with `path === VAULT_ROOT`, `env.FLEET_OP_ID`/`FLEET_NOTIFY_URL` set, `env.FLEET_OP_ARGS` JSON containing `fanoutCap`, and the PTY received a write containing `/graphify --update` + the fan-out instruction. Assert the returned promise is still **pending** until `POST /api/ops/:id/complete {ok:true}` settles it.
2. With `isVaultIdle → false`: assert `spawnSession` was **not** called, the handler resolved (lock released), and a deferred re-enqueue of `rebuild-graph` (scope `'global'`) was scheduled.
3. Assert the `scope` passed to the orchestrator is `'global'` (the single graph lock) and `.graphifyignore` now exists at the fixture vault root with the exact 8 lines.
Commit.

---

## Task 5: Git diff core + `GET /api/sessions/:id/diff` (`lib/diff.js`)

**Files:**
- Create `lib/diff.js`.
- Modify `server.js` — mount `GET /api/sessions/:id/diff`.

**Build:** all git via `child_process.execFile('git', args, { cwd, maxBuffer })` — never a shell string (path-injection safety). Functions returning structured data:
- `isRepo(cwd)` → `git rev-parse --is-inside-work-tree` exit 0.
- `status(cwd)` → parse `git status --porcelain=v1 -z`: list of `{ path, index, worktree, staged:boolean, untracked:boolean }`.
- `diff(cwd, { staged })` → `git diff` (or `--cached`) text + a parsed file list; cap via `maxBuffer`, set a `truncated` flag if exceeded.
- Handler: resolve the session by `:id` from the registry, use `session.cwd || session.projectPath`. Not a repo → `{ repo:false }`. Else `{ repo:true, branch, status:[...], staged:<diff>, unstaged:<diff> }`. **Escape paths** at render (Task 15), not here.

**E2E Acceptance:** create a **real temp git repo** in the test (init, set user, commit a file, modify it, add a new untracked file, stage one change), register a fake session whose `cwd` points at it, then `GET /api/sessions/:id/diff` via Playwright `request`: assert `repo:true`, the modified file shows the right staged/unstaged split, the new file shows `untracked:true`, and the diffs contain the expected hunks. Cross-check against `git status --porcelain` run in the test. Commit.

---

## Task 6: Git stage/unstage/commit + `POST /api/sessions/:id/{stage,commit}`

**Files:**
- Modify `lib/diff.js` — add mutating ops.
- Modify `server.js` — mount `POST /api/sessions/:id/stage` and `POST /api/sessions/:id/commit`.

**Build:**
- `stage(cwd, paths)` → `git add -- <paths>`; `unstage(cwd, paths)` → `git restore --staged -- <paths>` (fallback `git reset -q HEAD -- <paths>`). Always `--` before paths.
- `commit(cwd, message)` → reject empty message (400); `git commit -m <message>` (message as an argv arg, never interpolated into a shell); return `{ ok, sha, summary }` from `git rev-parse HEAD` + `git log -1 --oneline`. Nothing staged → `{ ok:false, error:'nothing staged' }`.
- `POST …/stage` body `{ paths:string[], unstage?:boolean }`; `POST …/commit` body `{ message }`. Re-resolve cwd from the registry as in Task 5.

**E2E Acceptance:** same real temp git repo: `POST …/stage {paths:[file]}` then `GET …/diff` shows it staged; `POST …/stage {paths:[file],unstage:true}` moves it back to unstaged; `POST …/commit {message:"test"}` returns a `sha` and `git log -1 --pretty=%s` in the test equals `test`; `POST …/commit {message:""}` → 400. Commit.

---

## Task 7: Cost core + `GET /api/sessions/:id/cost` (`lib/cost.js`)

**Files:**
- Create `lib/cost.js`.
- Modify `server.js` — mount `GET /api/sessions/:id/cost`.

**Build (subtle part = the usage parse, shown):** usage lives on assistant message records and accumulates across the whole transcript, so read line-by-line.

```js
// lib/cost.js — parse usage from a transcript jsonl and price it.
const fs = require('fs');
const readline = require('readline');
const { priceFor } = require('./priceTable');

async function usageFromTranscript(file) {
  const acc = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, model: null, sawUsage: false };
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    let rec; try { rec = JSON.parse(line); } catch { continue; }
    const u = rec?.message?.usage || rec?.usage;
    if (!u) continue;
    acc.sawUsage = true;
    acc.input      += u.input_tokens || 0;
    acc.output     += u.output_tokens || 0;
    acc.cacheRead  += u.cache_read_input_tokens || 0;
    acc.cacheWrite += u.cache_creation_input_tokens || 0;
    acc.model = rec?.message?.model || rec?.model || acc.model;
  }
  return acc;
}

function priceUsage(usage) {
  if (!usage.sawUsage) return { available: false, reason: 'no usage fields in transcript' };
  const p = priceFor(usage.model);
  if (!p) return { available: false, reason: `unknown model: ${usage.model || 'n/a'}`, usage };
  const cost =
    (usage.input * p.input + usage.output * p.output +
     usage.cacheRead * (p.cacheRead ?? p.input) + usage.cacheWrite * (p.cacheWrite ?? p.input)) / 1e6;
  return { available: true, model: usage.model, usage, costUsd: Number(cost.toFixed(4)) };
}
module.exports = { usageFromTranscript, priceUsage };
```

- Handler: resolve the session's transcript path (`session.transcriptId` → `~/.claude/projects/.../<id>.jsonl`, or scan the project folder). Missing transcript / no usage / unknown model → `{ available:false, reason }`. Else `{ available:true, model, usage, costUsd }`.

**E2E Acceptance:** Playwright `request` with a fake session pointing at `test/fixtures/transcript.jsonl`: assert `available:true`, `costUsd` equal to the hand-computed expected value for the fixture's token counts × the price row, and `usage` echoes the summed tokens. A second fake session pointing at `transcript-nousage.jsonl`: assert `available:false` with a reason. Commit.

---

## Task 8: Home aggregation + `GET /api/home`

**Files:**
- Create `lib/home.js`.
- Modify `server.js` — mount `GET /api/home`.

**Build:** one pure aggregator `buildHome({ sessions, ops, manifest, graphCost, conflicts })`, thin handler injects the live sources.
- **Counter row:** counts by `session.status` + ops counts by state; conflict count from `listConflicts`. Counters colored `--ok`/`--warn`/`--err`.
- **Triage column data:** ordered `needs-you → running → idle`, sessions *and* ops interleaved, each row with a `jumpTo` (`{ kind:'session'|'op', id, route }`).
- **Conflicts callout:** top N from `listConflicts`, each with a `resolve` target that **navigates only** to the Memory page (never auto-applies — invariant 9).
- **Cost-per-project bars:** group sessions by `projectName`, sum `session.cost`; include graphify build cost from `cost.json` as its own "internal/graph" bar.
- **Today stats:** artifacts + memories written today (manifest timestamps), busiest feature, tokens today.
- Each slice degrades independently (missing manifest → zeroes; missing ops → empty).

**E2E Acceptance:** Playwright `request` booted with fixture `sessions/ops/conflicts.json` + fixture manifest + fixture graph `cost.json`: counter totals match the fixture; triage is ordered needs-you→running→idle; each triage row has a `jumpTo`; the conflicts callout lists the fixture conflict with a navigate-only `resolve`; cost-per-project bars sum correctly and include a graph bar; Today stats reflect fixture timestamps. Commit.

---

## Task 9: Needs-you inbox aggregation + `GET /api/inbox`

**Files:**
- Create `lib/inbox.js`.
- Modify `server.js` — mount `GET /api/inbox`.

**Build:** `buildInbox({ sessions, ops })` → the cross-project queue: every session with `status==='needs-you'` and every op with `state==='needs-you'` (failed ops → inbox, retryable — Plan 4), each as `{ kind, id, title, project, feature, since, jumpTo, retryable }`, sorted oldest-waiting first. Home shows a summary; this is the full list (spec §6 screen 7). Failed-op rows carry the op id so the page can trigger Plan 4's `orchestrator.retry`.

**E2E Acceptance:** Playwright `request` with fixtures containing one needs-you session + one failed op: both appear, sorted by wait time, each with a `jumpTo`, the failed op carries `retryable:true` + its id. Commit.

---

## Task 10: Cytoscape Memory-graph page — render + filters + escaping + live-fallback banner

Folds in the pure `web/src/lib/graphElements.js` mapper (no honest standalone E2E — exercised through the page).

**Files:**
- Create `web/src/lib/graphElements.js` — pure `{nodes,edges}` → Cytoscape `elements` + a stylesheet keyed off Phosphor tokens.
- Create `web/src/pages/MemoryGraph.jsx`; add Cytoscape.js + `cytoscape-fcose` (pinned) via Plan 1's dep mechanism; register the route under `◔`.
- Create `web/src/lib/insightsApi.js` — `getGraph()`, `getConflicts()`, `getProposedPreferences()`, `rebuildGraph()`.

**Build (built with the `frontend-design` skill, Phosphor tokens):**
- `graphElements(graph)`: nodes→`{ data:{ id, label, community, isGod, superseded } }`, edges→`{ data:{ id, source, target, confidence, relation } }`. **Escape `label`** here (or render via a pre-escaped data field) — node text is LLM/vault-derived (§12). Stylesheet: cluster color from a palette derived off `--accent` + `--text-*` keyed by `community`; god nodes emphasized (larger, accent border); edge width/opacity from `confidence`; **superseded nodes faded** (low opacity, `--text-3`). fcose layout.
- `MemoryGraph.jsx`: fetch `/api/graph`; mount one `cytoscape()` instance; **filters** (by community, god-only, hide/show superseded, min-confidence slider) re-run a client-side element filter (no refetch); a **live-fallback banner** when `source==='live'` ("Showing live link index — graph build stale/absent" + a **Rebuild graph** button → `rebuildGraph()`); empty/loading/error states. Section label `# memory graph` in `--text-3`. Expose `window.__cy` for test introspection.

**E2E Acceptance:** Playwright, harness booted with fixture `graph.json`:
- Renders: Cytoscape canvas present, node/edge counts match the fixture.
- **Faded superseded:** the superseded fixture node has reduced opacity / `--text-3` vs a normal node.
- **Filters work:** god-only reduces visible nodes to god nodes; the min-confidence slider hides low-confidence edges; hide-superseded removes the faded node.
- **Escaping:** the `<img src=x onerror=alert(1)>` node renders the text literally — assert no `<img>` exists and a Playwright dialog handler confirms `alert` never fired.
- **Live fallback:** boot with `graph.json` removed ⇒ the banner shows + the Rebuild button is present.
Commit.

---

## Task 11: Node inspector on the Memory page

**Files:**
- Modify `web/src/pages/MemoryGraph.jsx` — right-rail inspector.

**Build:** clicking a node opens a right-rail panel (Phosphor, 1px-bordered) showing escaped `label`, `community` name, god/superseded badges, `source_location` (if present), neighbor list (click to focus), and `supersededBy` (if faded). The optional graphify "trace/explain" affordance (§Module 5 bonus) is out of v1 — leave a hook only. Inspector text all escaped.

**E2E Acceptance:** Playwright: click the god node ⇒ inspector opens with its escaped label + god badge + neighbors; click the superseded node ⇒ inspector shows the superseded badge + `supersededBy`; the inspector body for the HTML-metachar node shows it as text (no injected element). Commit.

---

## Task 12: Conflicts + Proposed-preferences sections on the Memory page

**Files:**
- Modify `web/src/pages/MemoryGraph.jsx` — two right-rail sections below the inspector.

**Build (render-only over Plans 4/2 endpoints):**
- **Conflicts** (`GET /api/conflicts`): list each conflict (winner vs loser, timestamps, both note texts **escaped**, superseded faded). Actions map to `POST /api/conflicts/:id/resolve { choice }`: **keep-A** → `keep-winner`, **keep-B** → `keep-loser`, **write-your-own** → `write-your-own` + a `text` textarea, **reconcile** → `reconcile` (shows "queued an agent" on the `202`). Human-gated (invariant 9): nothing auto-applies; the click is the gate.
- **Proposed preferences** (`GET /api/preferences/proposed`): list proposed prefs with **approve** (`POST /api/preferences/proposed/:id/approve`) and **dismiss** (`POST /api/preferences/proposed/:id/dismiss`) — Plan 2's contract. Render-only; Plan 2 promotes.
- Section labels `# conflicts`, `# proposed preferences` in `--text-3`. Both degrade to an empty state ("expect this to populate sparsely — acceptable v1").

**E2E Acceptance:** Playwright with fixture `conflicts.json` + `preferences.json` (served via a fixture route): the Conflicts section lists the fixture conflict with both escaped texts; **keep-A** fires `POST /api/conflicts/:id/resolve {choice:'keep-winner'}` (assert via Playwright route interception) and the row reflects resolution; **reconcile** fires `choice:'reconcile'` and shows the queued state on `202`; the Proposed-preferences section lists the fixture pref with approve/dismiss wired to the right endpoint. Commit.

---

## Task 13: Home dashboard page

**Files:**
- Create `web/src/pages/Home.jsx`; register route under `▦`.

**Build (frontend-design, Phosphor):** consume `GET /api/home`. Counter row (`--ok`/`--warn`/`--err`); triage column (needs-you→running→idle, sessions+ops, **every row jumps** to its `jumpTo`); conflicts callout where **"resolve →" navigates only** to the Memory page (no inline resolution); cost-per-project bars (mono, 1px frames); Today stats. Live counter updates from the `status`/`cost`/`op` WS events (re-render, no re-attach). Loading/empty/error states.

**E2E Acceptance:** Playwright over fixture Home state: counters match fixtures; clicking a triage row navigates to its target route; clicking "resolve →" on the conflicts callout navigates to the Memory page **and** issues no resolve POST (assert no `/resolve` request fires); cost bars and Today stats render the fixture values. Commit.

---

## Task 14: Needs-you inbox page

**Files:**
- Create `web/src/pages/Inbox.jsx`; register route under `⚑`.

**Build (frontend-design, Phosphor):** consume `GET /api/inbox`; one cross-project list, oldest-waiting first, each row a jump-to; failed-op rows show a **Retry** button (`POST /api/ops` retry per Plan 4). Empty state = "Nothing needs you" (`# inbox` label, `--ok` tone). `--warn` accents waiting rows.

**E2E Acceptance:** Playwright over fixtures (one needs-you session + one failed op): both rows render oldest-first; clicking a row navigates to its `jumpTo`; the failed-op Retry button fires the retry request (assert via interception). Commit.

---

## Task 15: Diff tab

**Files:**
- Create `web/src/panels/DiffTab.jsx`; mount into Plan 1's tabbed panel **Diff** slot.

**Build (frontend-design, Phosphor):** consume `GET /api/sessions/:id/diff`. Non-repo state ("not a git repo"); status list grouped staged/unstaged/untracked with per-file **stage/unstage** toggles (`POST …/stage {paths,[unstage]}`); a unified-diff viewer (escaped paths + monospace hunks, +/- colored `--ok`/`--err`); a **commit box** (message textarea + Commit button → `POST …/commit {message}`, disabled when empty or nothing staged; success toast with the short sha). Refetch the diff after each mutation. Loading/empty/error.

**E2E Acceptance:** real temp git repo wired to a session in the harness: the tab shows the modified + untracked files; **stage** on a file moves it to the staged group and a follow-up `GET …/diff` confirms; **Commit** with a message creates a commit (assert via `git log -1` in the test) and the file list clears; empty message keeps Commit disabled. Commit.

---

## Task 16: Cost tab

**Files:**
- Create `web/src/panels/CostTab.jsx`; mount into Plan 1's tabbed panel **Cost** slot.

**Build (frontend-design, Phosphor):** consume `GET /api/sessions/:id/cost`. Available state: a usage table (input / output / cache-read / cache-write tokens), the resolved model, the price row used (from the bundled table), the computed `costUsd`. Unavailable state: a clear "cost unavailable — `<reason>`" panel (`--text-3`), never a crash. Numbers right-aligned, mono.

**E2E Acceptance:** Playwright with a session pointing at the fixture transcript: the table shows the summed token counts and a `costUsd` equal to the hand-computed value; a session pointing at the no-usage fixture shows the "unavailable" panel with its reason. Commit.

---

## Task 17: Wire-up, registration, and full manual end-to-end verification

**Files:**
- Modify `server.js` — confirm all routes mounted (`/api/graph`, `/api/home`, `/api/inbox`, `/api/sessions/:id/{diff,stage,commit,cost}`) and `rebuild-graph` registered into the orchestrator with the real `isVaultIdle`.
  - **Build-order note:** requires Plan 4's orchestrator built first; until then the handler is exercised with a stubbed orchestrator + stubbed `spawnSession` per the fixture convention.
- Modify Plan 1's panel/router files to register the Diff/Cost tabs + Home/Memory/Inbox pages (the slots/routes are Plan 1's; this task confirms the registration lines).

**Build:** no new logic — integration + the `run` skill. Verify the Memory page renders fixture/live graph, the inbox/home aggregate live registry state, the Diff tab operates a real repo, the Cost tab prices a real session, and a manual `POST {baseURL}/api/ops { name:'rebuild-graph', scope:'global' }` (vault idle, against Plan 1's harness `baseURL`/ephemeral port — never a hardcoded `:3000`) spawns one `internal` PTY that runs `/graphify --update` and completes via the bus (this manual check MAY run the real skill; the automated E2E does not).

**E2E Acceptance:** the full Playwright suite (Tasks 3–16) green against the harness; plus a manual `run`-skill pass per spec §6 screens 1/5/7 and the Diff/Cost tabs, confirming Phosphor styling (no fills, comment-style labels, faded superseded nodes, `--ok/--warn/--err` counters). Commit.

---

## Self-review checklist (run after writing, before handoff)

- Every task ends in a runnable **E2E Acceptance** (Playwright over fixtures / real git repo / stubbed-spawn server probe) — no failing-test-first, no vitest, no unit tests.
- `rebuild-graph` registered with `scope:'global'` (single graph lock), idle-gated **inside the handler** (defers + re-enqueues when not idle), fan-out **capped via the prompt**, returns a never-self-resolving promise settled by `POST /api/ops/:id/complete`, cwd = `VAULT_ROOT`, honors `.graphifyignore`. Does **not** build the ops infra/conflicts/vault.
- Memory page: graphify-or-live via one normalizer, faded superseded, filters, inspector, Conflicts (`/api/conflicts/:id/resolve` choices) + Proposed-preferences (render-only), node text escaped, no `alert` fires.
- Home: counters, triage (needs-you→running→idle, every row jumps), conflicts callout that **only navigates**, cost-per-project (incl. graph cost), Today stats. Inbox: full cross-project needs-you list + retry.
- Diff: status/diff + stage/unstage + commit. Cost: transcript usage × bundled price table, degrades to "unavailable".
- All eight surfaces use the `frontend-design` skill + Phosphor tokens (Appendix A).
