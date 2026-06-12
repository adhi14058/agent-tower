# Vault, Memory & Event Bus Implementation Plan

**Goal:** Build the persistent on-disk **vault** (directory layout + a committed `.graphifyignore`), the **memory** capture/retrieval system (atomic notes + mechanical session digests + SessionStart context injection), and the **local event bus** that hooks/skills/MCP use. Concretely: the **Fleet MCP** (`remember`/`recall`/`propose_preference`/`list_siblings`) as a thin facade over localhost REST; the local-bus endpoints `POST /api/memory`, `GET /api/memory/:scope` (recall), `GET/POST /api/preferences/proposed`, `GET /api/sessions/:id/siblings`, and the vault file routes `GET/PUT/DELETE /api/vault/*`; **SessionStart context injection** (standing capture instruction + four freshness-stamped digests + precedence preamble + cross-project gating); the four **hooks** (`SessionStart`/`Notification`/`Stop`/`PostToolUse`) as bash scripts wired into `settings.json`; the `/remember` slash command; and the **Memory tab** + **Vault browser/editor** UI (Phosphor-themed, Toast UI editor chrome).

**Architecture:** The **server is the only writer** of every note file and of `digest.md` (invariants 4, 5, 12). Capture has two entrypoints (invariant 8) — agent-initiated `remember()` (MCP) and user-triggered `/remember` — both funnel to `POST /api/memory`, where the server writes a **brand-new uniquely-named** atomic note into the scoped `memory/` folder, maintains the manifest note/backlink slice, and **mechanically rebuilds that scope's session digest** (concatenate `title`+`summary`, no LLM, debounced on the event loop). `recall` reads the scope subtree via the manifest **backlink index** (bounded keyword + `[[link]]` traversal, depth + result cap — never an unbounded fs walk); it is the live source of truth and digests are eventually-consistent summaries on top. The **MCP is a thin facade** that curls localhost REST; the caller's identity is the in-PTY `FLEET_SESSION` env, so the server looks up the session and derives the scope folder — it **never trusts a client-supplied path** (invariant 5). SessionStart injects awareness + the four scoped digests with freshness stamps; missing digests are omitted gracefully (the feature/project digest *generator* is Plan 4 — this plan only injects what exists). The Memory tab and Vault editor are Phosphor-themed React surfaces; the Toast UI editor chrome is restyled to the Appendix-A tokens.

**Tech Stack:** Server — Node.js, `express`, `ws`, `node-pty` (unchanged runtime deps); plain JSON written atomically (temp+rename). MCP — a tiny stdio MCP server (Node) that shells `fetch`/`curl` to `127.0.0.1`. Hooks — bash → `curl`. Frontend — React + Tailwind (Vite), built with the **`frontend-design`** skill themed with the **Phosphor** Appendix-A tokens; **Toast UI Editor** (npm/CDN) for `.md` editing with its chrome restyled to the tokens. Testing — the **Playwright + real-server + deterministic-PTY harness established by Plan 1** (no TDD, no unit tests; each task ends with one runnable E2E acceptance check).

**Execution:** Build module-by-module, no TDD, no unit tests; run the E2E Acceptance check at the end of each task.

---

## Interfaces consumed from Plan 1 (assumptions — do not build these here)

This plan consumes Plan 1's server foundation via spec interfaces only. Plan 1 has **not merged yet**, and the three sibling plans disagree on the exact module paths (see the discrepancy box). Reference the canonical names below; **if Plan 1 lands with a different name, rename at the call site only.** Where a task must run before Plan 1 merges, stub the named export in `lib/_stubs/` returning a trivially-correct value with a `TODO: replace with Plan 1` comment, and import the real path so the stub is transparent.

