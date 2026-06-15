# Import Inbox · cross-project session discovery & bulk import

Date: 2026-06-15
Status: Draft v1 (design) — signed off in brainstorming. Implementation plan to live in
`docs/superpowers/plans/`.

> A new rail view that surfaces **every raw `~/.claude` conversation that isn't yet a Tower
> session**, grouped by project, so the user can bulk-select and pull conversations into a feature
> from one place. It reuses the existing `adopt` machinery (§20b) and `web.json` derivation; the new
> work is one global page, two lazy scan endpoints, and one bulk-import endpoint. It does **not**
> change the PTY-decoupling core, the flat vault layout, or the memory model.

## 1. Context

Claude Code keeps one folder per project under `~/.claude/projects/`, named by the project's
absolute path with `/` → `-` (a **lossy** encoding). Each folder holds `.jsonl` transcripts whose
records carry the true `cwd`. The Tower already knows how to pull one of these raw transcripts into
a feature:

- **Discovery exists but is per-project and buried.** `GET /api/projects/:pseg/transcripts`
  (`server/routes/sessions.ts`) lists a *single* project's raw `.jsonl` conversations
  (`{ transcriptId, firstPrompt, mtime, alreadyTower }`), but only for a project **already linked
  to the Tower** (it resolves `getWebIndex().projects[pseg].path`). It is surfaced only through an
  "Adopt transcript…" context-menu → pick-dialog on the Projects page.
- **Adoption exists.** `POST /api/sessions/adopt` turns one raw transcript into a **dormant** Tower
  session in a feature (no PTY; first open runs `claude --resume <transcriptId>`).
- **The pseg is server-derived.** A session's `meta.project` field **is** its project segment
  (`lib/vault/webindex.js` — `const pseg = s.project`); the canonical way to derive a stable one
  from an absolute path is `psegForPath(cwd)` (registry wrapper over `lib/vault/paths.js#psegFor`,
  with §0.5 collision suffixing), the same helper `POST /api/features/:fid/repos` uses.

What is missing is a **single, global surface** that aggregates raw conversations across **all**
projects Claude knows about and lets the user file them into features in bulk.

## 2. The ask

> "Show all the existing sessions present in Claude for all the Claude-registered projects on one
> page, so the user can move a session to a feature from this list."

Resolved during brainstorming to:

1. **Import inbox (raw only).** The list contains *only* raw `~/.claude` transcripts that are **not
   yet** Tower sessions. Once imported, a conversation drops off the list. It is a discovery/import
   surface, not a roster of existing Tower sessions.
2. **All registered projects.** Scan **every** folder in `~/.claude/projects/`, including projects
   the Tower has never linked — auto-tracking a project the first time the user imports from it.
3. **Grouped by project.** A collapsible accordion: each project is a section; its un-imported
   conversations sort newest-first inside.
4. **Bulk multi-select.** Checkboxes on rows; select several conversations (across one or multiple
   project groups) and import them all into one chosen feature in a single action.

## 3. Non-goals

- No view of, or bulk re-assignment over, **existing Tower sessions** (that is the
  `POST /api/sessions/:id/move` path on the tree, unchanged here).
- No new "move" semantics. Importing a raw transcript = the existing `adopt` flow, batched.
- No transcript **preview/reader** in this surface (first-prompt snippet only).
- No change to PTY ownership, the flat vault layout, memory, or the ops engine.

## 4. Data flow

```
~/.claude/projects/<encoded>/*.jsonl
        │
        │  GET /api/transcripts/groups      (cheap: readdir + stat + cached cwd)
        ▼
   [ project groups, collapsed ]            (name · unimported count · latest mtime)
        │  expand a group
        │  GET /api/transcripts?dir=<encoded>   (lazy: firstPrompt per row)
        ▼
   [ transcript rows ]  ──select N (may span groups)──┐
                                                       │  feature picker (existing / new / Untracked)
                                                       ▼
                            POST /api/sessions/adopt-bulk { feature, items:[{transcriptId, cwd}] }
                                                       │  trackProject + psegFor + write dormant meta ×N
                                                       │  ONE rebuildWebIndex + ONE 'tree' broadcast
                                                       ▼
                                          N dormant Tower sessions in the feature
```

## 5. Backend

All three endpoints live with the existing transcript/adopt code in `server/routes/sessions.ts`,
backed by new helpers in `lib/projects.js`. No new module string-joins a vault path; pseg derivation
goes through `psegForPath`.

### 5a. `GET /api/transcripts/groups` — cheap, drives the collapsed accordion

