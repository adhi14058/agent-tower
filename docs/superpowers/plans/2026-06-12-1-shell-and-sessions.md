# Shell & Sessions Implementation Plan

**Goal:** Rewrite the frontend in React + Tailwind (Vite) as the Phosphor-themed Agent Control Tower shell — avatar rail, Feature→Session tree, terminal, and a tabbed panel whose tab *contents* are labeled stubs for siblings to fill — while preserving the MVP terminal contract *exactly*. Extend the server into the shared foundation every sibling plan consumes: an enriched session registry + per-session `meta.json`, an atomic temp+rename writer, a rebuildable-from-disk `manifest.json`, the session↔transcript map, `FLEET_*` env injected at PTY spawn, client-driven `resume` reconnection, and the REST/WS surface from spec §7. Also build the **Playwright E2E harness** that this plan and every later plan reuses.

**Architecture:** The server stays the single source of truth for PTYs (invariant 1): a PTY dies only on explicit `DELETE` or its own `onExit`, never on WS close. The registry entry is enriched with vault-scope fields (`project`, `feature`, `session`=registry UUID, `meta`) and every session gets a `meta.json` on disk under `vault/projects/<project>/features/<feature>/sessions/<id>/`. Structural disk writes go through one atomic helper (`lib/vault/atomic.js`); `manifest.json` is *derived* and rebuilt by scanning the vault on startup (invariant 12). The browser is a React SPA built by Vite into `public/` (served by the existing `express.static`); it holds one xterm.js `Terminal` per session, all mounted, inactive ones hidden by **visibility** (a CSS class), attaches once per session per page-load and replays the buffer once, then streams; on socket drop it reconnects and sends the new `resume` message (re-subscribe to live output **without** a second buffer replay). Tab *contents* (Artifacts/Notes/Diff/Cost/Files/Memory) are stub slots; their owners are Plans 2/3/5.

**Tech Stack:** Server — Node.js 22, `express`, `ws`, `node-pty` (runtime deps unchanged). Frontend — React 18 + Tailwind CSS + Vite; runtime terminal libs `@xterm/xterm` + `@xterm/addon-fit` via npm (bundled by Vite, replacing the MVP CDN tags). UI built with the **`frontend-design` skill** using the **Phosphor tokens (spec Appendix A)**; Tailwind theme generated from those tokens; **JetBrains Mono** loaded locally. Testing — **Playwright (headless)** end-to-end against the real `server.js`, driving a PTY that runs a **deterministic command** (`cat` / `bash`), never interactive `claude`. **No TDD, no unit tests, no vitest.**

**Execution:** Build module-by-module, no TDD, no unit tests; run the E2E Acceptance check at the end of each task.

---

## Contracts (verbatim interfaces this plan PRODUCES — siblings consume these)

> These are the load-bearing names. Sibling plans 3/4/5 reference *slightly different* names (written under an earlier draft); this plan is the **producer of record**, so it pins ONE canonical name per interface and ships the seam-map below. The engineer reconciles any sibling call site to these names.

### WS protocol (one socket per page, every message `sessionId`-tagged) — spec §7

- **client → server:** `attach` · `input` · `resize` · `detach` · **`resume`** (NEW vs MVP).
  - `{ type:'attach', sessionId }` — join + replay buffer **once**, then stream.
  - `{ type:'input', sessionId, data }` — `pty.write(data)`.
  - `{ type:'resize', sessionId, cols, rows }` — `pty.resize(cols, rows)`.
  - `{ type:'detach', sessionId }` — leave (no kill).
  - `{ type:'resume', sessionId }` — **re-subscribe to live output with NO buffer replay** (reconnection; client already holds scrollback). This is the only behavioral difference from `attach`.
- **server → client:** `output` · `exit` (MVP) **+** `artifact` · `status` · `renamed` · `cost` · `tree` · `memory` (added/broadcast by this + sibling plans). This plan emits `output`, `exit`, `renamed`, `status`, `tree`; it defines the envelope `{ type, sessionId, ... }` and the `broadcast(session, msg)` helper that all server→client messages use.

### REST surface (spec §7) — routes this plan OWNS