| # | Interface | Assumed shape (used verbatim below) |
|---|---|---|
| P1 | **Atomic-write helper** (invariant 12) | `lib/vault/atomic.js` exports `atomicWrite(absPath, contents)` (write `*.tmp`, then `fs.renameSync`; sync, throws) and `atomicWriteJSON(absPath, obj)`. |
| P2 | **Vault paths** | `lib/vault/paths.js` exports `VAULT_ROOT` (abs path; env `FLEET_VAULT_DIR`, default `~/.fleet/vault`) and `scopePath(scope)` mapping a `{ project, feature?, session? }` descriptor to an absolute folder under `VAULT_ROOT`. |
| P3 | **Manifest module** (invariant 12, derived/rebuildable) | `lib/vault/manifest.js` exports `getManifest()` → `{ notes, backlinks, artifacts, files }`, `writeManifest(m)` (atomic via P1), `rebuildManifest()` (re-derive from disk on startup), and `reindexScope(absScopePath)` (re-derive one subtree's file map + backlinks without a full rebuild). **This plan owns the `notes`/`backlinks` *slice semantics*** (the shapes below) and maintains them on every memory write; Plan 1 owns the module + the rebuild-from-disk mechanics. |
| P4 | **Session registry + broadcast** (invariant 1) | `server.js` keeps `sessions: Map<id, session>` and `broadcast(session, msg)` (sessionId-tagged). Plan 1 augments each `session` with vault-scope fields `{ project, feature, session: id, shareMemory, addedDirs[], transcriptId }`. |
| P5 | **`FLEET_*` env at PTY spawn** (Module 4) | Plan 1 extends `spawnSession`'s `env`: `FLEET_PROJECT`, `FLEET_FEATURE`, `FLEET_SESSION` (= the **registry UUID**), `FLEET_ARTIFACTS_DIR`, `FLEET_NOTIFY_URL` (= `http://127.0.0.1:<PORT>`). **Pinned:** `FLEET_SESSION` is the registry key `sessions.get(id)` uses, and the scope folder segment `sessions/<id>/` is the same string. The MCP/hooks read `FLEET_SESSION`/`FLEET_NOTIFY_URL` to identify themselves. If Plan 1 names session folders by anything other than the registry UUID, that breaks `recall`/`remember` path derivation — flag it. |
| P6 | **Frontend shell** (Module 1) | Plan 1's React app (rooted at `web/src/`, Vite) renders the tabbed panel (fixed order `Artifacts · Notes · Diff · Cost · Files · Memory`) and the global views. This plan fills the **Memory tab** via a slot `<MemoryTab session={session} />` and the **Vault browser** global view via `<VaultPage />`, both in `web/src/`. |
| P7 | **Frontend data/WS plumbing** | Plan 1 exposes `useFleetSocket()` with `onMessage(type, handler)` (this plan adds a `memory` case) and a vault file route `GET /api/vault/*` + `PUT/DELETE` (**this plan owns `GET/PUT/DELETE /api/vault/*`** — see Task 9; this plan's Vault editor + Memory-tab edit read/write through it). |
| P8 | **Phosphor Tailwind theme** (Appendix A) | Tailwind theme generated from Appendix-A tokens (`bg-0/1/2`, `text-1/2/3`, `border-1/2`, `accent`, `accent-text`, `ok/warn/err`, `font-mono`, `radius-sm/md`, `gap`). Used as Tailwind classes in the UI tasks. |
| P9 | **`settings.json` hook registration shell** | Plan 1 ships the Fleet `.claude/settings.json`. **Conflict (flagged):** Plan 3 (line 775) assumes *Plan 1* owns hook registration, but this plan's mandate owns the four hook **scripts + their wiring**. Resolution: this plan writes the scripts and the canonical `hooks` blocks; Plan 3/Plan 5 **append** their `PostToolUse` matchers to the block this plan defines (never duplicate the block). |

### Cross-plan module-name discrepancy (flagged — reconcile when Plan 1 lands)

The three existing sibling plans reference Plan 1's foundation under three different paths. This plan adopts **Plan 4's `lib/vault/*` namespace as canonical** (richest set; Plan 4 is this plan's heaviest counterparty). Aliases to collapse at Plan-1 merge time:

| Canonical (this plan) | Plan 3 alias | Plan 5 alias |
|---|---|---|
| `lib/vault/atomic.js` · `atomicWrite` | `lib/atomic.js` · `atomicWrite` | — |
| `lib/vault/paths.js` · `VAULT_ROOT`, `scopePath` | `lib/vault.js` · `vaultRoot()` | `lib/vault-path.js` · `vaultRoot()` |
| `lib/vault/manifest.js` · `getManifest/writeManifest/rebuildManifest/reindexScope` | `lib/manifest.js` · `readManifest/writeManifest` | `lib/vault-path.js` · `manifest()` |

---

## Interfaces PRODUCED by this plan (for sibling plans to consume)

**For Plan 1 (Server foundation):**
- `lib/vault/context.js` exporting `buildSessionStartContext(session)` — assembles the SessionStart context block (Task 5). **Plan 1's `POST /api/sessions/:id/transcript` handler calls it** and returns the assembled block in its response; this plan does **not** build that transcript handler.

**For Plan 4 (Ops):**
- `POST /api/memory` — writes a new atomic note + rebuilds the **session** digest. (Body/response pinned in Contracts.) Plan 4's semantic skills call this for new prose; Plan 4 mechanical ops do **not** write notes.
- The **session-level digest writer** (server, mechanical, free) — lives inside the `POST /api/memory` handler, debounced. Owned here.
- `lib/vault/policy.js` exporting `CONSOLIDATE_THRESHOLD_N` (configurable consolidation threshold) and the `memory/_archive/` convention constant `ARCHIVE_DIRNAME`. Plan 4's `fleet-consolidate` **runs** the policy; this plan **defines** the constant + convention only.
- `lib/vault/digest.js` exporting `writeDigest(absScopePath, text)` — the **atomic, server-only** writer of any `digest.md` (stamps `as of <time> · N notes`). Plan 4 calls it under **Plan 4's** one-per-scope lock when writing feature/project/preferences digests. This plan does **not** build that lock.
- `lib/vault/digest.js` also exporting `rebuildSessionDigest(absScopeDir)` — takes an **absolute scope directory path** and rebuilds that scope's `digest.md` mechanically. Plan 4 calls `rebuildSessionDigest(sessionScopeDir)` after a conflict resolve so the digest re-reflects the (post-supersede) notes.
- The `supersedes`/`superseded-by` frontmatter **convention** is consumed on the `remember` write path here (the write may carry `supersedes`); Plan 4 owns conflict *detection*, `GET /api/conflicts`, and the `superseded-by` annotation-on-resolve.

**For Plan 5 (Graph & dashboard):**
- `manifest.notes` (path → `{ title, scope, project, feature, session, superseded, supersededBy }`) and `manifest.backlinks` (path → `{ links: string[], backlinks: string[] }`) — the **live-fallback graph data source**, maintained on every memory write here.
- The **vault root accessor** and **manifest accessor** (`lib/vault/paths.js` `VAULT_ROOT`; `lib/vault/manifest.js` `getManifest`).
- `GET/POST /api/preferences/proposed` — this plan owns the write/promote side; Plan 5 renders the list + approve/dismiss.
- The committed **`vault/.graphifyignore` template** (Plan 5's `rebuild-graph` op only *ensures* it exists at runtime — this plan owns the committed file).

---

## Contracts (verbatim — every wire shape, path, env, and tool signature)

### Vault directory layout (spec §4, copied verbatim; `VAULT_ROOT` = `~/.fleet/vault` default)

```
vault/
  .graphifyignore                      excludes scaffolding from the graph
  preferences/   <notes>.md · digest.md · proposed/
  projects/<project>/
    project.index.html · digest.md · notes.md · memory/<notes>.md
    features/<feature>/
      feature.index.html · digest.md · notes.md · memory/<notes>.md
      sessions/<session>/
        meta.json   { id, name, name_source, tags, status, cost, cwd,
                      transcriptId, added_dirs[], shareMemory, createdAt }
        notes.md · memory/<notes>.md
        artifacts/<slug>/index.html
  manifest.json                        DERIVED index — rebuildable from disk
```

### Atomic-note frontmatter (spec §4, verbatim field set)

```
frontmatter: title, summary, created-by, feature, project, created, links[], tags[]
```
Plus the optional convention field `supersedes` (a note path or note id this note supersedes) when the writer passes it. The server adds `id` (the unique note id) so the manifest can key on it.

### `.graphifyignore` (committed at `vault/.graphifyignore` — verbatim lines, spec §4/§Module 5)

```
digest.md
notes.md
*.index.html
index.html
manifest.json
meta.json
artifacts/
_archive/
```

### `scope` keyword (LOCKED — the marquee contract)

`scope` is a **level keyword**, never a path or descriptor: one of `"session" | "feature" | "project"` (and `"preferences"` only for `propose_preference`). The caller's identity is the in-PTY `FLEET_SESSION` env; the server looks up that session in the registry (P4), reads its `{ project, feature, session }` scope fields, and derives the target `memory/` folder via `scopePath()` (P2). The server **never trusts a client-supplied absolute path** (invariant 5).

### Fleet MCP tool signatures (spec §Module 4 / §10, verbatim names)

```
remember(scope, text)              // scope ∈ session|feature|project; canonical capture
recall(scope, query)               // scope ∈ session|feature|project; bounded backlink read
propose_preference(text)           // writes preferences/proposed/<id>.md
list_siblings()                    // sessions sharing this session's feature/project
```
All four read `FLEET_SESSION` + `FLEET_NOTIFY_URL` from env and curl the localhost REST below. The MCP carries no logic beyond arg-passing (invariant 8: no API key, no `claude -p`).

### REST — local bus (`127.0.0.1` only) and read endpoints (this plan)

```
POST /api/memory
  body: { sessionId, scope: "session"|"feature"|"project",
          text, title?, tags?, supersedes?, createdBy? }
  -> server: lookup session; derive scopePath; write NEW atomic note
     <scopePath>/memory/<id>.md with frontmatter (title/summary truncated from
     text unless title given); reindexScope; rebuild SESSION digest (debounced);
     broadcast {type:'memory', sessionId, scope, notePath}
  resp 200: { ok:true, notePath, scope, sessionDigestRebuilt:true }
        404 { error } unknown sessionId · 400 { error } bad scope / missing text

GET /api/memory/:scope?sessionId=<id>&query=<q>&depth=<n>&limit=<n>   // recall()
  -> server: derive scopePath from session + :scope; bounded keyword +
     [[link]]/backlink traversal via manifest.backlinks (default depth=1, limit=20).
     query OPTIONAL — omitted ⇒ plain newest-first list of the scope's notes
     (the Memory tab's "N notes ▸" expansion path).
  resp 200: { scope, notes: [ { path, title, summary, snippet, score,
                                superseded } ], truncated:bool }

GET/POST /api/preferences/proposed
  POST body: { sessionId, text }   -> writes preferences/proposed/<id>.md
  GET resp:  { proposed: [ { id, path, text, created } ] }
  // approve/dismiss promotion endpoints are reachable via the same family;
  // approve -> server promotes to preferences/<id>.md + (Plan 4) digest redraw.

POST /api/sessions/:id/status      // Stop/Notification hooks // Plan 1 builds; this plan's hooks call
  body: { status: "active"|"idle"|"needs-you"|"exited", source? }
POST /api/sessions/:id/transcript  // SessionStart hook reconcile (invariant 2) // Plan 1 builds (calls this plan's buildSessionStartContext); this plan's hook calls
  body: { transcriptId, source: "startup"|"clear"|"resume"|"compact" }
GET  /api/sessions/:id/siblings    // list_siblings(): same feature, then same project // THIS PLAN builds (Task 7)
  resp 200: { feature: [ {id,name,status} ], project: [ {id,name,status} ] }
```

### WS server→client message (this plan adds)

```
{ type: 'memory', sessionId, scope, notePath }   // a note was written / digest rebuilt
```
(Plan 1 owns the socket; `tree`/`status`/`renamed`/`cost` are other plans'.)

### `manifest.notes` / `manifest.backlinks` slice (PRODUCED for Plan 5 — verbatim shapes)

```jsonc
manifest.notes = {
  "projects/p/features/f/sessions/s/memory/<id>.md": {
    "title": "…", "scope": "session", "project": "p", "feature": "f",
    "session": "s", "superseded": false, "supersededBy": null
  }
}
manifest.backlinks = {
  "projects/p/.../memory/<id>.md": { "links": ["projects/p/.../memory/<id2>.md"],
                                     "backlinks": [] }
}
```
Keys are vault-root-relative POSIX paths. `links` = the `[[link]]` targets resolved from the note body; `backlinks` = reverse index.

### SessionStart injected context block (assembled by `GET`/the hook, verbatim structure)

```
# Fleet memory
You have remember(scope,text) and recall(scope,query). As you work, capture
non-obvious decisions, gotchas, and durable facts with remember, choosing the
scope (session / feature / project) by how broadly the fact applies.

Precedence: session > feature > project > preferences.

## preferences  (as of <time> · N notes)
<digest text or omitted if absent>
## project: <name>  (as of <time> · N notes)
<digest text or omitted if absent>
## feature: <name>  (as of <time> · N notes)
<digest text or omitted if absent>
## session  (as of <time> · N notes)
<digest text or omitted if absent>
[## shared: <other-project>  (as of <time> · N notes)   // only if shareMemory ON and added dir is tracked]
```

### `FLEET_*` env (consumed; P5)

`FLEET_PROJECT` · `FLEET_FEATURE` · `FLEET_SESSION` (registry UUID) · `FLEET_ARTIFACTS_DIR` · `FLEET_NOTIFY_URL` (`http://127.0.0.1:<PORT>`).

### Consolidation policy (DEFINED here; Plan 4 RUNS it)

`CONSOLIDATE_THRESHOLD_N` (default 40, configurable) — when a single scope's live `memory/` exceeds N notes, a `fleet-consolidate` op (Plan 4) merges/dedupes and **archives originals to `memory/_archive/` — never deletes** (invariant 9). `ARCHIVE_DIRNAME = "_archive"`. `_archive/` is excluded from `recall` traversal and from the graph (`.graphifyignore`).

---

## Tasks (build order)

> The E2E harness is **Plan 1's Playwright + real-server + deterministic-PTY harness** (referenced throughout). For memory tasks, "Fleet MCP / REST round-trip" means: hit the REST endpoint (directly or via a deterministic-PTY agent that calls the MCP), then assert on the vault filesystem and broadcast. SessionStart injection is exercised via a **fixture transcript**. UI is exercised via Playwright against the real server. If Plan 1 hasn't merged, run tasks against a thin harness boot that mounts this plan's routers on the MVP `server.js` + the `lib/_stubs/`.

---

### Task 1 — Vault layout helpers, policy constants, committed `.graphifyignore`

**Files:**
- Create `vault/.graphifyignore` (committed template — the eight verbatim lines in Contracts).
- Create `lib/vault/policy.js` — export `CONSOLIDATE_THRESHOLD_N` (default 40, override `FLEET_CONSOLIDATE_N`), `ARCHIVE_DIRNAME = "_archive"`, and `GRAPHIFYIGNORE_LINES` (the verbatim array).
- Create `lib/vault/layout.js` — pure path/derivation helpers over `scopePath()` (P2): `memoryDir(scope, sessionDesc)`, `digestPath(scope, sessionDesc)`, `notesFile(scope, sessionDesc)`, `proposedDir()`. No I/O beyond path joins; consumes `VAULT_ROOT` + `scopePath` from P2 (stub if Plan 1 absent).
- Create `lib/vault/graphifyignore.js` — `ensureGraphifyignore(vaultRoot)`: if `vault/.graphifyignore` absent at the root, write `GRAPHIFYIGNORE_LINES.join('\n')+'\n'` (idempotent; never overwrite an existing one). This is the same backstop Plan 5's op calls — export it so Plan 5 imports rather than reimplements.

**Build:** Boundaries only — these are deterministic derivations + constants. `layout.js` must agree byte-for-byte with the §4 tree and with P5's `FLEET_ARTIFACTS_DIR` derivation (so a session's `memory/` sits beside its `artifacts/`). Confirm the committed `.graphifyignore` text **exactly matches** what graphify reads: graphify's `detect_incremental` is asserted by the spec (§Module 5) to honor a `.graphifyignore`; this is a §13 verify-before-building assumption with a backstop (Plan 5's live-fallback graph). Do **not** block on it here — ship the file with the spec's verbatim globs.

**E2E Acceptance:**
Run `node -e "const p=require('./lib/vault/policy'); const g=require('./lib/vault/graphifyignore'); const fs=require('fs'),os=require('os'),path=require('path'); const d=fs.mkdtempSync(path.join(os.tmpdir(),'vault-')); g.ensureGraphifyignore(d); console.log(fs.readFileSync(path.join(d,'.graphifyignore'),'utf8')); console.log('N='+p.CONSOLIDATE_THRESHOLD_N, p.ARCHIVE_DIRNAME);"`
Expected: the eight ignore lines print in order (`digest.md` … `_archive/`), then `N=40 _archive`. Re-running `ensureGraphifyignore` on a dir with a custom `.graphifyignore` leaves it untouched (add a second assert). The committed `vault/.graphifyignore` is identical to the printed output.

---

### Task 2 — `POST /api/memory`: atomic note write + manifest slice + session-digest rebuild

**Files:**
- Create `lib/vault/digest.js` — `writeDigest(absScopePath, text)` (atomic via P1; prepends/stamps `as of <ISO time> · N notes` header, N = note count in that scope's `memory/`) **and** `rebuildSessionDigest(absScopeDir)` — **signature takes an ABSOLUTE scope directory path** (not a descriptor), so Plan 4 can call `rebuildSessionDigest(sessionScopeDir)` after a conflict resolve. Mechanical: read that scope's `memory/*.md` frontmatter, concatenate `title` + `summary` per note, then `writeDigest`. **It MUST EXCLUDE any note whose frontmatter carries a `superseded-by` field** when concatenating the digest (a superseded note never appears in the digest). `digest.md` is written **only** via `writeDigest` (never directly). `writeDigest` is the **server-only** digest writer Plan 4 also calls.
- Create `lib/vault/notes.js` — `frontmatterFromText(text, {title?, tags?, supersedes?, createdBy?, scopeDesc})` (title/summary = truncation of `text`, no LLM); `noteId()` (collision-free unique id, e.g. timestamp+rand); `writeNote(scopeDesc, fields)` → returns `{ notePath, id }` (atomic via P1, into `<scope>/memory/<id>.md`). **Emit the spec-verbatim frontmatter keys** — `created-by` (hyphen, not `createdBy`), `links` (mirror of the `[[link]]` targets parsed from the body; invariant 12 makes the body links authoritative, the frontmatter `links[]` is the convenience mirror), `tags` — even though the JS args use camelCase.
- Create `lib/vault/memory-router.js` — Express router mounting `POST /api/memory`. Wire into `server.js`.

**Build:** Handler flow (lean — full code only for the subtle ordering):
1. Validate `sessionId` (404 if `!sessions.get(id)`), `scope ∈ {session,feature,project}`, non-empty `text` (400 otherwise).
2. Build `scopeDesc` from the **looked-up session's** `{project, feature, session}` (invariant 5 — ignore any client path).
3. `writeNote(scopeDesc, frontmatterFromText(...))` → brand-new file (invariant 5: distinct files, never an in-place edit, so concurrent saves can't collide).
4. `reindexScope(memoryDir(scope, scopeDesc))` (P3) — re-derive the `notes`/`backlinks` manifest slice for this subtree; this is where the slice shapes in Contracts are populated (set `superseded:false`, `supersededBy:null`; if `supersedes` was passed, record the convention field on the new note's frontmatter only — **do not** flip the target's `superseded` here; that flip is Plan 4's resolve mechanic).
5. **Debounced session-digest rebuild:** schedule `rebuildSessionDigest(<absolute session scope dir>)` (resolve the session scope dir via `scopePath()`/`memoryDir`'s parent — the function takes an **absolute scope directory path**, not a descriptor) on a per-session debounce timer (event-loop serialized — invariant 5; this is *not* Plan 4's scope lock). The rebuild **excludes any note carrying a `superseded-by` frontmatter field**. The digest is always the **session** level regardless of the note's scope, *and* if the note scope is feature/project the session digest still reflects only session notes — feature/project digests are Plan 4's generator (omit gracefully).
6. `broadcast(session, {type:'memory', sessionId, scope, notePath})`; respond `200 {ok,notePath,scope,sessionDigestRebuilt:true}`.

**E2E Acceptance:**
With the real server + a deterministic PTY session registered, `curl -s -XPOST $URL/api/memory -H 'Content-Type: application/json' -d '{"sessionId":"<id>","scope":"session","text":"Auth tokens rotate every 15m; cache the refresh."}'`.
Expected: response `{ok:true,notePath:"…/sessions/<id>/memory/<gen>.md",scope:"session",sessionDigestRebuilt:true}`; the atomic note file exists on disk with frontmatter (`title`/`summary` derived, `created`, `scope`, `project`, `feature`); the session's `digest.md` exists and contains the note's title+summary with an `as of … · 1 notes` stamp; `manifest.json` `notes[notePath]` has the slice shape; a `memory` WS frame arrived. A second POST with a 400 (`scope:"galaxy"`) is rejected and writes nothing.

---

### Task 3 — `GET /api/memory/:scope` (recall): bounded backlink-index traversal

**Files:**
- Create `lib/vault/recall.js` — `recall(scopeDesc, query, {depth=1, limit=20})`: seed = notes in `<scope>/memory/` whose `title`/`summary`/body match `query` (case-insensitive keyword); **an empty/absent `query` lists the scope's notes (newest first)** — this is the plain-list mode the Memory tab's `N notes ▸` expansion uses, distinct from keyword recall; expand along `manifest.backlinks` up to `depth`; rank by keyword score; cap at `limit`; **skip `_archive/`**; mark `superseded` from the manifest slice. Returns `{ notes, truncated }`.
- Extend `lib/vault/memory-router.js` with `GET /api/memory/:scope`.

**Build:** `recall` is the **live source of truth** (invariant 7) — it reads the vault subtree through the manifest backlink index, **not** an unbounded fs walk and **not** the graph. Bound both depth and result count (Contracts defaults). Snippet = the matched line ±1. Derive `scopeDesc` from the session + `:scope` exactly as Task 2 (invariant 5).

**E2E Acceptance:**
After Task 2's note exists, write a second note that contains `[[<first-note-id>]]`, then `curl -s "$URL/api/memory/session?sessionId=<id>&query=tokens"`.
Expected: `notes[]` includes the first note (keyword hit) and, at `depth=1`, the second note via the `[[link]]` backlink edge; results are scope-bounded (a note written to a *different* session does not appear); `truncated` is `false` for ≤20 results. A note moved to `memory/_archive/` is **excluded** from the result.

---

### Task 4 — Preferences proposal: `GET/POST /api/preferences/proposed` (+ promote)

**Files:**
- Extend `lib/vault/memory-router.js`: `POST /api/preferences/proposed` (writes `preferences/proposed/<id>.md`), `GET /api/preferences/proposed` (lists), and a promote action `POST /api/preferences/proposed/:id/approve` (server moves the file to `preferences/<id>.md` atomically + reindex) and `:id/dismiss` (moves to `preferences/proposed/_dismissed/` — never hard-delete, invariant 9).

**Build:** `propose_preference(text)` (MCP, Task 8) → this `POST`. Approval **promotes mechanically** (file move + reindex) — the preferences *digest* redraw is Plan 4's `fleet-summarize` (omit gracefully if absent). This plan owns the write/promote side; Plan 5 renders the inbox + approve/dismiss buttons.

**E2E Acceptance:**
`curl -XPOST $URL/api/preferences/proposed -d '{"sessionId":"<id>","text":"Prefer pnpm over npm."}'`; then `GET /api/preferences/proposed` returns it; then `POST …/:id/approve` → the file now lives at `preferences/<id>.md`, `proposed/` no longer lists it, and `manifest.notes` registers the promoted note at preferences scope.

---

### Task 5 — SessionStart context injection (standing instruction + four digests + gating)

**Files:**
- Create `lib/vault/context.js` — **clearly export** `buildSessionStartContext(session)`: assemble the verbatim block in Contracts — the standing capture instruction, the precedence preamble, and up to four digests read broad→specific (preferences → project → feature → session), each with its `as of … · N notes` freshness stamp read from the digest file header (or recomputed). **A missing digest file → its layer is omitted entirely** (the feature/project generator is Plan 4; gracefully handle absence). **Cross-project gating:** if `session.shareMemory` is ON and an entry in `session.addedDirs` resolves to a tracked project (path-keyed, P2), append that project's digest under a `## shared:` heading; otherwise inject nothing cross-project.
- This plan **exports** `buildSessionStartContext` only; it does **not** build the transcript handler. **Plan 1's `POST /api/sessions/:id/transcript` handler calls `buildSessionStartContext(session)`** and returns the assembled block in its response (the response-piggyback that keeps the `SessionStart` hook to one round-trip).

**Build:** This is pure assembly over existing `digest.md` files — no LLM, no generation. Stamp freshness from the file. The block is emitted to the agent via the hook's `additionalContext` mechanism (Task 6 wires it).

**E2E Acceptance:**
Fixture: a vault with a `preferences/digest.md` and a `sessions/<id>/digest.md` but **no** feature/project digest. Call `buildSessionStartContext(<session>)` (or the context route).
Expected: output contains the standing instruction, the precedence preamble, the `## preferences` and `## session` layers **with freshness stamps**, and **omits** `## project`/`## feature` (no error). With a second fixture where `shareMemory:true` and an `addedDirs` entry maps to a tracked project that has a `digest.md`, a `## shared: <name>` layer is appended; with `shareMemory:false` it is not.

---

### Task 6 — The four hooks (bash → curl) + `settings.json` wiring

**Files:**
- Create `hooks/session-start.sh` — register/reconcile the session: read `FLEET_SESSION`, `CLAUDE`-provided `source` + `transcript_path`; `curl POST /api/sessions/$FLEET_SESSION/transcript` with `{transcriptId, source}` (invariant 2 reconcile); emit the returned context block as `additionalContext`. Does **not** set env (P5; a hook can't).
- Create `hooks/notification.sh` — needs-you: `curl POST /api/sessions/$FLEET_SESSION/status {status:"needs-you"}`. Matcher TBD (§13) — leave the matcher conservative; the server's PTY-cadence backstop is the safety net (out of this plan's scope to *build* the backstop; just don't depend on the matcher being perfect).
- Create `hooks/stop.sh` — **thin:** `curl POST /api/sessions/$FLEET_SESSION/status {status:"idle"}`. The cost recompute + naming heuristic the spec lists for `Stop` are **server-side** reactions to this status ping, but neither is built by this plan: the **cost** price-table is Plan 5, and **naming (incl. the first-`Stop` heuristic and `lib/vault/naming.js`) is owned by Plan 1**. This plan owns only `buildSessionStartContext(session)` (SessionStart context assembly, Task 5) and `GET /api/sessions/:id/siblings` (Task 7). **`Stop` does NO digest work** (spec §Module 4).
- Create `hooks/post-tool-use.sh` — backup signals: this plan's slice is the add-dir sync ping; the artifact/diff matchers are Plan 3/Plan 5 and **append** to the same `PostToolUse` block.
- Create/extend `.claude/settings.json` `hooks` blocks wiring the four scripts (canonical block; siblings append).

**Build:** Bash scripts curl localhost only (invariant 11, security §12). Keep each script a few lines. The `settings.json` wiring is the canonical `hooks.SessionStart/Notification/Stop/PostToolUse` block (P9 conflict resolution: this plan owns it; Plan 3/5 append matchers).

**E2E Acceptance:**
Drive a deterministic PTY whose fixture transcript triggers a `SessionStart(source:startup)`: assert the server received `POST /api/sessions/:id/transcript` with the right `transcriptId`/`source`, and that the agent's context window contains the injected block (assert via the deterministic agent echoing `additionalContext`, or via the server log of the assembled context). Trigger a `Stop`: assert `POST …/status {status:"idle"}` arrived and **no** `digest.md` was rewritten by the Stop path (mtime unchanged).

---

### Task 7 — `GET /api/sessions/:id/siblings`

**Files:**
- Create `lib/vault/session-bus-router.js` — `GET /api/sessions/:id/siblings` only (Contracts shape: same-feature then same-project sessions from the registry). **This plan does NOT build `POST /api/sessions/:id/status` or `POST /api/sessions/:id/transcript`** — Plan 1 owns both handlers (and the transcript handler calls this plan's `buildSessionStartContext`, Task 5). **This plan does NOT build `lib/vault/naming.js` or any first-`Stop` auto-naming** — naming (the heuristic + `lib/vault/naming.js`) is owned by Plan 1.
- Wire the router into `server.js`.

**Build:** `siblings` reads the registry (P4) — same feature first, then rest of project. The hooks (Task 6) and the SessionStart context-piggyback legitimately *call* Plan 1's `status`/`transcript` handlers; this plan just never *builds* them.

**E2E Acceptance:**
Register two sessions under the same feature + one under a different feature of the same project. `curl $URL/api/sessions/<id1>/siblings` → `feature[]` lists id2 (not id1 itself), `project[]` lists the third. A session id not in the registry → `404`.

---

### Task 8 — Fleet MCP server (`remember`/`recall`/`propose_preference`/`list_siblings`) + `/remember` command

**Files:**
- Create `mcp/fleet-mcp.js` — a stdio MCP server exposing the four tools (verbatim signatures in Contracts). Each tool reads `FLEET_SESSION` + `FLEET_NOTIFY_URL` from env and `fetch`es the matching REST endpoint; it carries **no logic** beyond mapping args → request (invariant 8 — no API key, no `claude -p`). `remember(scope,text)` → `POST /api/memory`; `recall(scope,query)` → `GET /api/memory/:scope`; `propose_preference(text)` → `POST /api/preferences/proposed`; `list_siblings()` → `GET /api/sessions/:id/siblings`.
- Register the MCP in the Fleet `.claude/settings.json`/`.mcp.json` (so spawned PTYs see it).
- Create `commands/remember.md` — the `/remember [scope?] [note?]` slash command: instructs the agent to capture the salient fact from the recent exchange (or the provided note) into memory at the appropriate scope(s) — **session by default, promoted to feature/project when broader** — calling `remember` once per relevant scope; an explicit scope hint forces the level (spec §Module 2 verbatim behavior). (`/rename` is Plan 1's `commands/rename.md` — do not build it here.)

**Build:** The MCP is the thin facade (invariant 11). The `/remember` command body is prose that drives the agent to call the `remember` MCP tool — not server code.

**E2E Acceptance:**
With a deterministic PTY running `/remember "DB migrations must run before deploy"` (no scope hint): assert exactly one `remember`→`POST /api/memory` round-trip at `scope:"session"`, the atomic note appears, and the session `digest.md` is rebuilt. Run `/remember project "We standardized on UTC everywhere"`: assert the note lands at **project** scope. Drive a `recall("session","migrations")` via the MCP and assert the first note is returned in the scoped result.

---

### Task 9 — Vault file routes: `GET/PUT/DELETE /api/vault/*`

**Files:**
- Create `lib/vault/files-router.js` — Express router mounting `GET /api/vault/*`, `PUT /api/vault/*`, `DELETE /api/vault/*`, all rooted at `VAULT_ROOT` (P2). Wire into `server.js`. These are the routes the Vault editor (Task 11) and the Memory-tab digest edit (Task 10) read/write through (spec §7 enumerates them; nobody else builds them).

**Build (wire shapes — not in Contracts above, pinned here):**
- The `*` is a vault-root-relative POSIX path. **Resolve it against `VAULT_ROOT` and reject anything that escapes** — normalize the joined path and assert it stays inside `VAULT_ROOT` (path-traversal protection: `../`, absolute paths, and symlink escapes all `403`). This is the invariant-5 "never trust a client path" rule applied to the file API.
- `GET /api/vault/*`: if the target is a file, return its contents (`{ path, content }` for text; the `.html`/binary case may stream raw); if a directory, return a listing `{ path, entries: [{ name, type:"file"|"dir" }] }` for the tree. `404` if absent.
- `PUT /api/vault/*`: body `{ content }`; write/overwrite the file **via the atomic writer (`atomicWrite`, P1)** — temp+rename, never a partial write. Create parent dirs as needed. `200 { ok:true, path }`.
- `DELETE /api/vault/*`: remove the file. `200 { ok:true, path }`; `404` if absent.

**E2E Acceptance:**
With the real server and a fixture vault under `VAULT_ROOT` containing `preferences/note.md`:
- `curl -s "$URL/api/vault/preferences/note.md"` → returns the file content.
- `curl -s -XPUT "$URL/api/vault/preferences/note.md" -H 'Content-Type: application/json' -d '{"content":"# edited"}'` → `200`; the file on disk now reads `# edited` (assert it was written via the atomic temp+rename path — no `.tmp` left behind).
- `curl -s -XDELETE "$URL/api/vault/preferences/note.md"` → `200`; a subsequent `GET` → `404`.
- **Path-traversal rejected:** `curl -s -o /dev/null -w '%{http_code}' "$URL/api/vault/%2e%2e%2f%2e%2e%2fetc%2fpasswd"` (URL-encoded `../../etc/passwd` so the `..` survives client-side normalization and actually reaches the handler — a bare `curl ".../../etc/passwd"` is collapsed by curl before sending and never tests the guard; pass `--path-as-is` if you must use a literal `..`), and the equivalent `PUT`, → `403`, and nothing is read/written outside `VAULT_ROOT`.

---

### Task 10 — Memory tab (per session): four stacked freshness-stamped layers

**Files:**
- Create `web/src/components/MemoryTab.jsx` (+ any small subcomponents) — fills Plan 1's `<MemoryTab session={session} />` slot (P6). **Built with the `frontend-design` skill**, Phosphor Appendix-A tokens (P8).

**Build (frontend-design + Phosphor):** Four layers stacked **broad→specific** (preferences → project → feature → session), each showing its `digest.md` text, **editable** (saves through the vault file route, P7), and **freshness-stamped** (`as of … · N notes`). Each layer has an `N notes ▸` disclosure that expands the scope's atomic notes (fetched via `GET /api/memory/:scope` or the vault route). Phosphor rules: mono type everywhere incl. labels; **comment-style section labels** (`# preferences`, `# session`); **no filled buttons** (1px border, accent border on hover); near-square radii (`radius-sm`); status colors from tokens. Live `memory` WS frames (P7 `onMessage('memory', …)`) re-fetch the affected layer. Define loading / empty / error states.

**E2E Acceptance (Playwright):**
Open a session's Memory tab. Assert four section headers render comment-style (`# …`), each digest shows a freshness stamp, and a layer with no notes shows the empty state (not a crash). Edit the session digest text, Save → reload → the edit persists (round-trips through the vault route). Expand `N notes ▸` → the atomic notes list appears. POST a new memory via REST mid-test → the session layer's note count increments without a manual reload (WS-driven).

---

### Task 11 — Vault browser/editor (▤) — Toast UI editor themed to Phosphor

**Files:**
- Create `web/src/pages/VaultPage.jsx` (+ Toast UI integration + a small CSS module restyling the editor chrome). Fills Plan 1's Vault global view (P6). **Built with the `frontend-design` skill**, Phosphor Appendix-A tokens (P8).

**Build (frontend-design + Phosphor):** A folder **tree** of the vault (via `GET /api/vault/*`, P7). Selecting a `.md` opens it in **Toast UI Editor** (toolbar, WYSIWYG ⇄ markdown, preview, **clickable `[[links]]`** that navigate the tree, Save/Delete through `PUT/DELETE /api/vault/*`). Selecting a `.html` shows an **iframe viewer** (the artifact's light editorial frame keeps its own style with a **2px border** per Appendix A — the only non-Phosphor surface). **Theme the Toast UI editor chrome to the tokens** (toolbar, mode tabs, borders, scrollbars → `bg-1/2`, `border-1/2`, `text-1/2/3`, `accent` on hover; mono font; near-square radii) — the editor must read as part of the Phosphor surface, not a default-blue widget. Define loading / empty / error states.

**E2E Acceptance (Playwright):**
Open the Vault page. Assert the tree lists `preferences/`, `projects/`, etc., and the editor chrome is Phosphor-themed (dark bg, mono font, no default Toast blue — assert computed styles on the toolbar). Open a `.md` note → edit → Save → the file on disk reflects the edit (assert via REST/fs) and a re-open shows it. Click a `[[link]]` in a note that targets another note → the tree/editor navigates to the target. Open an artifact `.html` → it renders in a 2px-bordered light iframe.

---

## Final notes

- **Scope boundary honored:** this plan does **not** build the feature/project/preferences **digest generator** or any consolidation/summarize **op** (Plan 4) — SessionStart injection omits absent feature/project digests gracefully (Task 5); it defines `CONSOLIDATE_THRESHOLD_N` + the `memory/_archive/` convention but Plan 4 runs the op. It also does **not** build `POST /api/sessions/:id/{status,transcript}`, `lib/vault/naming.js`, or the first-`Stop` auto-naming heuristic (all Plan 1) — it only **exports** `buildSessionStartContext` for Plan 1's transcript handler to call, and builds `GET /api/sessions/:id/siblings`. No artifacts/graph/ops-page work (Plans 3/4/5).
- **Verify-before-building (spec §13):** the committed `.graphifyignore` is shipped with the spec's verbatim globs on the assumption `detect_incremental` honors it; the backstop (Plan 5 live-fallback graph) covers a miss. `SessionStart` `source` values + transcript-id exposure are reconciled in **Plan 1's** transcript handler (which this plan's hook calls and whose response carries `buildSessionStartContext`), with the §13 `transcript_path` diff backstop.
