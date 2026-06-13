# Flat Vault · Migrator · Session Rehydration — Implementation Plan

> **⚠ MIGRATOR REMOVED (post-build decision, 2026-06-13).** The flat vault + rehydration shipped,
> but the one-time nested→flat **migrator was deleted** (`lib/vault/migrate.js` + `migrator.spec.js`
> gone; `migrateIfNeeded()` removed from `server/index.ts`). The product does a **fresh start with
> NO data migration** — boot just `rebuildWebIndex()`s the flat vault (empty → empty `web.json`); an
> existing pre-flat nested vault is ignored, never converted. Disregard **Task 6 (the migrator)**,
> the `vault.v1/` snapshot, and migrator tests 7/7b/7c/8 below — they are historical record. The
> flat layout, `web.json`/`rebuildWebIndex`, project registry, fid/pseg derivation, and §20
> rehydration (everything else here) remain live.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Testing:** e2e ONLY (Playwright + ws against `test/helpers/server.js`/`ws.js`, hermetic temp vault, `cat` CMD, recorded fixtures). NO TDD, NO unit tests — per CLAUDE.md and the build prompt.

**Goal:** Pivot the vault from scope-encoded-in-path to scope-as-data: a flat on-disk layout, `meta.json` carrying `project`/`feature` as fields (session) plus a new first-class feature entity, a derived rebuildable `web.json` index, a project registry, a one-time migrator from the nested vault, and boot-time rehydration of the session registry from `web.json` (dormant sessions, no 200-byte drop).

**Architecture:** `lib/vault/*` is rewritten so all scope is read from `meta.json` fields, never parsed from folder ancestors. `manifest.js` → `webindex.js` (`rebuildWebIndex()` walks the flat tree → `web.json`). `server/registry.ts` + `server/persisted.ts` rehydrate from `web.json` on boot. A gated migrator (`lib/vault/migrate.js`) converts an existing `schemaVersion`-less nested vault in place, keeping a `vault.v1/` snapshot. All structural writes stay atomic temp+rename; `web.json` is derived/rebuildable (disk is truth).

**Tech Stack:** Node + Express + ws + node-pty (server `server/*.ts` via `tsx`), plain-JSON persistence, `lib/vault/*.js` (CommonJS). Playwright + ws e2e.

---

## 0. SHARED CONTRACTS (defined here; Plans 2–4 reference this section)

These are the cross-plan interfaces. **Plans 2–4 must not restate or redefine them — they import/reference these.** If implementation reveals one is wrong, update it *here* and note it in `PROGRESS.md`.

### 0.1 Flat vault layout (spec §5)

```
vault/
  web.json                         DERIVED index (schemaVersion: 2) — rebuilt by scanning on boot
  .graphifyignore                  flat-layout ignore patterns
  vault.v1/                        one-time pre-migration snapshot (kept until verified; never read at runtime)
  features/<fid>/
    meta.json                      { id, name, slug, projects[], nextIndex, created }
    digest.md                      stamped `as of <ISO> · N notes`  (feature digest co-located with feature meta, per §5)
  sessions/<id>/
    meta.json                      session meta (§0.3)
    pending.md                     Plan 2 — undelivered memory deltas for this session (clear-on-read)
    artifacts/<slug>/<entry>       entry ∈ { index.html | *.md | *.json | *.svg | image }; + thumb.png (Plan 4)
  memory/
    feature/<fid>/<noteId>.md      + _archive/
    project/<pseg>/<noteId>.md     + _archive/  + digest.md (project digest heads its note dir)
  preferences/<noteId>.md          + proposed/  + _archive/  + digest.md (preferences digest heads its note dir)
  assets/                          shared project-agnostic assets
```

**Digest placement (decision, recorded):** §5 draws the *feature* digest at `features/<fid>/digest.md` (co-located with feature meta). The flat layout has no `projects/<pseg>/` folder, so the **project** digest heads its note dir at `memory/project/<pseg>/digest.md`, and the **preferences** digest at `preferences/digest.md`. This asymmetry is a faithful read of §5 (feature is a first-class entity with its own folder; project/preferences are memory-only scopes).

### 0.2 Feature meta — `features/<fid>/meta.json`

```jsonc
{
  "id": "auth-revamp",          // === fid (slug-derived stable id; §0.4)
  "name": "Auth revamp",        // editable display label
  "slug": "auth-revamp",        // URL/link-stable; manual rename never changes this
  "projects": ["web", "api"],   // set of pseg this feature touches (derived from sessions + pins; §0.5)
  "nextIndex": 4,               // monotonic session counter — NEVER decremented (§6)
  "created": 1718200000000      // ms epoch
}
```