Existing (MVP, kept): `GET /api/projects`, `GET /api/sessions`, `POST /api/sessions`, `DELETE /api/sessions/:id`.
Added by this plan:
- `POST /api/sessions/:id/rename` — `{ name }` → sets `name`, `name_source:'manual'`; broadcasts `renamed`.
- `POST /api/sessions/:id/move` — `{ project?, feature? }` → updates scope, moves the vault folder (atomic), rebuilds manifest subtree; broadcasts `tree`. *(Mechanical move HALF; Plan 4 may layer a semantic rehome on top.)*
- `POST /api/sessions/:id/duplicate` — spawns a new session in the same scope.
- `POST /api/sessions/:id/restart` — kill the PTY and re-`spawnSession` in the same scope, keeping the same registry id + `meta.json` (the `⋯` "restart" action depends on this).
- `POST /api/sessions/:id/add-dir` — `{ dir }` → appends to `meta.added_dirs[]`, auto-tracks `dir` as a project; broadcasts `tree`.
- `POST /api/sessions/:id/resume` — `{ transcriptId }` → **focus-or-spawn** (§9): if a live session maps to `transcriptId`, return it; else spawn `claude --resume <transcriptId>` in the scope.
- `GET /api/features?project=<path>` and `POST /api/features` (`{ project, name }`) — feature CRUD for the tree.
- Routes other plans add to `server.js` later (NOT built here, listed so the engineer doesn't collide): `GET /api/vault/*`+`PUT/DELETE` (**Plan 2** owns the vault read/write routes), `GET /api/memory/:scope`, `POST /api/memory`, `GET /api/graph`, diff/stage/cost, `GET/POST /api/ops`, conflicts, preferences, `GET /api/inbox`, `POST /api/artifacts`. *(`POST /api/sessions/:id/status` and `POST /api/sessions/:id/transcript` are OWNED by this plan — see Contracts §"Local bus" and Task 4 — and are intentionally NOT in this not-built-here list.)*

### Local bus (`127.0.0.1` only) — hook ingestion endpoints this plan OWNS

- `POST /api/sessions/:id/status` — `{ status: 'active'|'idle'|'needs-you'|'exited', source? }` (the `Stop`/`Notification`/`SessionStart` hooks curl this); updates `meta.status`, broadcasts `status`.
- `POST /api/sessions/:id/transcript` — `{ transcriptId, source }` (`SessionStart` curls this); updates the **session↔transcript map** + `meta.transcriptId`, reconciles per `source` (invariant 2).

### `meta.json` shape (spec §4 — VERBATIM field set)

```jsonc
// vault/projects/<project>/features/<feature>/sessions/<id>/meta.json
{
  "id": "…",                 // === registry UUID (the key sessions.get(id) uses)
  "name": "Auth · S1",
  "name_source": "default",  // "default" | "auto" | "manual"
  "tags": [],
  "status": "active",        // "active" | "idle" | "needs-you" | "exited"
  "cost": null,              // {usd,input,output,...} | null (Plan 5 owns computation)
  "cwd": "/abs/project/path",
  "transcriptId": null,      // current Claude transcript id (session↔transcript map)
  "added_dirs": [],
  "shareMemory": false,
  "createdAt": 1700000000000
}
```

### `FLEET_*` env injected at PTY spawn (spec §Module 4 / §13) — PINNED CONTRACT

`spawnSession`'s `env` is extended with exactly these five vars:
- `FLEET_PROJECT` = the scope project segment.
- `FLEET_FEATURE` = the scope feature segment (`"Unfiled"` when none chosen).
- `FLEET_SESSION` = **the registry UUID** — the same key `sessions.get(id)` uses. *(Plan 3 A5 pins this; honor it by construction.)*
- `FLEET_ARTIFACTS_DIR` = **exactly** `<VAULT_ROOT>/projects/$FLEET_PROJECT/features/$FLEET_FEATURE/sessions/$FLEET_SESSION/artifacts` (built from the same three segments, so the skill's write path === the server's derived path).
- `FLEET_NOTIFY_URL` = `http://127.0.0.1:<PORT>`.

### Vault paths + atomic writer + manifest (canonical names this plan EXPORTS)

- `lib/vault/paths.js` → `VAULT_ROOT` (abs path; env `FLEET_VAULT_DIR`, default `~/.fleet/vault`), `vaultRoot()` (accessor returning `VAULT_ROOT`), `scopePath({project, feature?, session?})` → abs folder under `VAULT_ROOT`.
- `lib/vault/atomic.js` → `atomicWrite(absPath, contents)` (write `absPath+'.tmp'`, then `fs.renameSync`; sync; throws on failure), `atomicWriteJSON(absPath, obj)` (`atomicWrite` of `JSON.stringify(obj, null, 2)`).
- `lib/vault/manifest.js` → `getManifest()` (in-memory current manifest), `rebuildManifest()` (re-derive by scanning the vault — invariant 12), `writeManifest(manifest)` (atomic), `reindexScope(absScopePath)` (re-derive one subtree). Manifest schema: `{ artifacts:{}, backlinks:{}, files:{}, notes:{} }`.

### Seam-map (sibling assumed name → this plan's canonical name)

| Sibling | They assume | This plan ships | Reconcile by |
|---|---|---|---|
| P3 A1 | `lib/vault/atomic.js` `atomicWrite` (resolved — was `lib/atomic.js`) | `lib/vault/atomic.js` `atomicWrite` | resolved — none |
| P3 A2 | `lib/vault/paths.js` `vaultRoot()` (resolved — was `lib/vault.js`) | `lib/vault/paths.js` `vaultRoot()` | resolved — none |
| P3 A3 | `lib/vault/manifest.js` `getManifest/writeManifest` (resolved — was `lib/manifest.js` `readManifest`) | `lib/vault/manifest.js` `getManifest/writeManifest` | resolved — none |
| P4 | `lib/vault/atomic.js`, `lib/vault/manifest.js`, `lib/vault/paths.js` | **same** | none |
| P5 | `vault.root()` / `lib/vault-path.js`; `manifest.backlinks/.notes` | `vaultRoot()` from `lib/vault/paths.js`; manifest schema includes `backlinks` + `notes` | change accessor name |
| P3 A7 | React root `web/src/` | **`web/`** (Vite root; built into `public/`) | use `web/src/` ✓ |
| P4 | React root (resolved — was `public/src/`) | **`web/`** | resolved — Plan 4 now uses `web/src/` ✓ |
| P3 A4 / P5 | `session` has `projectName/feature/session/status/cost/cwd/meta` | **same** (added here) | none |
| P3 A6 | `useFleetSocket().onMessage(type, handler)` | shipped here | use as named |
| P3 A7 | tabbed panel slot `<ArtifactsTab session={} />` in `web/src/components/` | `web/src/panels/TabbedPanel.jsx` `tabsFor(sessionId)` registry of `{ key, label, Component }` (stubs `Component: null`) | supply a real `Component` for the tab `key` in the registry |
| P4 | `registerOp(name, handler)` | **NOT this plan** (Plan 4 owns the orchestrator) | Plan 4 builds it |

### Test/verification seam (MUST-FLAG conflict)

Plans 3/4/5 say *"vitest configured by Plan 1"* and write unit tests. **This plan deliberately does NOT configure vitest or use TDD** (explicit mandate: no TDD, no unit tests). Plan 1's shared verification foundation is the **Playwright E2E harness** + the **fixture-based downstream convention**: expensive/external modules (graphify, the real `html-over-md` artifact skill, LLM ops, `/api/ops/:id/complete` callbacks) are exercised in e2e with **recorded fixtures** (a canned `graph.json`, a canned `POST /api/artifacts` body, a fake completion curl), never the live thing. Siblings reconcile by adopting this E2E/fixture convention OR self-configuring vitest on their side (a one-file add — the user's call). Flagged in the final report.

