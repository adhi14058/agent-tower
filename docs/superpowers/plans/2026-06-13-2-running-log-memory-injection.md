# Memory: Running-Log · Injection · Retention — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.
> **Testing:** e2e ONLY (Playwright + ws; `cat` CMD; hermetic temp vault; recorded fixtures; semantic ops driven via `POST /api/ops/:id/complete`). NO TDD, NO unit tests.
> **Depends on:** Plan 1 (§0 shared contracts — flat layout, `{scope,key}` resolvers, `web.json`, meta shapes, `writeNote`/`rebuildScopeDigest`). **Do not restate Plan-1 contracts; reference §0.**

**Goal:** Turn memory into a per-turn running log: a standing capture instruction makes each session's own Claude call `remember` once per turn; `POST /api/memory` writes the note, rebuilds the scope digest, and **enqueues a delta to every other running session in the same scope**; a new `UserPromptSubmit` injection delivers pending deltas on the next prompt via a per-session cursor; and a `fleet-consolidate` op keeps the live note set bounded for complete `recall`.

**Architecture:** Capture stays **in-agent, no API key, no `claude -p`** (inv 8 no-key half) — the session's Claude writes the line. The server is the router: on `remember`, it appends the delta to each eligible running session's `sessions/<id>/pending.md` (clear-on-read), skipping the writer, and advances each target's `memCursor`. A new `POST /api/sessions/:id/prompt` endpoint (curled by the new `UserPromptSubmit` hook) returns+clears the pending text as `additionalContext` and sets `status:working`. SessionStart assembles 3 stacked digests (preferences → project → feature) + the standing instruction. Retention: when a scope exceeds N live notes, enqueue `fleet-consolidate`, which merges into the digest and archives originals (never deletes).

**Tech Stack:** Same as Plan 1. The new hook is a bash script curling `127.0.0.1`. The `fleet-consolidate` skill is the existing `skills/fleet-ops/skills/fleet-consolidate/SKILL.md`.

---

## 1. Contracts produced here (Plan 3 references these)

### 1.1 Delta / pending / cursor protocol

- **`sessions/<id>/pending.md`** (resolver `pendingPath(id)`, §0.8): append-only markdown buffer of undelivered deltas, one block per delta:
  ```
  - **[feature memory · auth-revamp]** <title> — <summary>   <!-- noteId:<id> -->
  ```