Walks **every** directory in the Claude projects dir and returns one entry per project with only
what a collapsed header needs:

```jsonc
{
  "groups": [
    {
      "dir": "-home-adhi-Projects-Personal-agent-tower",  // encoded folder name (opaque group id)
      "projectPath": "/home/adhi/Projects/Personal/agent-tower",  // true cwd
      "projectName": "agent-tower",                        // basename(cwd)
      "count": 14,            // total .jsonl in the folder
      "unimported": 12,       // not yet a Tower session
      "latestMtime": 1718000000000
    }
  ]
}
```

- Cost per project: `readdirSync` + `stat` per `.jsonl` + **one** cached `cwd` read (reuses
  `cwdFromProjectDir`). **No `firstPrompt` reads here** — that is the lazy step (§5b).
- `unimported` is computed against the same known-transcript set the existing per-project endpoint
  builds: for every `web.json` session with a `transcriptId`, add both the abs path and
  `basename(tid, '.jsonl')` to a `Set`; a transcript counts as imported if either form is present.
- **Hide fully-imported groups:** entries with `unimported === 0` are omitted.
- **Exclude the reserved `internal`/vault project** (its cwd is the vault root — `lib/ops`'s pooled
  ops sessions); the user must never import ops conversations.
- Sorted by `latestMtime` desc. Result cached ~10 s (mirrors the existing `SCAN_TTL_MS` project
  scan).

### 5b. `GET /api/transcripts?dir=<encoded>` — lazy, fires when a group expands

Returns one project's un-imported rows:

```jsonc
{ "transcripts": [ { "transcriptId": "<abs>", "firstPrompt": "fix the vault preview…", "mtime": 0 } ] }
```