`projects[]` is auto-derived (union of the feature's live sessions' `project` pseg + each session's `added_dirs` mapped to tracked pseg) and **pinnable by hand** (a manual pin survives even with no session in that project). Store hand-pins as `pinnedProjects[]` (optional) so derivation can recompute `projects[]` = `unique(derived ∪ pinnedProjects)` on every rebuild without losing pins.

### 0.3 Session meta — `sessions/<id>/meta.json`

```jsonc
{
  "id": "f1e2…uuid",            // registry UUID — load-bearing (WS protocol, transcripts map, locks)
  "name": "auth-revamp-3",      // display name; default <feature-slug>-<n> (§6)
  "name_source": "default",     // "default" → "auto" (first Stop) → "manual" — KEPT (§0.6 seam)
  "slug": "auth-revamp-3",      // link-stable slug of the name at creation; manual rename keeps it
  "feature": "auth-revamp",     // fid — the session's single home feature
  "project": "web",             // pseg of the session's cwd (its primary repo)
  "cwd": "/home/u/code/web",    // absolute repo path
  "added_dirs": [],             // absolute extra dirs granted via add-dir (each tracked as a project)
  "tags": [],
  "status": "active",           // SessionStatus
  "cost": null,
  "transcriptId": null,         // absolute .jsonl path OR claude session UUID (resume key)
  "shareMemory": false,         // cross-project memory injection toggle
  "archived": false,            // soft-archive flag (inv 9 — never hard-deleted)
  "memCursor": {},              // Plan 2 — { "<scope-key>": "<lastEnqueuedNoteId>" } idempotency cursor
  "created": 1718200000000
}
```

**No path-derived fields.** `feature`/`project` are explicit. `name_source` is retained (see §0.6).

### 0.4 `fid` derivation (deterministic — migrator and live spawn MUST agree)

```
fid = slugify(featureName)
slugify(s) = s.toLowerCase()
              .normalize('NFKD').replace(/[^\w\s-]/g,'')   // strip accents/punct
              .trim().replace(/[\s_]+/g,'-').replace(/-+/g,'-')
              .replace(/^-|-$/g,'') || 'unfiled'
```

Collision: if `fid` already exists on disk for a **different** `name`, append `-2`, `-3`, … (first free). `"Unfiled"` → `unfiled` (the always-present catch-all feature). `fid` is stable once created (a later rename changes `name`, never `fid`/`slug`).

### 0.5 `pseg` derivation (project key)

```
pseg = sanitizeSeg(basename(repoAbsPath))
```

**`sanitizeSeg` keeps the EXISTING `lib/vault/paths.js` semantics verbatim** (it replaces `/` and `\` with `-`, collapses `..`, trims; falls back to `unknown`). Do **not** redefine it — the migrator must reproduce the same pseg the live nested path historically produced, so any divergence makes migrated and live psegs disagree. (Earlier drafts proposed stripping slashes to empty; that is rejected — use the current dash-replacement behaviour.)

Collision (two distinct absolute paths → same basename): the **first** path to register keeps the bare `pseg`; a later different path gets `pseg-<6hex of sha1(absPath)>`. `web.json.projects[pseg].path` records the absolute path, so the mapping is recoverable on rebuild. Carry forward the existing `projectSegment()` behaviour (basename-based) for continuity.

### 0.6 `web.json` schema (`schemaVersion: 2`)

```jsonc
{
  "schemaVersion": 2,
  "features": {                       // keyed by fid
    "<fid>": { "id","name","slug","projects":[],"nextIndex","created",
               "sessionIds":[],       // derived: live+dormant session ids homed here
               "status":"…" }         // derived rollup of its sessions (worst-of)
  },
  "sessions": {                       // keyed by id — the verbatim session meta (§0.3) + derived bits
    "<id>": { …sessionMeta, "running": false }   // running=false on a fresh disk scan (set true by live registry)
  },
  "projects": {                       // keyed by pseg — DERIVED from sessions + projects.json
    "<pseg>": { "pseg","path","name","featureIds":[],"sessionIds":[] }
  },
  "artifacts": {                      // keyed by "<sessionId>/<slug>"
    "<key>": { "key","session","slug","entry","type","title","path","created" }
    // Plan 1 populates: entry:'index.html', type:'html', + key/session/slug/title/path/created.
    // Plan 4 ADDS `thumb` ('thumb.png'|null) and broadens `type`/`entry` to md|json|svg|image.
  },
  "backlinks": { "<noteRel>": ["<targetRel>", …] },   // re-derived from [[links]]
  "notes":     { "<noteRel>": { "title","summary","scope","key","session","superseded","supersededBy","created" } }
}
```

`scope ∈ {feature,project,preferences}`; `key` = fid (feature), pseg (project), or `""` (preferences). `noteRel` is vault-root-relative (e.g. `memory/feature/auth-revamp/abc.md`). `rebuildWebIndex` defaults `superseded:false`/`supersededBy:null` for any note lacking the frontmatter (a plain note is never `undefined`).

### 0.6a `move` request contract (used by Plan 3)

`POST /api/sessions/:id/move { feature }` where **`feature` is an existing `fid`** (not a display name). The route **rejects an unknown fid (404)** rather than silently allocating — feature creation is an explicit `POST /api/features` first. The handler rewrites `meta.feature`, reindexes, and recomputes both features' `projects[]`/`sessionIds`; it does **not** move the session folder (see §1 decision). Plan 3's `moveSession(id, fid)` passes a fid accordingly.

### 0.7 Scope keys (locks + memory — used by Plans 2 & 4 ops)

A scope descriptor is `{ scope, key }` where `scope ∈ {feature,project,preferences,session,global}`. `scopeKey()` serializes:
`feature:<fid>` · `project:<pseg>` · `preferences` · `session:<id>` · `global`. Overlap is segment-wise (unchanged semantics from `lib/ops/locks.js`); `global` overlaps everything. The lock table and memory routing both consume `{scope,key}` — no path parsing.

### 0.8 Resolver API (`lib/vault/layout.js`, rewritten — the single source of flat paths)

```
VAULT_ROOT                         // $FLEET_VAULT_DIR or ~/.fleet/vault
featureDir(fid)                    // <root>/features/<fid>
sessionDir(id)                     // <root>/sessions/<id>
artifactsDir(id)                   // <root>/sessions/<id>/artifacts
artifactDir(id, slug)              // <root>/sessions/<id>/artifacts/<slug>
memoryDir(scope, key)              // feature→memory/feature/<fid>, project→memory/project/<pseg>, preferences→preferences
digestPath(scope, key)             // feature→features/<fid>/digest.md, project→memory/project/<pseg>/digest.md, preferences→preferences/digest.md
archiveDir(scope, key)             // <memoryDir>/_archive
pendingPath(id)                    // <root>/sessions/<id>/pending.md   (Plan 2)
proposedDir()                      // <root>/preferences/proposed
assetsDir()                        // <root>/assets
webJsonPath()                      // <root>/web.json
```

Every consumer (notes, digest, context, rollup, ops handlers, routes) calls these. **No module computes a vault path by string-joining segments itself.**

### 0.9 Phase green-gate & existing-suite transition (CROSS-PHASE — read before Phase 1)

The repo has **~41 existing e2e specs encoding the OLD model** (nested vault, `manifest.json`, project-first Phosphor UI). The build gate is "`npm run typecheck && npm run build && npm test` ALL GREEN; never advance on red." But Plans 1–2 change **server** shapes while the **frontend isn't rewritten until Plan 3** — so during Plans 1–2, `npm run build` rebuilds `public/` from the *unchanged* `web/`, running the **old project-first UI against the new flat-vault server**. Without a strategy, Plan 1 can never go green. Strategy (hybrid — write the exact file triage into the phase commit):

- **Add `npm run typecheck` (`tsc --noEmit` over `server/**/*.ts`, which already exists) to the gate.** The server runs under `tsx` (no typecheck) and `npm run build` is Vite/`web/`-only — a wrong `reindexScope`/`writeNote`/`{scope,key}` arg **compiles + boots clean** and only fails if an e2e path happens to hit it. `typecheck` catches the whole call-site-conversion class (§Task 2 Step 4) mechanically. **Per-phase gate = `npm run typecheck && npm run build && npm test`.**
- **Model-agnostic specs stay green throughout** (ws attach/output/exit/input/resize, terminal behavior, hooks bus): `mvp-contract`, `server-foundation`, `terminal-browser`, `terminal-clipboard`, `hooks`, etc. Don't touch them.
- **Backend specs that assert the OLD vault shape are REWRITTEN by the plan that changes them** (they test the changed behavior): e.g. `manifest-rebuild` → `web.json` rebuild, `persisted-sessions` → flat rehydration, `sessionstart-context`, `artifacts` (fixture), `graphifyignore`, `preferences-siblings`. Plan 1/2 update these to the flat model as part of their own test work.
- **Frontend browser specs that assert the OLD project-first UI** (`shell-layout`, `projects-nav`, `memory-ui` UI parts, `artifacts-ui`, `persisted-sessions-ui`, `command-palette`, `home-inbox`, `move-session`, `status-working`, `vault-*` UI, `diff-cost-ui`, `ops-ui`, `graph-ui`, …) are **`test.skip`-ped during Plans 1–2 with an explicit reason** (`'feature-first rewrite — restored in Plan 3'`). **A recorded skip is green; a silent break is red.** **Plan 3 owns rewriting/un-skipping every spec it skipped** (Plan 3's test list §12 supersedes them). List the exact skipped files in the Plan-1 commit + PROGRESS.md so Plan 3 has the worklist.
- **Migrator real-vault dry-run (irreversibility-adjacent):** the migrator auto-runs against the real `~/.fleet/vault` on first real boot and deletes the nested `projects/` tree at finalize (snapshot retained). Before the first real (non-test) boot in Phase 1, **dry-run `migrateVault` against a COPY of the real vault and eyeball the result** — real shapes (odd feature names, notes missing frontmatter, an artifact mid-write) may differ from fixtures. This is the one deliberate-by-hand step.

---

## 1. File structure

**Rewrite (`lib/vault/`):**
- `paths.js` — keep `VAULT_ROOT`, `sanitizeSeg`; **remove** nested `scopePath()`; add `slugify`, `pseg` helpers, `fid` allocator.
- `layout.js` — rewrite to the flat resolver API (§0.8). Drop `scopeDir/memoryDir/digestPath/notesFile` keyed by nested descriptor.
- `manifest.js` → **rename to `webindex.js`** — `rebuildWebIndex()` (flat walk → `web.json`), `getWebIndex()`, `writeWebIndex()`, `reindexScope({scope,key})`, `reindexSession(id)`. **Delete** `scopeOf(path-ancestor)`. Keep `ARTIFACT_RE` here but widen in Plan 4.
- `meta.js` — `readSessionMeta(id)`/`writeSessionMeta(id,meta)`, `defaultSessionMeta(...)` (§0.3); add `readFeatureMeta(fid)`/`writeFeatureMeta(fid,meta)`, `defaultFeatureMeta(...)` (§0.2), `allocateFid(name)`, `bumpNextIndex(fid)`.
- `notes.js` — `writeNote({scope,key},fields,body)` keyed by `{scope,key}` (no nested desc). `noteId()`, `readNote`, frontmatter helpers unchanged.
- `digest.js` — `writeDigest(scope,key,text)` + `rebuildScopeDigest(scope,key)` keyed by `{scope,key}` via `digestPath`.
- `context.js` — Plan 2 rewrites the body; here just make it compile against `{scope,key}` resolvers (three-layer in Plan 2).
- `rollup.js` (in `lib/artifacts/`) — Plan 4 rewrites; here make path resolution compile against flat layout (no nested parse) so the server boots.
- `policy.js`, `recall.js`, `graphifyignore.js`, `memory-router.js`, `session-bus-router.js`, `files-router.js` — adapt scope keying to `{scope,key}`; recall/files stay behaviorally same.

**Create:**
- `lib/vault/migrate.js` — `migrateIfNeeded()` (gated on `web.json.schemaVersion`), `migrateVault(oldRoot)`.

**Modify (`server/`):**
- `server/registry.ts` — spawn writes flat session meta + bumps `feature.nextIndex`; `scopeOfSession` returns `{feature,project}` fields; FLEET_* env uses fid/pseg/cwd.
- `server/persisted.ts` — rehydrate from `web.json` (replace `META_RE`/nested scan); **remove the 200-byte drop at `server/persisted.ts:16`** → emit dormant rows instead.
- `server/index.ts` — call `migrateIfNeeded()` then `rebuildWebIndex()` then rehydrate, before `listen`.
- `server/routes/features.ts` — `GET /api/features` reads `web.json.features` (per project filter via `projects[]`), `POST /api/features` allocates fid + writes feature meta.
- `server/routes/sessions.ts` — create/move/rename operate on scope-as-data; `move` updates `meta.feature` + relocates `sessions/<id>/` is **not needed** (session folder is id-keyed and flat — move only rewrites the `feature` field + reindexes; folder stays put). `duplicate`/`restart`/`resume` adapt.
- `server/routes/projects.ts` — `GET /api/projects` reads `web.json.projects` (+ `projects.json` overlay).
- `lib/projects.js` — `listFeatures(projectPath)` reads `web.json.features` filtered by pseg; keep `cwdFromTranscript`, `trackProject`.
- `lib/ops/handlers/move.js`, `merge.js`, `archive.js` — compute scope dirs via `{scope,key}` resolvers.
- `mcp/fleet-mcp.js` — scope enum unchanged here (Plan 2 drops `session`).

> **`move` simplification (decision):** because session folders are flat (`sessions/<id>/`, id-keyed), reassigning a session to another feature is a **field rewrite** (`meta.feature = newFid`) + reindex + `feature.projects[]` recompute on both features — **no folder move**. This is simpler and safer than the nested `move` (which relocated folders). The `rehome-memory` follow-up (Plan 2) still fixes `[[links]]`. Record this in the move handler.

---

## 2. Tasks

### Task 1: Flat resolvers + slug/fid/pseg helpers (`paths.js`, `layout.js`, `meta.js`)

**Files:** Modify `lib/vault/paths.js`, rewrite `lib/vault/layout.js`, extend `lib/vault/meta.js`.

- [ ] **Step 1 — `paths.js`:** keep `VAULT_ROOT`, `sanitizeSeg`. Add `slugify(name)` (§0.4) and `psegFor(absPath, taken)` (§0.5 — `taken` is the set/map of existing pseg→path so collisions suffix deterministically). Remove `scopePath`.
- [ ] **Step 2 — `layout.js`:** implement the §0.8 API exactly. Each resolver is a one-liner `path.join(VAULT_ROOT, …)`. Export all names in §0.8.
- [ ] **Step 3 — `meta.js`:** add `defaultSessionMeta({id,name,feature,project,cwd})` (§0.3, `name_source:'default'`, `memCursor:{}`, `archived:false`), `readSessionMeta(id)`/`writeSessionMeta(id,meta)` (atomic), `defaultFeatureMeta({name})` (§0.2), `readFeatureMeta(fid)`/`writeFeatureMeta(fid,meta)`, `allocateFid(name)` (slugify + on-disk collision walk), `bumpNextIndex(fid)` (read feature meta, return current `nextIndex`, write `nextIndex+1`, atomic). `bumpNextIndex` is the **only** writer of `nextIndex` and must be monotonic.
- [ ] **Step 4:** smoke from node REPL/`tsx`: `allocateFid('Auth Revamp') === 'auth-revamp'`; second call with a different name colliding → `auth-revamp-2`. (Covered by e2e via feature-create later — no standalone unit test.)

### Task 2: `web.json` derived index (`webindex.js`)

**Files:** Rename `lib/vault/manifest.js` → `lib/vault/webindex.js`; update all importers.

- [ ] **Step 1:** `rebuildWebIndex()`:
  1. Delete every stray `*.tmp` under VAULT_ROOT (inv 12). Skip `vault.v1/`.
  2. Walk `features/*/meta.json` → `features{}` (validate shape; skip malformed with a warn).
  3. Walk `sessions/*/meta.json` → `sessions{}` (set `running:false`). Skip `archived:true`? **No** — include archived in `sessions{}` with their flag (persisted-list filters later); a dormant archived session must still be reconstructable.
  4. Derive `projects{}`: for each session, map `project` pseg + `added_dirs` → pseg via `projects.json`/basename; union into `projects[pseg].sessionIds`/`featureIds`; set `path` from session `cwd`/added-dir, `name` from `projects.json`.
  5. Recompute each feature's `sessionIds` (sessions whose `feature===fid`), `projects[]` = `unique(derivedFromSessions ∪ pinnedProjects)`, and `status` rollup. Write back any drift to `features/<fid>/meta.json` atomically (server is sole structural writer).
  6. Walk `memory/**` + `preferences/*.md` (skip `_archive/`, `proposed/`, `digest.md`) → `notes{}` + `backlinks{}` (re-derive `[[links]]`; mark `superseded`/`supersededBy` from frontmatter).
  7. Walk `sessions/*/artifacts/*/<entry>` → `artifacts{}` (Plan 4 widens detection; here keep `index.html` only).
  8. Reconcile orphans: drop artifact/note entries whose backing file vanished.
  9. `writeWebIndex()` atomically; keep the result in memory as `current`.
- [ ] **Step 2:** `getWebIndex()` returns `current` (lazy `rebuildWebIndex()` if null). `reindexSession(id)` / `reindexScope({scope,key})` patch `current` in place + persist (mirror the old `reindexScope`). **Delete** `scopeOf(absPath)`.
- [ ] **Step 3:** keep `ARTIFACT_RE` exported (Plan 4 widens). Update every importer of `manifest.js` (`server/*`, `lib/artifacts/*`, `lib/conflicts.js`, ops handlers) to `webindex.js` + the new function names. Grep: `rg "vault/manifest|rebuildManifest|getManifest|writeManifest|scopeOf\b"`.
- [ ] **Step 4 — BREAKING signature changes (convert EVERY call site — `rg` first, then map each):** the live code is being re-keyed off `{scope,key}`; these are not pure renames, and **a wrong arg compiles clean** — `reindexScope`/`writeNote` are `require`d CommonJS (typed `any` to the `.ts` callers, and `tsx` does not type-check; `npm run build` is Vite building `web/` only, no server compile). So **do NOT rely on the build to catch a missed site** — green e2e on the memory-write + artifact-register + conflict-resolve paths is the proof.
  - `reindexScope(absScopePath)` → `reindexScope({scope,key})`. Map each caller: `server/routes/sessions.ts` (passes `scopePath(...)` → `{scope,key}`); ops handlers `move`/`merge`/`archive` (→ `{scope,key}`); `lib/conflicts.js` + `server/routes/ops.ts` conflict-reindex (currently `reindexScope(path.join(scopeDir,'memory'))` → derive `{scope,key}` from the note's scope); **`lib/artifacts/index.js` (currently `reindexScope(sessionScope)` for a session-ARTIFACT reindex → change to `reindexSession(id)`** — it's an artifact, not a memory scope; this call is **not** in a try, so a wrong arg 500s artifact registration). Note: `server/routes/ops.ts`'s `isSessionScope` branch becomes dead code under C4 (session scope removed) — leave a `// dead under flat model` marker, don't expand it.
  - `writeNote(scope, scopeDesc, fields, body)` (4-arg) → `writeNote({scope,key}, fields, body)` (3-arg). Grep `rg "writeNote\("` — convert `lib/vault/memory-router.js` (`POST /api/memory`) + the conflict/reconcile writers in `lib/conflicts.js`.

### Task 3: Notes + digest keyed by `{scope,key}` (`notes.js`, `digest.js`, `context.js`, `recall.js`, `policy.js`)

**Files:** Modify the five.

- [ ] **Step 1 — `notes.js`:** `writeNote({scope,key}, fields, body)` resolves dir via `memoryDir(scope,key)`; mkdir; write `<noteId()>.md` atomically with frontmatter (id/title/summary/created-by/**session**/scope/key/created/links/tags/[supersedes]). The `session` field = the contributing session id (from `fields.session` = `POST /api/memory` `req.body.sessionId`; the `internal` consolidate writer writes its own id). This persists note provenance so the running-log endpoint (Plan 2) and per-session tagging (Plan 3) can render `feature·session`. Return `{notePath, id}`. Drop the old nested `scopeDesc`. `rebuildWebIndex` reads `session` into `web.json.notes{}`.
- [ ] **Step 2 — `digest.js`:** `writeDigest(scope,key,text)` → `digestPath(scope,key)`, stamped `as of <ISO> · N notes` (N = live notes in `memoryDir`, excluding `_archive/` + superseded). `rebuildScopeDigest(scope,key)` concatenates live notes' title+summary and calls `writeDigest`. **`rebuildScopeDigest` skips a pinned digest:** if the current `digest.md` first line is `<!-- pinned -->`, return without overwriting (honors Plan-3's editable-digest decision while keeping the server the file writer). Keep `liveNoteFiles`/`countLiveNotes`.
- [ ] **Step 3 — `context.js`:** compile against `{scope,key}` digest reads (Plan 2 rewrites the assembly to 3-layer; here keep it building *something* valid so the server boots — read preferences/project/feature digests via `digestPath`).
- [ ] **Step 4 — `recall.js` / `policy.js`:** recall reads `memoryDir(scope,key)` subtree (same scoring); `policy.js` keep `CONSOLIDATE_THRESHOLD_N`, update `GRAPHIFYIGNORE_LINES` for flat paths (`memory/**/_archive/`, `features/*/digest.md`, `memory/project/*/digest.md`, `preferences/digest.md`, `sessions/*/pending.md` (Plan 2 delta buffer), `sessions/*/artifacts/*/index.html` (Plan 4 broadens to `sessions/*/artifacts/**`), `**/*.index.html`, `index.html`, `web.json`).