- **`meta.memCursor`** (§0.3): `{ "<scopeKey>": "<lastEnqueuedNoteId>" }` where `scopeKey` is `feature:<fid>` / `project:<pseg>` (§0.7). Enqueue is **idempotent**: a note is appended to a target's pending only if `noteId > memCursor[scopeKey]` (lexicographic — `noteId()` is time-sortable), then the cursor advances. This guarantees a session never re-sees an already-delivered delta and (via skip-writer) never its own writes.
- **Eligibility:** for a `feature` write to `fid`, every **running** session with `meta.feature===fid` except the writer. For a `project` write to `pseg`: every running session with `meta.project===pseg` except the writer (spec §7's literal rule), **plus** — as a recorded extension symmetric with §7's cross-project SessionStart digest — running sessions where `pseg ∈ (added_dirs mapped to pseg)` **and `meta.shareMemory === true`** (strict `=== true`; the default is OFF per §12, so an unset `shareMemory` must NOT leak cross-project deltas). Dormant sessions are skipped (they get the fact from the digest on next spawn).
- **Delivery:** `GET`/`POST /api/sessions/:id/prompt` reads `pending.md`, returns its contents, **truncates the file** (atomic write of empty), and leaves `memCursor` as-is (cursor already advanced at enqueue). Returns `{ additionalContext: "<text>", status:'working' }`. Empty pending → `{ additionalContext: "" }`.

### 1.2 SessionStart context block (3-layer)

`buildSessionStartContext(session)` returns markdown:
```
# Fleet memory

<standing capture instruction — §1.3>

## preferences
<preferences digest, with `as of …` stamp>   (omitted if no digest)

## project · <pseg>
<project digest>                              (omitted if none)

## feature · <fid>
<feature digest>                              (omitted if none)

<cross-project: if shareMemory && added_dir maps to a tracked project, that project's digest too>
```
Precedence preamble: "Later (more specific) layers win on conflict: preferences → project → feature." **No session layer.**

### 1.3 Standing per-turn capture instruction (verbatim, in SessionStart)

> **Memory — capture once per turn.** After each exchange, call `remember(scope, line)` exactly once with the single most salient durable fact from it. Use `scope:'project'` for facts true of the whole repo (do NOT also write them to feature); otherwise `scope:'feature'`. Skip turns with nothing durable. One short line; the server consolidates.

### 1.4 MCP `remember` scope enum (seam — §14)

`mcp/fleet-mcp.js` `remember` enum → **`['feature','project']`** (drop `session`). `recall` enum likewise `['feature','project','preferences']`. The **display** set (Plan 3 MemoryTab) stays `preferences → project → feature`. These two sets are intentionally distinct.

---

## 2. File structure

**Modify:**
- `lib/vault/memory-router.js` — `POST /api/memory`: after `writeNote` + `rebuildScopeDigest`, **enqueue deltas** (§1.1) + broadcast `memory`. Add `enqueueDeltas({scope,key,note,writerId})`. **Add `GET /api/memory/:scope/log?key=` running-log list** (§4, newest-first, no sessionId) — distinct from the recall route.
- `lib/vault/context.js` — rewrite `buildSessionStartContext` to the 3-layer block (§1.2) + standing instruction (§1.3) + cross-project digest.
- `server/routes/sessions.ts` — add `POST /api/sessions/:id/prompt` (read+clear `pending.md`, set status working, return `additionalContext`). The existing `/transcript` SessionStart injection now uses the 3-layer `context.js`.
- `server/registry.ts` — expose a helper to enumerate **running** sessions by `{scope,key}` (for enqueue eligibility) + a `pending.md` writer (atomic append).
- `mcp/fleet-mcp.js` — scope enums (§1.4).
- `hooks/session-start.sh` — already fetches `/transcript` context; ensure it emits the 3-layer block (server-side change, hook unchanged except confirming it injects `additionalContext`).
- `hooks/user-prompt-submit.sh` — **extend**: curl `POST /api/sessions/$FLEET_SESSION/prompt`, emit returned `additionalContext` via `hookSpecificOutput`. (Keeps the existing status-working ping — now folded into the same call.)
- `skills/fleet-ops/skills/fleet-consolidate/SKILL.md` — confirm it reads `FLEET_OP_ARGS {scope,key,scopeDir}`, counts live notes, merges, enqueues `archive`, curls `/complete`.
- `server/routes/ops.ts` / `server/ops/register.ts` — ensure `consolidate` op is registered + the threshold trigger fires.

**Create:**
- `lib/vault/pending.js` — `appendDelta(id, block)`, `readAndClearPending(id)`, `cursorFor(meta, scopeKey)`, `advanceCursor(id, scopeKey, noteId)` (all atomic).

---

## 3. Tasks

### Task 1: `pending.js` + cursor (`lib/vault/pending.js`)

**Files:** Create `lib/vault/pending.js`; resolver `pendingPath(id)` from Plan 1 §0.8.

- [ ] **Step 1:** `appendDelta(id, block)` — read existing `pending.md` (or ''), append `block + '\n'`, atomic write. `readAndClearPending(id)` — read text, atomic-write '', return text. `advanceCursor(id, scopeKey, noteId)` — read session meta, set `memCursor[scopeKey]=noteId` (only if greater), `writeSessionMeta`. `cursorFor(meta, scopeKey)` → `meta.memCursor?.[scopeKey] || ''`.
- [ ] **Step 2:** ensure all three are atomic (temp+rename) and create the parent `sessions/<id>/` if missing (it always exists for a live session).

### Task 2: Enqueue deltas on `remember` (`memory-router.js`, `registry.ts`)

**Files:** Modify `lib/vault/memory-router.js`, `server/registry.ts`.

- [ ] **Step 1 — registry helper:** `runningSessionsInScope({scope,key})` → array of live `Session` whose `feature===key` (scope feature) or `project===key`/`key ∈ added_dirs-pseg` (scope project), `status` is a live state (not stopped/exited). Export from `registry.ts` and inject into the memory router (same DI pattern as other routers).
- [ ] **Step 2 — `POST /api/memory`:** pass the writer's session into the note: `writeNote({scope,key}, { ...fields, session: req.body.sessionId, createdBy: req.body.createdBy||'agent' }, body)` — persisting `session` in frontmatter (Plan 1 §0.6 `notes{}`) so the running-log endpoint and Plan 3's `feature·session` tagging can populate. After `writeNote` returns `{notePath,id}` and `rebuildScopeDigest(scope,key)`:
  ```
  const block = `- **[${scope} memory · ${key}]** ${title} — ${summary}   <!-- noteId:${id} -->`;
  for (const s of runningSessionsInScope({scope,key})) {
    if (s.id === writerId) continue;                       // skip writer
    if (id <= cursorFor(s.meta, scopeKey({scope,key}))) continue;  // idempotent
    appendDelta(s.id, block);
    advanceCursor(s.id, scopeKey({scope,key}), id);
    broadcast(s, { type:'memory', sessionId:s.id, scope, pending:true });  // Plan 3 indicator
  }
  ```
  `writerId` = `req.body.sessionId`. Preferences writes enqueue nothing (global; surfaced at SessionStart only).
- [ ] **Step 3:** keep the existing `memory` broadcast to the writer's own clients (so the Memory tab refreshes). Escape `title`/`summary` is **not** needed in pending.md (plain markdown to the agent), but the Plan-3 UI renders them escaped.
- [ ] **Step 4 — running-log list endpoint:** add `GET /api/memory/:scope/log?key=<fid|pseg>` to `memory-router.js` → read `liveNoteFiles(memoryDir(scope,key))`, parse each note's frontmatter, return `[{id,title,summary,createdBy,created,sessionId,superseded}]` sorted **newest-first** + `{ archivedCount }`. No `sessionId` param, no scoring (this is the chronological log Plan 3 renders; recall stays separate).

### Task 3: `POST /api/sessions/:id/prompt` + UserPromptSubmit hook

**Files:** Modify `server/routes/sessions.ts`, `hooks/user-prompt-submit.sh`.

- [ ] **Step 1 — route:** `POST /api/sessions/:id/prompt` → look up session (live or dormant meta); `const text = readAndClearPending(id)`; if live, `setStatus(session,'working')`; respond `{ additionalContext: text, status:'working' }`. If no pending and session unknown → `{ additionalContext:'' }` (never 500 the hook).
- [ ] **Step 2 — hook:** `hooks/user-prompt-submit.sh` curls `POST $FLEET_NOTIFY_URL/api/sessions/$FLEET_SESSION/prompt`, parses `additionalContext`, and emits:
  ```
  {"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"<text>"}}
  ```
  Degrade silently (emit empty object) on curl failure. Keep `127.0.0.1` only.
- [ ] **Step 3 — §17 backstop (+ thread `source`):** in `buildSessionStartContext(session, {source})`, **also** fold any current `pending.md` content into the SessionStart block on `source ∈ {startup,clear,resume}` (and clear it via `readAndClearPending`), so a delta is never lost if `UserPromptSubmit` injection is unavailable. **The `/transcript` route currently calls `buildSessionStartContext(session)` with NO second arg** (`source` is destructured from the body but never threaded) — so the backstop would never fire. Fix the route (`server/routes/sessions.ts`, the `/transcript` handler) to call `buildSessionStartContext(session, { source })`. Without this, test 8 is unpassable. Record the backstop.

### Task 4: 3-layer SessionStart context (`context.js`)

**Files:** Modify `lib/vault/context.js`.

- [ ] **Step 1:** rewrite `buildSessionStartContext(session, {source})` to emit §1.2: standing instruction (§1.3) + `preferences`/`project:<pseg>`/`feature:<fid>` digests (read via `digestPath(scope,key)`; omit a layer with no digest) + precedence preamble. Cross-project: if `session.shareMemory` and an `added_dirs` entry maps to a tracked pseg, append that project's digest.
- [ ] **Step 2:** drop all session-scope digest reads. Apply the Task-3 §17 backstop (fold pending on startup/clear/resume).

### Task 5: MCP scope enums (`mcp/fleet-mcp.js`)

**Files:** Modify `mcp/fleet-mcp.js`.

- [ ] **Step 1:** `remember` input schema `scope` enum → `['feature','project']`; `recall` → `['feature','project','preferences']`. Update `toRequest` so a `feature`/`project` remember posts `{sessionId,scope,text,createdBy:'agent'}` to `/api/memory` (unchanged shape). No other behavior change.

### Task 6: Retention — `fleet-consolidate` trigger + op

**Files:** Modify `lib/vault/memory-router.js` (threshold check), `server/ops/register.ts` (registration), `skills/fleet-ops/skills/fleet-consolidate/SKILL.md` (confirm contract).

- [ ] **Step 1 — trigger:** after a `remember` write, count live notes in `memoryDir(scope,key)` (excl `_archive/`, superseded). If `> CONSOLIDATE_THRESHOLD_N` (`policy.js`, env `FLEET_CONSOLIDATE_N`) **and** no `consolidate` op is already queued/running for that `{scope,key}` → `orchestrator.enqueue({name:'consolidate', scope:{scope,key}, args:{scope, key, notesDir: memoryDir(scope,key), archiveDir: archiveDir(scope,key)}})`. **Pass the resolved leaf dirs from Plan-1 §0.8 directly** — see the path-math fix below.
- [ ] **Step 2 — op + SKILL REWRITE (HIGH fix):** `consolidate` is a **semantic** op (spawns a pooled `internal` session running `/fleet-consolidate`, never-resolving until `/complete`); it is **already registered** in `server/ops/register.ts` (no re-registration needed). **The existing `fleet-consolidate` skill is broken for the flat layout and MUST be rewritten:** today it reads notes at `"$scopeDir"/memory/` and passes the archive op `memoryDir=$SCOPE_DIR/memory`. But Plan-1 §0.8's `memoryDir(scope,key)` is **already the leaf notes dir** (`memory/feature/<fid>`), so appending `/memory/` yields `memory/feature/<fid>/memory/` → **0 notes → silent no-op**, and retention (§14 "load-bearing") never fires. Rewrite `skills/fleet-ops/skills/fleet-consolidate/SKILL.md` to:
  - read `FLEET_OP_ARGS = { scope, key, notesDir, archiveDir }` and operate on `notesDir` **directly** (no appended `/memory/`);
  - count live notes in `notesDir` (skip `_archive/` + `superseded-by`); if over threshold, write a merged note via `POST /api/memory {sessionId:internal, scope, text}` (keyed by `{scope,key}`), then enqueue an `archive` op with the merged-away basenames + `{scope,key}`;
  - `POST /api/ops/$FLEET_OP_ID/complete {ok:true}`.
  Also update `lib/ops/handlers/archive.js` to take `{scope,key}` (+ note basenames) and resolve `notesDir`/`archiveDir` via §0.8 (no `$scopeDir/memory` string math) — move named notes `notesDir/*.md` → `archiveDir/`.
- [ ] **Step 3:** archived notes drop out of `recall` (it skips `_archive/`) and the graph (`.graphifyignore` covers `memory/**/_archive/`) — the live set stays small so `recall` stays complete.

---

## 4. Produced Interfaces (consumed by Plan 3)

- `sessions/<id>/pending.md` + `meta.memCursor` (§1.1) — Plan 3's pending-injection indicator reads "has undelivered deltas" from the `memory` ws frame's `pending:true` and/or `GET /api/sessions`.
- `POST /api/sessions/:id/prompt` → `{ additionalContext, status }`.
- WS `memory` frame gains `pending?:boolean` (target sessions) for the running-log → live-session indicator.
- `buildSessionStartContext(session,{source})` 3-layer block (§1.2) + standing instruction (§1.3).
- **`SessionSummary` gains `pendingMemory:boolean` AND `pendingCount:number`** (= count of delta blocks in `pending.md`), both set in `summarize()`. Plan 3 renders the `⟳ N memory updates inject next turn` badge (`N = pendingCount`) from `GET /api/sessions` — no new endpoint for the indicator. The live `N` refresh comes from re-fetching `GET /api/sessions` on the `memory`/`tree` ws frame (the frame carries `pending:true` but not the count).
- **NEW running-log list endpoint `GET /api/memory/:scope/log?key=<fid|pseg>`** → live notes for that scope **newest-first**, no `sessionId` required, no scoring (a chronological log, distinct from `GET /api/memory/:scope` which is *recall* — session-scoped, query-scored, depth-limited). Returns `[{ id, title, summary, createdBy, created, sessionId, superseded }]` + an `_archive` count. **Plan 3's Memory tab + feature-board/Projects Memory views consume THIS**, not recall. (Add the route to `lib/vault/memory-router.js`.)

> **Why a new endpoint:** the existing `GET /api/memory/:scope` requires `?sessionId=` and runs scored bounded BFS — it is recall, not a running-log feed. Plan 3's "running-log view (append-only, newest-first)" needs the plain chronological list above.

## 5. E2E Test List (Playwright/ws; `cat` CMD; fixtures; ops via `/complete`)

Create `test/e2e/memory-running-log.spec.js`, `test/e2e/memory-injection.spec.js`, `test/e2e/consolidate.spec.js`.

1. **remember writes + digest rebuild + provenance** — `POST /api/memory {sessionId, scope:'feature', text}` → a note file in `memory/feature/<fid>/` whose frontmatter carries `session:<sessionId>`, `features/<fid>/digest.md` restamped `as of … · 1 notes`. Recall (`GET /api/memory/feature?sessionId=<id>&query=...`) returns it. (Recall route, requires `sessionId` — distinct from the log route below.)
1b. **running-log list endpoint** — POST 3 feature notes from 2 different sessions; `GET /api/memory/feature/log?key=<fid>` (no `sessionId`) returns all 3 **newest-first**, each carrying its contributing `sessionId`, plus `archivedCount`. Confirms the log route is the chronological feed (not recall) and that note provenance renders.
2. **delta enqueue to peers, not writer** — spawn 2 sessions S1,S2 in the same feature (both live, `cat`). `POST /api/memory` as S1 → `sessions/S2/pending.md` gains the delta line (contains the title); `sessions/S1/pending.md` stays empty. A 3rd session in a **different** feature gets nothing.
3. **cursor idempotency** — POST the same note enqueue path twice (simulate double POST with the same noteId via fixture) → S2's pending has the line **once**; `memCursor['feature:<fid>']===noteId`.
4. **project-scope routing** — `scope:'project'` write → only sessions with matching `project` pseg get the delta; feature peers in other projects don't.
4b. **cross-project added-dir delta (positive + leak guard)** — a peer session with the written pseg in `added_dirs` AND `meta.shareMemory===true` **does** receive the project delta; an identical peer with `shareMemory` unset/false does **not** (proves the strict `===true` leak guard).
5. **prompt delivery clears pending** (`memory-injection.spec.js`) — seed `sessions/S2/pending.md` with a line; `POST /api/sessions/S2/prompt` → response `additionalContext` contains the line; `pending.md` now empty; status→working.
6. **UserPromptSubmit hook emits additionalContext** — boot with the real `hooks/user-prompt-submit.sh` wired (CMD=`cat`, but invoke the hook script directly with `FLEET_SESSION`/`FLEET_NOTIFY_URL` env in the test) → its stdout JSON has `hookSpecificOutput.additionalContext` equal to the (cleared) pending text. Curl-failure path emits empty object (point at a dead port).
7. **SessionStart 3-layer** — seed preferences+project+feature digests; inject via the `/transcript` route → block contains the standing instruction, all three `## ` headers in precedence order, no session layer. Missing project digest → that header omitted.
7b. **cross-project SessionStart digest** — a session with `shareMemory:true` and an `added_dirs` entry mapping to a tracked pseg with a digest → that project's digest also appears in the block (the §1.2 cross-project clause).
8. **startup backstop folds pending** — seed `pending.md`, drive the `/transcript` route with `source:'resume'` → block includes the pending delta and `pending.md` is cleared (proves the route threads `source` into `buildSessionStartContext`).
9. **MCP enum** — `mcp-facade` style: `remember` rejects `scope:'session'` (enum), accepts `feature`/`project`; `recall` accepts `preferences`. (Drive via the MCP `toRequest`/REST smoke, fixture, no live claude.)
10. **consolidate trigger + archive (flat path)** (`consolidate.spec.js`) — set `FLEET_CONSOLIDATE_N=3`; POST 4 feature notes → a `consolidate` op appears (`GET /api/ops`, state queued/running, scope `feature:<fid>`) with args carrying the **leaf `notesDir` (`memory/feature/<fid>`, NOT a `…/memory/` doubled path)**. Drive the mechanical `archive` op with the merged-away basenames + `{scope,key}` → originals move to `memory/feature/<fid>/_archive/` (proves the path-math fix — assert the files actually land in `_archive/`, not a phantom `…/memory/memory/`), digest restamped, `recall` no longer returns them, originals still on disk (inv 9). Settle the semantic `consolidate` via `POST /api/ops/:id/complete {ok:true}` → `done`.
11. **pendingMemory + pendingCount in summary** — after enqueueing 2 deltas, `GET /api/sessions` shows S2 `pendingMemory:true`, `pendingCount:2`; after `/prompt`, `pendingMemory:false`, `pendingCount:0`.

## 6. Decisions recorded

- `pending.md` lives in the session home (`sessions/<id>/pending.md`), realizing the spec's `pending/<sid>.md` while honoring the one-home + flat-layout invariants. Cleaned up on session archive/cleanup (§13). **Add `sessions/*/pending.md` to `.graphifyignore`** (Plan-1 `policy.js#GRAPHIFYIGNORE_LINES`) so it never enters the graph.
- Cursor stored in `meta.memCursor` keyed by `scopeKey`; **the cursor is defensive** — the real dedup is skip-writer + one-note-per-POST (a fresh `noteId` is enqueued to each peer exactly once). The cursor guards a hypothetical double-POST/replay (test 3) and intentionally tracks "last **enqueued**" id (the file clear handles delivery), a slightly stronger realization of spec §7's "last-delivered" wording — recorded so the divergence is intentional.
- `/prompt` deviation framing: spec §11 says the *`UserPromptSubmit` hook* "reads + clears `pending/<sid>.md`." We route read+clear through `POST /api/sessions/:id/prompt` so the **server stays the sole vault mutator (inv 4)** and the flow is e2e-drivable — a §11-literal-vs-inv-4 deviation, not scope creep. Capture stays fully in-agent (no `claude -p`, no key).
- Project-delta eligibility extends §7's literal "every session whose `project==pseg`" to also cover `added_dirs`+`shareMemory===true` peers (symmetric with §7's cross-project SessionStart digest); strict `===true` prevents the default-OFF leak.
- §17 backstop (fold pending into SessionStart on startup/clear/resume, via threading `source` into the `/transcript` route) implemented, not just noted.
- `pendingMemory` + `pendingCount` surfaced on `SessionSummary` for Plan 3's indicator (no new endpoint for the indicator); a separate `GET /api/memory/:scope/log` feeds the running-log list.
- **`POST /api/sessions/:id/share-memory { value }`** added (spec §12 per-session cross-project toggle, default OFF) — drives the cross-project delta + SessionStart digest; consumed by Plan 3's UI. (Was unlisted; recorded here.)
- **`POST /api/memory` accepts an explicit `key` ONLY from a `reserved` ops session** (e.g. `fleet-consolidate`), so the merged note lands in the op's TARGET scope, not the internal session's `unfiled` home. The server still resolves the dir via `memoryDir` (segment sanitized) — inv 5 holds (no client path). A normal session always derives its key from its own scope.
- **The memCursor skip branch (`writtenId <= cursor`) is defensive and NOT reachable via the public API** — each `POST /api/memory` mints a strictly-newer `noteId`, so the real dedup is skip-writer + one-note-per-POST. The cursor guards a hypothetical replay/double-POST of the same id; it is asserted observably (cursor advances to the note id, single delivery) rather than by a contrived same-id replay.

## 7. Self-review checklist

- [ ] Capture stays in-agent (no `claude -p`, no API key); server only routes/writes notes + digests.
- [ ] Writer never receives its own delta; cursor prevents re-delivery (idempotent).
- [ ] Preferences writes enqueue no deltas (global; SessionStart only).
- [ ] 3-layer context has no session layer; precedence preamble present.
- [ ] Every test drivable via REST/ws/hook-script + `/complete` for semantic ops; no live `claude`.
- [ ] Plan-1 contracts referenced (§0), not restated.
- [ ] Invariants preserved (atomic writes, 127.0.0.1, no key, inv 9 archive-not-delete).