- **Keyed by the encoded `dir` name, not by pseg**, so it works for **untracked** projects too (the
  existing `:pseg` endpoint cannot — it needs a `web.json` entry). `dir` is a single path segment:
  reject any value containing `/`, `\`, or `..`, then join under the Claude projects dir.
- Reuses `firstPromptOf` and the known-transcript `Set`; `alreadyTower` rows are filtered out (the
  inbox shows only what is left to import). `mtime` from `stat`. Sorted newest-first.

### 5c. `POST /api/sessions/adopt-bulk` — batched import, owns cwd → pseg

Body: `{ feature: <fid>, items: [ { transcriptId: <abs>, cwd: <abs> } ] }`.

- `feature` is an **existing fid** (the client pre-creates a new feature via the picker, or passes
  `'untracked'`). Validate it the same way `adopt` does — reject an unknown fid, auto-ensure only
  `'untracked'`.
- For each item, **server-side** (advisor #2 — the client never guesses a pseg):
  1. `trackProject(cwd)` — upsert into `projects.json` so the project gets a stable identity and
     survives restart (same call the add-dir auto-track uses).
  2. `pseg = psegForPath(cwd)` — derive the collision-safe segment via the registry wrapper, so the
     adopted session and `rebuildWebIndex` agree on the segment.
  3. Write a dormant session meta exactly like `adopt`: `defaultSessionMeta({ id, name:
     '<feature-slug>-<n>', feature, project: pseg, cwd, transcriptId, status: 'inactive' })` with a
     bumped `feature.nextIndex`.
- Then **one** `rebuildWebIndex()` + **one** `broadcastAll({ type: 'tree', sessionId: '*' })` for
  the whole batch (not per item).
- **Cross-project bulk is intended behavior** (advisor #4): each item derives its **own** pseg from
  its **own** cwd, so a selection spanning three project groups lands three differently-segmented
  sessions under the one chosen feature. `feature.projects` is a derived array, so it simply widens
  to include each. No selection constraint is imposed.
- Returns `{ created: [ <session summary>, … ] }` (the same shape `adopt` returns per session) so
  the client can refresh.

### 5d. New env override for testability

The scan dir is currently hardcoded `path.join(os.homedir(), '.claude', 'projects')`
(`lib/projects.js`), which the hermetic e2e suite cannot point at a fixture. Add
**`TOWER_CLAUDE_PROJECTS_DIR`** (default `~/.claude/projects`) and route every read of the Claude
projects dir through it (`scanClaudeProjects`, the per-project transcript endpoints, the new group
scan). This is the seam the e2e tests use to inject a fixture tree.

## 6. Frontend

A new page `web/src/pages/ImportPage.tsx` and a new **rail** global view labelled **"Import"**
(a tray/download icon — deliberately distinct from the existing "Inbox" conflicts view). Like the
other global views it renders as an **overlay** over the kept-alive terminals (so navigating to it
never disposes a terminal).

- **Accordion** of groups from `/api/transcripts/groups`. Each header shows
  `projectName · N to import` and a latest-activity timestamp; collapsed by default.
- **Lazy expand:** opening a group fetches `/api/transcripts?dir=<dir>` once and caches it in
  component state.
- **Rows:** `[checkbox] · <relative mtime> · "<firstPrompt…>"`. Selection state is a `Set` of
  `transcriptId` (carrying each row's `cwd`), held at the page level so it **persists across
  groups**.
- **Sticky action bar** appears when ≥1 row is selected:
  `Import N conversations → [Choose feature]`. The picker reuses the existing `pickFeatureFid`
  flow (existing feature / type-a-new-name → `createFeature` / `Untracked`). On confirm → one
  `adopt-bulk` call → on success, clear the selection and refresh groups; imported rows vanish and
  emptied groups disappear (they now have `unimported === 0`).
- **New-feature association is automatic:** the imported session's `project=pseg` makes
  `web.json` derive `feature.projects` to include the project (advisor #3) — a freshly created
  feature is never orphaned.

The page is built on the **Slate theme** (IBM Plex Sans UI, JetBrains Mono for the transcript
snippets), consistent with the other rail views, via the `frontend-design` skill.

## 7. Decisions baked in

| Decision | Choice | Why |
|---|---|---|
| Already-imported rows | **Hidden**, not greyed | It is an import inbox, not a roster (matches the "raw only" scope). |
| Reserved `internal`/vault conversations | **Excluded** from the scan | Users must never import ops/internal sessions. |
| Cross-project bulk into one feature | **Allowed** | `feature.projects` is a derived array; each item carries its own cwd → own pseg. |
| pseg source | **Server-derived from `cwd`** via `psegForPath` | The folder encoding is lossy + collision-suffixed; the client cannot reliably guess it. |
| Scan dir | **`TOWER_CLAUDE_PROJECTS_DIR`** override | Needed for hermetic e2e (currently hardcoded to `$HOME`). |

## 8. Invariants & security

- **PTY decoupling untouched.** Imports create **dormant** sessions only; no PTY is spawned until
  first open (the existing focus-or-spawn `claude --resume` path).
- **Disk is truth.** Bulk import writes session metas atomically (via the existing
  `writeSessionMeta`/`defaultSessionMeta`) and rebuilds the derived `web.json` once.
- **Nothing hard-deleted (inv 9).** Import only adds dormant rows; it never removes the raw
  transcript or any session.
- **No API key / no `claude -p`** anywhere in this feature.
- **Local only.** All three endpoints stay bound to `127.0.0.1`; no new external surface. The
  `dir` query param is sanitized to a single path segment under the Claude projects dir (no
  traversal). `firstPrompt`/`projectName` render through React (auto-escaped).

## 9. Testing (e2e only — no TDD, no unit tests)

Per the repo mandate, exercised end-to-end against the real server with a hermetic fixture:

- Boot the server with `TOWER_CLAUDE_PROJECTS_DIR` pointed at a temp tree containing a couple of
  fake project folders, each with `.jsonl` transcripts whose records carry a `cwd` and a first user
  message. Vault stays the hermetic temp vault the helper already provides.
- `GET /api/transcripts/groups` → returns the fixture projects, excludes a fully-imported one,
  excludes the reserved `internal` project, sorted by mtime.
- `GET /api/transcripts?dir=<encoded>` → returns that project's un-imported rows with `firstPrompt`;
  rejects a `dir` containing `..`.
- `POST /api/sessions/adopt-bulk` with items spanning **two** fixture projects into one feature →
  `GET /api/sessions` then shows N new dormant sessions; the two source projects are now tracked;
  the feature's derived `projects` includes both psegs; the imported transcripts no longer appear in
  `/groups`.

## 10. Build order (for the implementation plan)

1. `TOWER_CLAUDE_PROJECTS_DIR` override + `lib/projects.js` scan helpers (`groups`, lazy per-dir
   list keyed by encoded dir).
2. The three routes in `server/routes/sessions.ts` (`/transcripts/groups`, `/transcripts?dir=`,
   `/sessions/adopt-bulk`) + API client methods in `web/src/lib/api.ts` and types in
   `web/src/types.ts`.
3. `ImportPage.tsx` + rail entry + overlay wiring.
4. e2e spec under `test/e2e/`.

Green gate: `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build &&
npm test`.