### Task 4: Registry + routes on scope-as-data (`server/registry.ts`, routes, `lib/projects.js`)

**Files:** Modify `server/registry.ts`, `server/routes/{sessions,features,projects}.ts`, `lib/projects.js`, `lib/ops/handlers/{move,merge,archive}.js`.

- [ ] **Step 1 — spawn (`registry.ts`):** on `spawnSession`, resolve/allocate fid for the requested feature (`allocateFid` if new), `n = bumpNextIndex(fid)`, `name = \`${featureSlug}-${n}\``, write flat session meta (§0.3) via `writeSessionMeta`, ensure feature meta exists. FLEET_* env: `FLEET_FEATURE=<fid>`, `FLEET_PROJECT=<pseg>`, `FLEET_SESSION=<id>`, `FLEET_ARTIFACTS_DIR=<artifactsDir(id)>`, `FLEET_NOTIFY_URL`. `scopeOfSession(s)` returns `{feature:s.feature, project:s.project, session:s.id}` from fields.
- [ ] **Step 2 — features route:** `GET /api/features?project=<path>` → from `getWebIndex().features`, filter to features whose `projects[]` includes `psegFor(project)` (always include `Unfiled`/`unfiled`). `POST /api/features {name}` → `allocateFid`, `writeFeatureMeta(defaultFeatureMeta)`, reindex, 201 `{fid,name,slug}`.
- [ ] **Step 3 — sessions route:** `move` rewrites `meta.feature` (+ reindex both features' `projects[]`/`sessionIds`) **without** moving the folder (decision in §1). `rename` sets `name`+`name_source:'manual'` (keep `slug`). `duplicate`/`restart`/`resume` use flat meta. Keep the no-cascade `resume` (focus live transcript, else spawn once, archive the dormant source).
- [ ] **Step 4 — projects route + `lib/projects.js`:** `GET /api/projects` from `getWebIndex().projects` + `projects.json` overlay (exclude `internal`). `listFeatures(projectPath)` reads `web.json.features` filtered by pseg.
- [ ] **Step 5 — ops handlers:** `move`/`merge`/`archive` compute dirs via `{scope,key}` resolvers; `move` becomes field-rewrite (no folder relocate) and still enqueues the `rehome-memory` follow-up.

### Task 5: Boot rehydration + dormant sessions (`server/persisted.ts`, `server/index.ts`)

**Files:** Modify `server/persisted.ts`, `server/index.ts`.

- [ ] **Step 1 — `persisted.ts`:** `listPersisted()` reads `getWebIndex().sessions` (replace the nested `META_RE`/dir scan). For each non-running, non-internal session: emit a `SessionSummary` with `running:false`, `status:'stopped'` (dormant). **Filter only `archived:true`.** **Remove `hasUsableTranscript`/the `>=200` byte check entirely (`server/persisted.ts:16`)** — a thin/absent transcript yields a dormant row that opens as a fresh PTY in the same home (resumable only if a transcript exists). Dedup live vs dormant by `id` and by `transcriptId`.
- [ ] **Step 2 — `index.ts` boot order:** `migrateIfNeeded()` → `rebuildWebIndex()` → register ops → start http/ws → `startIdleReaper()`. The session registry starts **empty of PTYs**; `GET /api/sessions` returns live (none at boot) ∪ dormant (from `web.json`). No `claude` processes spawned at boot (lazy; §20).
- [ ] **Step 3 — resume path:** `POST /api/sessions/:id/resume` on a dormant id → if a live session already holds that `transcriptId`, focus it (200); else spawn once with `claude --resume <transcriptId>` (or a fresh PTY in the same home if no transcript), archive the dormant source row (201). Preserve no-cascade.
- [ ] **Step 4 — §20(b) adopt a raw transcript (backend; UI flow is Plan 3):** add two endpoints (Plan 1 owns them — they are §20 backend seams, distinct from the dormant-id `resume`):
  - `GET /api/projects/:pseg/transcripts` → resolve `pseg → web.json.projects[pseg].path` (the absolute repo path; if the pseg isn't tracked yet, 404 or empty list — only tracked projects have a known path), then enumerate `~/.claude/projects/<encoded-abs-path>/*.jsonl` (encode the absolute path the same lossy `/`→`-` way `~/.claude/projects/` does), returning `[{ transcriptId, firstPrompt, mtime, alreadyFleet:boolean }]` (first-prompt preview via `lib/projects.js#cwdFromTranscript`-style chunked read + the naming heuristic's first-user-prompt extractor; `alreadyFleet` = the `transcriptId` is already in any session meta).
  - `POST /api/sessions/adopt { feature(fid), project(pseg or cwd), transcriptId }` → allocate a **new** session id, `n = bumpNextIndex(fid)`, write flat session meta (`feature`, `project`, `transcriptId` = the adopted one, `status:'stopped'`, `archived:false`), reindex. Returns the dormant `SessionSummary` (201). The PTY is **not** spawned (lazy — first open/`resume` runs `claude --resume <transcriptId>`). This brings never-Fleet Claude work into a feature.

### Task 6: The one-time migrator (`lib/vault/migrate.js`)

**Files:** Create `lib/vault/migrate.js`; wire into `server/index.ts`.

- [ ] **Step 1 — gate:** `migrateIfNeeded()`: if `web.json` exists and `schemaVersion>=2` → return (no-op). If the vault is empty (no `projects/` and no `sessions/`) → write a fresh `web.json {schemaVersion:2,…empty}` → return. Else run `migrateVault(VAULT_ROOT)`.
- [ ] **Step 2 — snapshot:** copy the entire current vault to `VAULT_ROOT/vault.v1/` (skip if it already exists — re-runnable against the snapshot). Never delete originals until after success.
- [ ] **Step 3 — walk the SNAPSHOT → write flat into the live root (crash-safe).** Read the nested tree from the **immutable `vault.v1/` snapshot**, never from the live tree being mutated — so a mid-migration crash re-runs cleanly (Step 4 only deletes the live nested tree at finalize). **Sort the walk** (project, then feature, then session, lexicographically) so fid/pseg collision-suffixing is deterministic across filesystems. For each `vault.v1/projects/<p>/features/<f>/sessions/<s>/`:
  - resolve `fid = allocateFid(f)` (reuse if `f` already mapped this run — keep an in-run `name→fid` map so all sessions of feature `f` share one fid), ensure `features/<fid>/meta.json` with `slug = slugify(f)` (derive `created` from oldest session; `nextIndex` = max old session index + 1, else count+1).
  - read old `sessions/<s>/meta.json`; write flat `sessions/<s>/meta.json` with `feature=fid`, `project = psegFor(meta.cwd)`, `slug = slugify(old.name)`, retaining `transcriptId`/`cost`/`name`/`name_source`/`tags`/`shareMemory`; **map the timestamp `created = old.created ?? old.createdAt ?? Date.now()`** (the old `defaultMeta` wrote `createdAt`; the flat shape uses `created` — without this map the timestamp is lost); set `archived` from old or false; init `memCursor:{}`. Move `vault.v1/.../sessions/<s>/artifacts/` to the flat `vault/sessions/<s>/artifacts/` (copy from snapshot; id is unchanged).
  - **Session-scope notes (no `session` scope anymore, §9):** for old `…/sessions/<s>/memory/*.md`, **promote to the owning feature's memory** (`memory/feature/<fid>/`), retag the note frontmatter `scope:feature` + `feature:<fid>`, **preserve `created-by`**. If the feature can't be resolved, archive to `memory/feature/<fid>/_archive/` (inv 9 — never dropped).
  - feature-scope notes `…/features/<f>/memory/*.md` → `memory/feature/<fid>/`; project-scope `…/projects/<p>/memory/*.md` → `memory/project/<psegFor(p)>/`; preferences → `preferences/`.
- [ ] **Step 4 — finalize:** `rebuildWebIndex()` (writes `web.json schemaVersion:2`). Only **now** remove the live nested `projects/` tree (the `vault.v1/` snapshot retains the originals). Leave `vault.v1/` in place (verified-by-hand cleanup later).
- [ ] **Step 5 — idempotent + re-runnable:** running twice is a no-op (gate catches `schemaVersion>=2`); a crash mid-migrate re-runs from the snapshot and converges to the same flat vault (sorted walk + deterministic fid/pseg). Counts (notes, artifacts, sessions) are preserved end-to-end.

---

## 3. Produced Interfaces (consumed by Plans 2–4)

- **§0 contracts** (layout, meta shapes, fid/pseg, web.json schema, scope keys, resolver API) — the canonical reference.
- `lib/vault/layout.js` resolver API (§0.8).
- `lib/vault/webindex.js`: `rebuildWebIndex()`, `getWebIndex()`, `writeWebIndex()`, `reindexScope({scope,key})`, `reindexSession(id)`, `ARTIFACT_RE`.
- `lib/vault/meta.js`: `read/writeSessionMeta`, `defaultSessionMeta`, `read/writeFeatureMeta`, `defaultFeatureMeta`, `allocateFid`, `bumpNextIndex`.
- `lib/vault/notes.js`: `writeNote({scope,key},fields,body)`, `noteId()`, `readNote`.
- `lib/vault/digest.js`: `writeDigest(scope,key,text)`, `rebuildScopeDigest(scope,key)`.
- REST: `GET/POST /api/features` (fid-based), `GET /api/projects` (web.json), `GET /api/sessions` (live ∪ dormant), `POST /api/sessions/:id/{move,resume,...}` (`move` body = existing fid, §0.6a), **`GET /api/projects/:pseg/transcripts`** + **`POST /api/sessions/adopt`** (§20b — consumed by Plan 3's adopt-transcript UI).
- `server/registry.ts`: `scopeOfSession(s) → {feature,project,session}`; FLEET_* env keys (fid/pseg).
- WS: message set unchanged; `tree`/`memory` payloads reflect the flat model.

## 4. E2E Test List (Playwright/ws; `cat` CMD; hermetic temp vault; fixtures)

Create `test/e2e/flat-vault.spec.js`, `test/e2e/migrator.spec.js`, `test/e2e/rehydration.spec.js`. All drivable via REST/ws + reading the temp vault from disk — no live `claude`.

1. **web.json shape & rebuild** — boot empty vault → `web.json` exists with `schemaVersion:2` and empty `features/sessions/projects/artifacts/notes/backlinks`. Spawn a session (POST `/api/sessions` with a feature name) → vault has `features/<fid>/meta.json` (shape per §0.2), `sessions/<id>/meta.json` (shape per §0.3, `feature===fid`, `project===pseg`, `name===<slug>-1`). `web.json` registers both.
2. **scope is data, not path** — no `projects/<p>/features/<f>/sessions/<s>/` nesting on disk; session lives at `sessions/<id>/`; assert by reading the temp vault dir tree.
3. **monotonic nextIndex** — spawn 2 sessions in a feature → names `<slug>-1`,`<slug>-2`; DELETE the first; spawn again → `<slug>-3` (no reuse). `feature.nextIndex===4`.
4. **rebuild is derived/crash-safe** — write a stray `sessions/<id>/meta.json.tmp` + a stray note `.tmp`; restart server (rebuild) → `.tmp` gone, `web.json` valid, no orphan entries. Delete an artifact's backing file → after rebuild its `artifacts{}` entry is gone.
5. **feature CRUD** — `POST /api/features {name:'Auth Revamp'}` → 201 `{fid:'auth-revamp'}`; `GET /api/features?project=<path>` lists it once attached; always includes `Unfiled`.
5b. **fid collision** — `POST /api/features {name:'Auth Revamp'}` then `POST /api/features {name:'auth  revamp!'}` (slugs identically) → second returns `fid:'auth-revamp-2'`; both feature dirs exist. (Proves the deterministic suffixing the migrator relies on.)
6. **`move` = field rewrite (fid body)** — create feature `B` (fid `b`), spawn a session in feature A, `POST /api/sessions/:id/move {feature:'b'}` → `meta.feature==='b'`, folder still `sessions/<id>/`, A and B `projects[]`/`sessionIds` recomputed, `web.json` updated. An unknown fid (`{feature:'nope'}`) → 404 (no silent allocation).
6b. **path-traversal guard (§16)** — `POST /api/features {name:'../../etc/passwd'}` → the on-disk fid is a neutralized single segment under `features/` (no write escapes `VAULT_ROOT`); spawn a session whose cwd basename is `..` → pseg is sanitized; assert no file written outside the temp vault.
7. **migrator round-trip** (`migrator.spec.js`) — seed a temp vault in the **old nested** shape (a project→feature→session with a feature note, a project note, a session note carrying `created-by`, an artifact, and a session meta using the **old `createdAt` key**) via fixture files; boot server → `vault.v1/` snapshot exists; flat `features/<fid>/meta.json` (with `slug`), `sessions/<id>/meta.json` (with `slug` + `created` mapped from `createdAt`, non-undefined), `memory/feature/<fid>/` (incl. the **promoted session note**, frontmatter retagged `scope:feature`+`feature:<fid>`, `created-by` preserved), `memory/project/<pseg>/`; `web.json schemaVersion:2`; nested `projects/` removed. Re-boot → migrator no-ops (gate). Nothing deleted (note/artifact/session counts preserved snapshot↔flat).
7b. **migrator crash re-run** — pre-seed a *partial* flat state (snapshot present + a half-written `features/<fid>/` but `web.json` still `schemaVersion`-less/absent) → boot completes the migration from `vault.v1/`, converges to the full flat vault, counts preserved (proves the read-from-snapshot crash-safety).
8. **migrator: unresolvable feature** — a session note whose feature can't be resolved lands in `memory/feature/<fid>/_archive/`, never dropped.
9. **rehydration dormant** (`rehydration.spec.js`) — spawn a session, let the PTY exit (`cat` then ws-close/exit), stop+restart the server → `GET /api/sessions` lists the session with `running:false`/`status:'stopped'`; it is **not** dropped even if its transcript is `<200` bytes or absent (asserts the removed-drop fix).
10. **resume no-cascade** — `POST /api/sessions/:id/resume` on a dormant row → spawns once (201), source archived; a second resume focuses (200) and does not duplicate. (Use `cat` as resume CMD; assert single live row.)
11. **boot spawns no PTYs** — restart with N dormant sessions → 0 live sessions until an explicit resume/activate.
12. **adopt a raw transcript (§20b)** — place a fixture `~/.claude/projects/<proj>/<uuid>.jsonl` (via a temp HOME or `FLEET_*` redirect); `GET /api/projects/:pseg/transcripts` lists it with a first-prompt preview + `alreadyFleet:false`; `POST /api/sessions/adopt {feature, project, transcriptId}` → 201 a new dormant session whose `meta.transcriptId` is the adopted file, `status:'stopped'`, no PTY spawned; it now appears in `GET /api/sessions` and `alreadyFleet:true` on a re-list.

## 5. Decisions recorded (autonomy clause)

- Digest placement asymmetry (§0.1) — faithful read of §5.
- **`move` = field rewrite, no folder relocation** (flat id-keyed folders) — §1. **Spec defect noted:** §20's clause "relocates the session's flat folder" is incompatible with §5's id-keyed flat layout (`sessions/<id>/`, feature not in the path) — there is nothing to relocate. We honor §5 (the data model) and treat the §20 sentence as needing amendment. Recorded here so the deviation is intentional, not an oversight.
- `move` body = an existing fid; route rejects unknown fid (§0.6a) — pins the Plan-1↔Plan-3 contract.
- Adopt-transcript endpoints (`GET /api/projects/:pseg/transcripts`, `POST /api/sessions/adopt`) owned by Plan 1 (§20 backend); Plan 3 drives the UI.
- Migrator reads from the immutable `vault.v1/` snapshot (crash-safe re-run), sorts the walk (deterministic suffixing), maps `createdAt→created`, sets session/feature `slug`.
- Keep `name_source` in session meta though §5 omits it (§6 mandates the lifecycle).
- Remove the 200-byte transcript drop (`server/persisted.ts:16`) → dormant rows (§20).
- pseg collision suffixing via sha1(absPath) (§0.5); fid collision via numeric suffix (§0.4).
- `pinnedProjects[]` added to feature meta **and to `web.json.features{}`** so `projects[]` derivation never loses hand-pins (extends the §0.6 listing additively).
- **Ops handlers `move`/`merge`/`archive` (`lib/ops/handlers/*`) are NOT fully flat-converted in Phase 1** (only their `reindexScope`→`rebuildWebIndex` call was fixed). They still assume per-feature subtrees that don't exist in the flat layout. They are **not enqueued anywhere in Phase 1** (the `move` *route* does the field-rewrite inline). **Plan 2 rewrites `move`/`merge`/`rehome-memory` against `{scope,key}`** as part of its memory-rehome work — deferred deliberately, recorded here so Plan 2 owns it.
- **Migrator test 8 (unresolvable feature → `_archive`) is unreachable by construction:** in a well-formed nested vault every session's feature is its folder ancestor, so promotion always resolves. The migrator retains a defensive try/catch that archives a note under the same feature's `_archive/` on any write failure (inv 9), but that path can't be triggered by a realistic fixture — so test 8 is intentionally not written; test 7/7c cover the promotion + crash-convergence paths instead.

## 6. Self-review checklist (run before handing to review subagent)

- [ ] Every §5 layout element has a resolver in §0.8 and a writer/reader task.
- [ ] No module string-joins a vault path outside `layout.js`.
- [ ] `web.json` schema (§0.6) matches what `rebuildWebIndex` writes and what routes read.
- [ ] fid/pseg derivation identical in migrator and live spawn (§0.4/§0.5 referenced by both).
- [ ] No placeholder steps; function names consistent across tasks (`rebuildWebIndex`, `reindexScope`, `allocateFid`, `bumpNextIndex`, `writeNote({scope,key},…)`).
- [ ] Every `reindexScope` and `writeNote` call site converted to the new signatures (Task 2 Step 4); clean `npm run build`.
- [ ] Migrator reads the `vault.v1/` snapshot (not the mutating live tree), sorts the walk, maps `createdAt→created`, sets `slug`; path-traversal guarded on fid/pseg (test 6b).
- [ ] Every e2e test is harness-drivable (REST/ws/disk; `cat` CMD; no live `claude`).
- [ ] Invariants preserved: atomic temp+rename, derived web.json, server-owned structural writes, 127.0.0.1, no API key / no `claude -p`.