---

## Tasks (build order)

### Task 1 — Playwright E2E harness + MVP regression net (THE FOUNDATION)

> This is the verification spine every later task and plan reuses. Build it against the **current** `server.js` first: all six MVP terminal properties are already true today, so locking them in green now means the React rewrite (Task 6) must keep them green.

**Files:**
- Create `test/helpers/server.js` — boot the real `server.js` on an ephemeral port in a child process with a deterministic `CMD`; expose `{ baseURL, wsURL, port, stop() }`.
- Create `test/helpers/ws.js` — a tiny Node `ws` client wrapper for protocol-level assertions (collect tagged messages, send `attach`/`input`/`resume`, await predicates).
- Create `test/e2e/mvp-contract.spec.js` — the six-property regression net (mostly ws-client + REST; no browser needed yet).
- Create `playwright.config.js` — headless chromium, `testDir: 'test/e2e'`, `webServer` disabled (helpers boot the server explicitly so each test controls `CMD`).
- Modify `package.json` (scripts `1-14`) — add `"test": "playwright test"`, `"test:headed": "playwright test --headed"`; add devDeps `@playwright/test`, `ws` already present.

**Build:**
- `test/helpers/server.js`: `spawn('node', ['server.js'], { env: { ...process.env, PORT: '0' is NOT supported by the MVP listen → pick a free port via `net.createServer` then close, pass PORT, CMD } })`. Wait for the `Claude web terminal:` stdout line before resolving. Provide `stop()` = `child.kill()`. The deterministic command is passed **per-session via the POST body `cmd`** (server.js:115,132 already accepts it) so a single booted server can run different commands per test; the env `CMD` default (server.js:13) is set to `cat` as a backstop.
- The six properties and how each is asserted (deterministic commands only):
  1. **input→output round-trip** — `cmd:'cat'`, attach, send `{input,data:'hello\n'}`, assert an `output` message containing `hello` (cat echoes).
  2. **replay-once-on-attach** — `cmd:'cat'`, send some input to fill the buffer, open a *second* ws, `attach` the same session, assert it receives the buffered bytes **exactly once** (count occurrences of a unique marker string sent earlier == 1 in the replay frame).
  3. **resize-nudge** — send `{resize, cols:120, rows:40}`; assert no error + (browser variant in Task 6) the PTY repaints; at protocol level assert the server doesn't throw and subsequent output continues.
  4. **Shift+Enter → `\x1b\r`** — verified in the **browser** variant (Task 6) since it's an xterm key handler; here assert the server faithfully forwards a literal `\x1b\r` input to the PTY (`cmd:'cat'`, send `{input,data:'a\x1b\rb'}`, assert echo contains the ESC+CR sequence, not a bare submit).
  5. **`TERM_PROGRAM` deleted from child env** — `cmd:'bash -lc "printenv TERM_PROGRAM; echo DONE"'`, boot the server with `TERM_PROGRAM=AppleTerminal` in its env, attach, assert the output contains `DONE` but **NOT** `AppleTerminal` (`printenv` prints nothing for an unset var, so assert the value's absence, not a blank line).
  6. **PTY survives socket close** — `cmd:'cat'`, attach on ws#1, send a marker, **close ws#1**, open ws#2, `attach`, assert the marker is still in the replayed buffer (PTY + buffer outlived the socket).
- State the convention in a header comment: *graphify / real artifact skill / LLM ops are tested downstream with recorded fixtures, never live.*

**E2E Acceptance:**
```bash
npm install && npx playwright install chromium
npm test -- test/e2e/mvp-contract.spec.js
```
Expected: 6 passing tests. Property 5 prints an empty `TERM_PROGRAM`; property 2's marker count is exactly 1; property 6 finds the marker after socket close. This green suite is the gate for Task 6.

---

### Task 2 — Vault plumbing: paths + atomic writer + meta.json (no semantics)

> Plumbing only. Notes/digests/recall are Plan 2 — do NOT build them. This task builds the folder skeleton, the atomic writer, and per-session `meta.json` read/write.

**Files:**
- Create `lib/vault/paths.js` — `VAULT_ROOT`, `vaultRoot()`, `scopePath({project,feature?,session?})`; one-line: resolve absolute vault paths from a scope descriptor.
- Create `lib/vault/atomic.js` — `atomicWrite`, `atomicWriteJSON`; one-line: durable temp+rename writes (invariant 12).
- Create `lib/vault/meta.js` — `metaPath(scope)`, `readMeta(scope)`, `writeMeta(scope, meta)`, `defaultMeta({id, name, cwd, project, feature})`; one-line: per-session `meta.json` lifecycle (verbatim §4 shape).

**Build:**
- `scopePath`: `path.join(VAULT_ROOT, 'projects', project, 'features', feature || 'Unfiled', ...(session ? ['sessions', session] : []))`. `VAULT_ROOT` = `process.env.FLEET_VAULT_DIR || path.join(os.homedir(), '.fleet', 'vault')`.
- `atomicWrite(absPath, contents)`: `fs.mkdirSync(path.dirname(absPath), {recursive:true})`, write `absPath+'.tmp'`, `fs.renameSync(tmp, absPath)`. Throws on failure (do not swallow).
- `writeMeta` ensures the session folder exists, then `atomicWriteJSON(metaPath(scope), meta)`. `defaultMeta` returns the verbatim §4 object with `name_source:'default'`, `status:'active'`, `cost:null`, `tags:[]`, `added_dirs:[]`, `shareMemory:false`, `transcriptId:null`, `createdAt:Date.now()`.

**E2E Acceptance:** Add `test/e2e/vault-plumbing.spec.js` (node-context, no browser):
```js
// writes meta, then asserts no leftover .tmp and a re-read round-trips
```
Run `npm test -- test/e2e/vault-plumbing.spec.js`. Expected: writes `<vault>/projects/p/features/Unfiled/sessions/<id>/meta.json`, `readMeta` returns the same object, and `fs.readdirSync` of the folder shows **no `*.tmp`** (atomicity).

---

### Task 3 — Rebuildable manifest (invariant 12)

> The manifest is *derived, never authoritative*. Build the from-disk rebuild walk now (it scans whatever's in the vault — mostly empty at Plan 1 time, populated later by siblings). This is the crash-safety backbone.

**Files:**
- Create `lib/vault/manifest.js` — `getManifest`, `rebuildManifest`, `writeManifest`, `reindexScope`; one-line: derived file/artifact/backlink index rebuilt by scanning the vault.

**Build:**
- Schema: `{ artifacts:{}, backlinks:{}, files:{}, notes:{} }`. `rebuildManifest()`:
  1. **Discard leftovers:** walk `VAULT_ROOT`, delete any `*.tmp` (interrupted writes — invariant 12).
  2. Walk the tree; for each file register into `files` (path → `{size, mtime}`); for each `artifacts/<slug>/index.html` register into `artifacts` keyed `<sessionId>/<slug>`; for each `memory/*.md` register into `notes` (path → `{title, scope, project, feature, session, superseded:false, supersededBy:null}` — title from frontmatter or filename; **do not synthesize prose**) and re-derive `backlinks` from `[[links]]` in note bodies.
  3. **Reconcile orphans:** drop any artifact/note whose backing file is missing or whose `meta.json` references a half-written artifact.
  4. Hold the result in a module-level variable (`getManifest`) and `writeManifest` it atomically.
- `reindexScope(absScopePath)`: same derivation limited to one subtree, merged into the in-memory manifest. `writeManifest` uses `atomicWriteJSON`.
- Keep it tolerant: a missing `VAULT_ROOT` yields the empty schema (don't throw on first boot).

**E2E Acceptance:** Add `test/e2e/manifest-rebuild.spec.js`:
1. Seed a vault dir with one artifact `index.html`, one `memory/foo.md` containing `[[bar]]`, and a stray `x.tmp`.
2. Call `rebuildManifest()`.
Expected: `artifacts` has the slug key, `notes` has `foo`, `backlinks` records `foo → bar`, the `x.tmp` is **gone** from disk, and `getManifest()` returns the same object. Run `npm test -- test/e2e/manifest-rebuild.spec.js`.

---

### Task 4 — Extend the server: enriched registry, `FLEET_*` env, `resume`, status/transcript bus

> Modify `server.js`. This is the largest server change. Preserve the PTY-ownership invariant (a PTY dies only on `DELETE` or `onExit`).

**Files:**
- Modify `server.js` — enrich `spawnSession` (lines **46–95**): scope fields, `FLEET_*` env, `meta.json` write, transcript map. Extend the WS handler (lines **151–188**) with `resume`. Add the REST routes from Contracts. Call `rebuildManifest()` at startup.
- Create `lib/sessionRegistry.js` *(optional extraction)* — if `server.js` grows unwieldy, move the registry helpers (`labelFor`, `summarize`, the session↔transcript map) here; otherwise keep inline. The registry **Map remains in `server.js`** (siblings import `server.js`'s `sessions`).
- Create `lib/vault/naming.js` — the first-`Stop` auto-naming heuristic (derive a short label from the transcript's first user prompt). **Plan 1 is the sole owner of `lib/vault/naming.js` and the first-`Stop` auto-naming heuristic; Plan 2 must not duplicate it.**
- Create `commands/rename.md` — the `/rename <title>` slash command (prose, no server code): instruct the agent to `curl -s -XPOST $FLEET_NOTIFY_URL/api/sessions/$FLEET_SESSION/rename -H 'content-type: application/json' -d '{"name":"<title>"}'`, which sets `name_source:'manual'` (so the auto heuristic never overwrites it). **Plan 1 owns `/rename`; Plan 2's `/remember` task must not build it.**

**Build:**
- **Enriched session entry:** `{ id, projectPath, projectName, label, pty, buffer, clients, project, feature, session:id, cwd, status:'active', cost:null, meta, transcriptId:null }`. `spawnSession(project)` now takes `{ path, name, cmd?, feature?, project?, env? }`; computes scope (`project` = sanitized project name segment, `feature` = `feature || 'Unfiled'`, `session` = the new UUID); writes `defaultMeta` via `writeMeta`. The optional `env?` is a plain object of extra child-env vars (so ops/graph plans can inject `FLEET_OP_ID`/`FLEET_NOTIFY_URL`/`FLEET_OP_ARGS`); see the env block below for merge order.
- **`FLEET_*` env (extend the env block at lines 49–58):** add the five vars from the Contracts pinned section, built from the scope segments + `VAULT_ROOT` + `PORT`. Then merge `...(project.env || {})` **after** the five canonical `FLEET_*` vars so ops/graph plans can inject `FLEET_OP_ID`/`FLEET_NOTIFY_URL`/`FLEET_OP_ARGS` (later keys override the canonical defaults — that's the intent). Keep `delete env.TERM_PROGRAM` (line 58) — do not remove.

  ```js
  const scope = { project: projName, feature: feat, session: id };
  const artifactsDir = path.join(scopePath(scope), 'artifacts');
  Object.assign(env, {
    FLEET_PROJECT: projName,
    FLEET_FEATURE: feat,
    FLEET_SESSION: id,                 // === registry key
    FLEET_ARTIFACTS_DIR: artifactsDir, // server derives the identical path later
    FLEET_NOTIFY_URL: `http://127.0.0.1:${PORT}`,
    ...(project.env || {}),            // caller-injected overrides (FLEET_OP_ID, etc.) — AFTER the canonical five
  });
  // delete env.TERM_PROGRAM stays as-is
  ```
- **session↔transcript map:** a `Map<transcriptId, sessionId>` plus `meta.transcriptId`. `POST /api/sessions/:id/transcript {transcriptId, source}` updates both and reconciles per `source` (invariant 2): `startup|clear|resume|compact` all keep the **same Fleet session id** under a possibly-new transcript id — never spawn or kill here.
  - **SessionStart context seam:** when present, this handler (and/or `POST /api/sessions/:id/status`) calls Plan 2's `buildSessionStartContext(session)` to attach the assembled SessionStart context block to the response; gracefully omits it if Plan 2 isn't built yet.
- **`resume` WS message (the reconnection contract):** in the WS `message` handler, add a branch mirroring `attach` **except it does NOT send the buffer** — it only `session.clients.add(ws)` + `attached.add(id)`. This is the entire behavioral difference; the client uses it on socket re-open because it already holds scrollback (avoids the double-replay the existing invariant warns about).
- **REST routes** (thin handlers over the helpers): `rename` (set name + `name_source:'manual'`, `writeMeta`, broadcast `renamed`), `move` (update scope, `fs.renameSync(oldDir, newDir)` the session vault folder — already atomic on one filesystem, no temp sibling needed; `reindexScope`, broadcast `tree`), `duplicate` (spawn in same scope), `restart` (`pty.kill()` then `spawnSession` reusing the same id + `meta`), `add-dir` (push to `meta.added_dirs`, auto-track the dir as a project, broadcast `tree`), `resume` (focus-or-spawn §9: look up `transcriptId` in the map → if live, return that session; else `spawnSession` with `cmd: 'claude --resume ' + transcriptId`), `GET/POST /api/features`.
- **Naming heuristic** (spec §Module 4): creation sets `name = "<feature> · S<n>"` (`name_source:'default'`, `n` = 1-based count in that feature). The **first `Stop`** (delivered via `POST /api/sessions/:id/status {status:'idle'}` from the Stop hook) runs the heuristic once: if `name_source !== 'manual'`, derive a short label from the first user prompt in the transcript (read via the existing `cwdFromTranscript`-style chunked read, looking for the first user message text) and set `name_source:'auto'`. Manual rename sets `'manual'` and the heuristic **never overwrites** it.
- **status bus:** `POST /api/sessions/:id/status {status, source?}` updates `meta.status`, broadcasts `{type:'status', sessionId, status}`. (Cost computation is Plan 5; this just stores what's posted.)
- **add-dir auto-track + `fs.watch` backstop (§9):** on registration, read existing added dirs from the project's `.claude/settings.json` if present (key TBD per §13 — read defensively, ignore if absent); set up an `fs.watch` on that settings file as the backstop so future `add-dir`s are picked up even without a hook; each discovered dir is auto-tracked as a project (path-keyed) via `lib/projects.js` (Task 5).
- **Startup:** call `rebuildManifest()` before `server.listen` (line 194) so the manifest reflects disk.

**E2E Acceptance:** Add `test/e2e/server-foundation.spec.js`:
1. `POST /api/sessions {path, cmd:'bash -lc "echo $FLEET_SESSION/$FLEET_PROJECT/$FLEET_FEATURE; printenv FLEET_NOTIFY_URL"'}`; attach; assert the output contains `<id>/<project>/Unfiled` and `http://127.0.0.1:<port>` (FLEET env injected; `FLEET_SESSION` === the returned id).
2. Assert `<vault>/projects/<project>/features/Unfiled/sessions/<id>/meta.json` exists with the verbatim shape and `name === "Unfiled · S1"`, `name_source:'default'`.
3. `POST /api/sessions/:id/rename {name:'My Sess'}`; assert a `renamed` WS broadcast and `meta.name_source === 'manual'`.
4. **`resume` no-double-replay:** `cmd:'cat'`, attach on ws#1, send a unique marker, close ws#1; open ws#2 and send `{type:'resume', sessionId}`; assert ws#2 receives **NO** buffered marker (resume ≠ attach), then send fresh input and assert it streams.
5. `POST /api/sessions/:id/transcript {transcriptId:'t1', source:'resume'}`; assert `meta.transcriptId==='t1'` and the same session id persists (no new PTY).
6. **Naming heuristic (default → auto, never overwrite manual):** create a fresh session (name `"Unfiled · S1"`, `name_source:'default'`); seed/point its `transcriptId` at a fixture transcript whose first user message is e.g. `"fix the login redirect bug"`; `POST /api/sessions/:id/status {status:'idle'}` (the first `Stop`); assert `meta.name_source === 'auto'` and `meta.name` is a short label derived from that first prompt (not the default). Then `POST …/rename {name:'Mine'}` (→`manual`), `POST …/status {status:'idle'}` again, and assert the name **stays** `'Mine'` (heuristic never overwrites `manual`). *(This is also the only direct test of the `status` bus endpoint.)*

Run `npm test -- test/e2e/server-foundation.spec.js`. Expected: all assertions pass; the MVP contract suite (Task 1) **still green**.

---

### Task 5 — Project discovery + Feature model extension (`lib/projects.js`)

**Files:**
- Modify `lib/projects.js` — keep `cwdFromTranscript` (lines **24–52**), `scanClaudeProjects` (70–85), `listProjects` (100–115). Add: `trackProject(absPath, {name?})` (auto-track an add-dir target, path-keyed, persisted into the repo-root `projects.json` so it survives restart), and `listFeatures(projectPath)` (scan the vault `projects/<project>/features/` for feature folders; always include `Unfiled`).

**Build:**
- `trackProject`: read `projects.json` (reuse `readProjectsJson`), upsert `{name, path}` by `path`, `atomicWriteJSON` it back. Used by the server's add-dir auto-track.
- `listFeatures`: `fs.readdirSync(scopePath({project}) + '/features')` filtered to directories; ensure `Unfiled` is present even if no folder yet. Tolerate a missing vault (return `['Unfiled']`).
- Leave the lossy-path-decode logic and the 10s scan cache untouched.

**E2E Acceptance:** Add to `test/e2e/server-foundation.spec.js` (or a small `projects.spec.js`):
1. `POST /api/sessions/:id/add-dir {dir:'/tmp/added-proj'}` (create the dir first); assert `GET /api/projects` now lists `/tmp/added-proj` (auto-tracked) and `meta.added_dirs` contains it.
2. `GET /api/features?project=<path>` returns at least `['Unfiled']`.
Run `npm test -- test/e2e/projects.spec.js`. Expected: both pass.

---

### Task 6 — Vite + React + Tailwind scaffold; Phosphor theme; terminal contract port

> **Build all UI with the `frontend-design` skill** using the Phosphor tokens (Appendix A). This task stands up the build and ports the MVP terminal contract **exactly** into React — the regression net from Task 1 (browser variant) is the gate.

**Files:**
- Create `web/` (Vite root): `web/index.html`, `web/vite.config.js` (`build.outDir: '../public'`, `emptyOutDir: true`, base `'/'`, **plus `server.proxy`** mapping `/api` → `http://127.0.0.1:3000` and the WS upgrade `'/': { target:'ws://127.0.0.1:3000', ws:true }` so `npm run dev` reaches the backend), `web/src/main.jsx`, `web/src/App.jsx`.
- Create `web/tailwind.config.js` + `web/postcss.config.js` — Tailwind theme generated from the Appendix-A tokens.
- Create `web/src/styles/tokens.css` — the Appendix-A CSS variables (`--bg-0/1/2`, `--bg-terminal`, `--text-1/2/3`, `--border-1/2`, `--accent`, `--accent-text`, `--ok/--warn/--err`, `--font-ui/--font-mono`, `--radius-sm/md`, `--gap`) + `@font-face` for **JetBrains Mono** (self-hosted in `web/src/fonts/`).
- Create `web/src/hooks/useFleetSocket.js` — the single multiplexed WS + `onMessage(type, handler)` API (P3 A6). **This is the canonical client WS subscription API; consumers subscribe via `onMessage('<type>', handler)` (e.g. `onMessage('op', h)`). There is no separate `subscribe(cb)`.**
- Create `web/src/components/Terminal.jsx` — one xterm.js `Terminal` per session, mounted, hidden via the `hidden` visibility class; attach-once/replay-once; Shift+Enter→`\x1b\r`; resize-nudge.
- Create `web/src/components/Terminals.jsx` — keeps every session's `<Terminal>` mounted; toggles `hidden` on the inactive ones.
- Modify `server.js` static serving (line 22) — still serves `public/` (now Vite's build output); no change needed if `outDir` is `../public`.
- Modify `package.json` — scripts `"build": "cd web && vite build"`, `"dev": "cd web && vite"`; devDeps `vite`, `@vitejs/plugin-react`, `tailwindcss`, `postcss`, `autoprefixer`; deps `react`, `react-dom`, `@xterm/xterm`, `@xterm/addon-fit`.
- Legacy `public/{app.js,index.html,styles.css}`: because `emptyOutDir:true` targets `../public`, the **first `npm run build` clears `public/` and replaces it** with the Vite bundle (Vite prompts to confirm since `outDir` is outside the root — accept once, or set the dir empty beforehand). So there is no separate manual delete step; just verify after the green build that `public/` contains only the Vite output and `git rm` the old files if they linger untracked.

**Build (Phosphor + frontend-design rules — honor verbatim):**
- Tailwind theme: map tokens to `colors.bg.{0,1,2}`, `colors.text.{1,2,3}`, `colors.border.{1,2}`, `colors.accent`, `colors.ok/warn/err`; `fontFamily.mono = ['JetBrains Mono', ...]`; `borderRadius.sm = '2px'`, `md = '4px'`. **Mono everywhere including nav.** No filled buttons — every button is **1px bordered**, text `--text-1`, **accent border on hover**. Section labels render like **code comments** (`# sessions` in `--text-3`). **Never** add scanlines/glow/CRT curvature. Status colors: `--ok` active, `--warn` needs-you, `--err` exited/failed.
- **Terminal contract — port the MVP `app.js` logic line-for-line into React:**
  - `useFleetSocket`: one `WebSocket`; on open, flush a `pendingAttach` queue and re-nudge the active terminal's resize (mirror app.js:23–29). On message, dispatch by `type` to registered handlers.
  - `<Terminal>`: `new Terminal({ fontFamily:'"JetBrains Mono", ui-monospace, monospace', theme:{ background:'#0a0e0c' /* --bg-terminal */ }, scrollback:10000 })`, `FitAddon`, `term.open(el)`, `fit.fit()` (mirror app.js:55–88). `attachCustomKeyEventHandler`: Shift+Enter → `preventDefault` + `send({type:'input', sessionId, data:'\x1b\r'})` (verbatim app.js:75–82). `onData` → `send input`. Hidden via the `hidden` class = `visibility:hidden` (NOT `display:none`).
  - **attach-once:** attach on mount only; switching sessions is pure `hidden` toggle (mirror app.js activate 90–103). After activation/resize, `requestAnimationFrame(() => { fit.fit(); term.focus(); send resize })` (resize-nudge, app.js:97–101).
  - **reconnection:** `useFleetSocket` on `onclose` shows the reconnecting pill and reconnects with backoff; on re-open it sends **`resume`** (not `attach`) for every already-attached session — because the React side already holds scrollback in its live `Terminal` instances. First-ever attach per session per page-load still uses `attach`.
  - On `window.resize`, re-`fit()` + resize-nudge the active terminal (app.js:225–230).

**E2E Acceptance:** Add `test/e2e/terminal-browser.spec.js` (Playwright, real browser, deterministic `cmd:'cat'`):
1. Build (`npm run build`), boot server, `page.goto(baseURL)`.
2. Start a session via the UI (or seed via REST), type `hello` + Enter into the xterm; assert `hello` renders in the terminal DOM (input→output through the React terminal).
3. **Shift+Enter:** focus the terminal, dispatch `Enter` with `shiftKey:true`; assert the PTY received `\x1b\r` (server-side ws spy) and that no submit `\r` was sent.
4. **replay-once / hidden-not-display:** open two sessions; switch between them; assert the inactive terminal element has `visibility:hidden` (computed style) and a non-zero `clientWidth` (layout preserved); assert switching does NOT re-attach (no duplicated scrollback — marker count stays 1).
5. **resize-nudge:** resize the viewport; assert a `resize` WS message fires for the active session.
6. **reconnect via resume:** kill+restart the ws (or simulate `ws.close()`), assert the client sends `resume` (server spy) and NOT `attach`, and live output resumes with no buffer re-replay.

Run `npm run build && npm test -- test/e2e/terminal-browser.spec.js`. Expected: all pass; Task 1's protocol suite still green. The build already replaced `public/` (`emptyOutDir`); after green, `git rm` any legacy `public/{app.js,index.html,styles.css}` that remain tracked.

---

### Task 7 — Layout shell: avatar rail (overflow + ⌘K), Feature→Session tree, session menu bar, tabbed panel stubs, splitters, states

> The control-tower chrome. Build with `frontend-design` + Phosphor. Tab *contents* are labeled stubs that siblings replace.

**Files:**
- Create `web/src/components/Rail.jsx` — avatar rail: global views (Home ▦, Memory ◔, Vault ▤, Ops ⚒, Inbox ⚑) at top; project circles (auto initials + color) with overflow **scroll**; needs-you badge; "linked" marker for auto-tracked projects; add-project + settings at bottom. Phosphor mono icons (Appendix A allows the listed glyphs).
- Create `web/src/components/CommandPalette.jsx` — **⌘K** palette: the primary project/session switcher at scale; fuzzy filter over projects + open sessions; keyboard nav + ARIA.
- Create `web/src/components/SessionTree.jsx` — selected project's `Feature ▸ Session`; status dots **rolling up** (a feature shows the worst child status via `--ok/--warn/--err`); `+ feature` / `+ session`; an **"Unfiled"** feature; a **by-tag** toggle; **drag-to-reorder** with keyboard/ARIA equivalents.
- Create `web/src/components/SessionMenuBar.jsx` — editable title (✎ + double-click/F2), breadcrumb, **live/reconnecting pill**, `⋯` menu (rename, duplicate, close, restart, add-dir, reveal vault) wired to the Task-4 REST routes.
- Create `web/src/panels/TabbedPanel.jsx` + `web/src/components/tabs/*Stub.jsx` — the **tabbed panel SHELL** with fixed tab order **Artifacts · Notes · Diff · Cost · Files · Memory**; each tab renders a labeled stub (`# artifacts — built by Plan 3`, etc.). Panel is collapsible. `TabbedPanel` exposes a `tabsFor(sessionId)` registry returning entries shaped `{ key, label, Component }` (stub tabs have `Component: null`); sibling plans (3 and 5) replace each stub by supplying a real `Component` for its `key` in that registry (P3 A7).
- Create `web/src/components/Splitter.jsx` — draggable splitters between tree/terminal/panel; persists sizes to `localStorage`.
- Create `web/src/components/states/{Loading,Empty,Error,Disconnected}.jsx` — the four state components used by every screen; `Disconnected` shows the reconnecting pill driven by `useFleetSocket`.
- Modify `web/src/App.jsx` — compose `[Rail] · [SessionTree] · [Terminals] · [TabbedPanel]` with splitters; route the global views to placeholder pages (Home/Memory/Vault/Ops/Inbox are sibling-owned — render labeled stubs here so the rail navigation works end-to-end).

**Build:**
- Status roll-up: `feature.status = worst(children)` with order `needs-you > active > idle > exited`; color via `--warn/--ok/--text-3/--err`.
- Rail overflow: project list is `overflow-y:auto` within a fixed-width column; ⌘K is the at-scale switcher (don't try to fit hundreds of circles).
- Drag-reorder: use pointer events + an ARIA listbox pattern with `aria-grabbed`/keyboard move (Up/Down + Space to pick/drop) so it's not mouse-only.
- Every screen wires the four states off `useFleetSocket` connection status + REST fetch status.
- Tab stubs must clearly read as intentional placeholders (comment-style label + "owned by Plan N"), not broken UI.

**E2E Acceptance:** Add `test/e2e/shell-layout.spec.js` (Playwright):
1. Boot + build + goto. Assert the rail shows the five global-view icons + add-project + settings, all mono, buttons **1px-bordered** (computed `border-width: 1px`), hover turns the border `--accent`.
2. Create two features and a session under each; assert the tree shows `Feature ▸ Session` with a status dot whose color matches `--ok` for an active `cat` session.
3. Open ⌘K (Meta+K), type a session name, Enter; assert that session activates.
4. Drag a session to reorder (and verify the keyboard equivalent moves it); assert order persists after reload.
5. Click each panel tab; assert the stub label renders (`# artifacts — built by Plan 3` etc.) in `--text-3`.
6. Drag a splitter; reload; assert the size persisted.
7. Kill the ws; assert the **Disconnected** state + reconnecting pill appear, then reconnect (via `resume`) and the pill clears.

Run `npm run build && npm test -- test/e2e/shell-layout.spec.js`. Expected: all pass.

---

### Task 8 — Edge cases + reconnection polish + README/CLAUDE.md sync

**Files:**
- Modify `server.js` — `/clear` handling (best-effort): `SessionStart(source:'clear')` via the transcript bus keeps the Fleet id under the new transcript id (already covered by Task 4's reconcile; add an explicit no-op acknowledgement). Confirm `/resume` focus-or-spawn route (Task 4) handles the raw in-terminal case via `SessionStart(source:'resume')`.
- Modify `README.md` (whole file) — replace the MVP "VSCode-like layout" description with the control-tower shell; document the new REST routes, the `resume` WS message, `FLEET_*` env, `FLEET_VAULT_DIR`, the React/Vite build (`npm run build`), and the Playwright test command. Keep the security section verbatim (binds `127.0.0.1`, unauthenticated, `--dangerously-skip-permissions`).
- Modify `CLAUDE.md` — update "What this is" + Architecture to reflect: React/Vite frontend in `web/` → built to `public/`; the enriched registry + `meta.json` + vault plumbing + manifest; the `resume` reconnection invariant added to the attach/replay section; the `FLEET_*` env at spawn. Preserve the existing terminal-subtlety and security notes.

**Build:**
- `/clear`: the decoupling already makes it harmless (invariant 2) — the only work is ensuring the transcript bus reconcile treats `source:'clear'` as id-preserving (assert, don't re-spawn). Optional client-side no-op for a literal in-terminal `/clear`.
- `/resume`: focus the mapped session if a live one exists for that transcript id; else spawn `claude --resume <id>` in the scope (Task 4 route). Raw in-terminal `/resume` is caught by `SessionStart(source:'resume')` → transcript bus re-maps.
- Docs must not claim any feature owned by Plans 2–5 as done; describe the tabbed panel contents as stubs.

**E2E Acceptance:** Add `test/e2e/edge-cases.spec.js`:
1. **/clear:** `POST /api/sessions/:id/transcript {transcriptId:'t2', source:'clear'}` after `t1`; assert the **same** Fleet session id, `meta.transcriptId==='t2'`, PTY unchanged (same `pid` if exposed, else same registry entry).
2. **/resume focus:** with a live session mapped to `t1`, `POST /api/sessions/:id/resume {transcriptId:'t1'}`; assert it returns the **existing** session (no new PTY, `GET /api/sessions` count unchanged).
3. **/resume spawn:** `POST /api/sessions/:id/resume {transcriptId:'t-unknown'}`; assert a **new** session spawns with `cmd` starting `claude --resume t-unknown` (assert via the recorded spawn args / a fixture command, not a live claude).
4. **Docs sanity:** `grep` README/CLAUDE.md for `resume`, `FLEET_`, `web/`, `npm run build` — all present; `grep` confirms no claim that Memory/Ops/Graph tab contents are implemented.

Run `npm test`. Expected: the **entire** suite green (Tasks 1–8). This is the final gate.

---

## Coverage map (scope-boundary item → task)

| Scope-boundary requirement | Task |
|---|---|
| Playwright E2E harness + MVP regression net + fixture convention | 1 |
| Atomic temp+rename writes (invariant 12) | 2 |
| `meta.json` verbatim §4 shape | 2 |
| Rebuildable manifest from disk (invariant 12) | 3 |
| Enriched session registry | 4 |
| `FLEET_*` env at `pty.spawn` (extend `spawnSession`) | 4 |
| session↔transcript map + SessionStart reconcile (inv. 2) | 4 |
| `resume` WS message (client-driven reconnect, no double replay) | 4, 6 |
| REST per §7 (rename/move/duplicate/add-dir/resume/features/status/transcript) | 4 |
| Naming (default → first-`Stop` auto heuristic → manual, never-overwrite); `POST .../rename` route + `/rename` command (`commands/rename.md`) | 4 |
| add-dir (read project settings + `fs.watch` backstop + auto-track) | 4, 5 |
| Project discovery + Feature model | 5 |
| Vite + React + Tailwind; Phosphor theme; JetBrains Mono | 6 |
| Terminal contract preserved EXACTLY (one xterm/session, visibility-hide, attach-once/replay-once, resize-nudge, Shift+Enter, delete `TERM_PROGRAM`) | 6 |
| Avatar rail w/ overflow + ⌘K | 7 |
| Feature→Session tree (status dots, +feature/+session, Unfiled, by-tag, drag-reorder + ARIA) | 7 |
| Session menu bar | 7 |
| Tabbed panel SHELL with stub tab contents | 7 |
| Resizable splitters | 7 |
| Loading/empty/error/disconnected states | 7 |
| Edge cases `/clear`, `/resume` focus-or-spawn | 4, 8 |
| Vault/memory/artifacts/ops/graph tab contents left as labeled stubs | 7 (stubs), out of scope here |
| Docs sync (README, CLAUDE.md) | 8 |
