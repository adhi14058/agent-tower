# Features & Projects overhaul — design

**Date:** 2026-06-15
**Status:** approved (brainstorming)
**Supersedes/extends:** parts of the v6 design (`2026-06-14-control-tower-v6-overhaul-design.md` §4c, §5a, §9) — specifically it **replaces P13's "panel follows the board"** behavior and **hardens** the feature/session/project model.

## What this is

A focused overhaul of the **feature** experience — the rail, the feature panel (left column), the
feature board, and how projects attach to features. It fixes a class of bugs whose common root is
that the app keys features by their **display name** in places that should key by their stable
**id (`fid`)**, and it makes **projects** first-class: a feature is *defined by its set of
projects*, sessions live inside a project inside a feature, and every API speaks `fid`/`pseg`
(never names).

## Root cause behind most of the bugs (read first)

`POST /api/sessions` spawn takes `feature` as a **display name** (`server/routes/sessions.ts:92`).
The server resolves it with `allocateFid(name)` (`lib/vault/meta.js:63`), which **slugifies the
name** to a fid and returns a *free* fid when no feature dir matches that slug. The frontend
`spawnInFeature` passes `feature.name` (`web/src/App.tsx:423`).

So after you **rename** a feature (`auth` → `Authentication`), its `fid` stays `auth` but its name
is now `Authentication`. The next spawn sends `"Authentication"` → `allocateFid` slugifies to
`authentication` → no dir there → **a brand-new feature is created**. That is:

- **"adding a new session creates a new feature"** (point 5).
- **"Unfiled keeps coming up"** — `lib/projects.js:159` *always synthesizes* an `Unfiled` feature,
  and a session spawned with no feature defaults to `'Unfiled'` (`server/registry.ts:109`); combined
  with the rename bug, orphan/duplicate features drift in.
- **"breadcrumb is wrong / not in sync"** — `SessionMenuBar` resolves the feature name via
  `features.find(f => f.id === session.feature)?.name ?? session.feature`; when `session.feature`
  points at a duplicated/renamed fid, the lookup falls back to a raw id or stale name.

**The fix is structural and is the foundation for everything below:** the session/feature API keys
on **`fid`**, `ensureFeature` only ever creates a feature on an *explicit* user action, and every
name shown in the UI is resolved live by `fid`/`pseg` lookup.

---

## 1. Foundation — key by `fid`, render names by lookup

- **Spawn by id.** `POST /api/sessions` (and `spawnSession`) take the feature **`fid`**, not a name.
  The frontend passes `feature.id`. Spawning into an **unknown** fid is a 4xx error — never a silent
  create. `ensureFeature` is called **only** by the explicit "New feature" flow and `adopt`.
- **No implicit "Unfiled" creation.** A session with no chosen feature is assigned to the
  **`untracked`** feature (see §4), which is always present. Remove the `'Unfiled'` default at
  `server/registry.ts:109`.
- **Rename = one field + live propagation.** `POST /api/features/:fid/rename` already sets
  `feature.name`, leaves the slug untouched, rebuilds `web.json`, and broadcasts `tree`. Requirement:
  **every** surface renders the feature name by `fid` lookup against the live features list and
  **re-resolves on the `tree`/`renamed` broadcast** — no surface caches the name at creation time.
  Audit and confirm live update in: the rail, the feature-panel header, the board header, the
  `SessionMenuBar` breadcrumb, the **Vault** scope label, and the **Gallery** feature facet.
- **Breadcrumb (point 1).** Largely fixed by the above; the `feature ▸ project ▸ session` breadcrumb
  in `SessionMenuBar` must resolve all three segments by id/pseg from the canonical lists and update
  live. The implementer must **reproduce** the out-of-sync case (rename a feature, watch the
  breadcrumb) and confirm it tracks.

**Acceptance:** rename a feature → spawn a session into it → no duplicate feature is created; the
session lands in the renamed feature; the rail/board/breadcrumb/vault/gallery all show the new name
without a manual refresh.

## 2. Click a feature → its board (always)

Clicking a feature avatar lands directly on that feature's **board**, even when the feature is empty
(today the board is suppressed unless it has sessions). Implementation: `selectFeature` always opens
the board overlay (drop the `treeSessions.length > 0` requirement / set the board as forced). An
empty-but-configured feature shows its (empty) project swimlanes — the correct "here's your feature"
landing.

## 3. The feature panel (left column) — inline rename + “+ project”

The left column (`SessionColumn`) for a **regular** feature:

- **Inline rename (✎).** A small ✎ edit affordance next to the feature name; click → inline edit →
  `POST /api/features/:fid/rename`. Propagates everywhere per §1. (Replaces today's right-click-only
  rename.)
- **Header button is `+ project`** (not `+ session`). It opens the multi-select **projects modal**
  (§5). Sessions are added per project-group below.
- **All configured projects show as lanes — empty included (point 5).** Already true in
  `SessionColumn` (groups = `feature.projects ∪ session psegs`); each lane — even at zero sessions —
  shows `# empty` + its own `+ session`. Ensure a freshly-added empty project appears as a spawnable
  lane immediately.
- **Naming (point 3):** "repo/repository" → **"project"** everywhere (`SessionColumn` "spans N
  repo(s)" → "N project(s)", the spawn dialog "which repo?" → "which project?", the context-menu
  "Add repo…" → the projects flow).

## 4. “Untracked” — the adhoc home (rename of Unfiled), pinned bottom of rail

- **Rename** the synthetic `Unfiled` → **`Untracked`** (id `untracked`). Replace `unfiled`/`Unfiled`
  across `lib/vault/paths.js:38`, `lib/projects.js:159`, `server/registry.ts:109`, and the
  always-present synthesis.
- **Rail placement.** Untracked is rendered **separately, pinned at the bottom** of the avatar spine,
  **just above the `+` (New feature)** button, under a divider. It is filtered out of the normal
  avatar map and rendered as a fixed bottom item.
- **Special behavior (adhoc sessions):**
  - Its panel header shows **`+ session`** on top (not `+ project`); clicking it opens the **project
    dialog** (pick which configured project to spawn into).
  - Sessions are still grouped by project; each group keeps its trailing `+ session`.
  - **Exempt** from the "≥1 project required" rule (it's the catch-all).
  - Always present; it is the destination for any session spawned without a chosen feature (§1).

## 5. The “+ project” multi-select modal

Opened from the feature panel's `+ project` button. Sets the feature's **project set**.

- **Multi-select** checkboxes of all **configured** projects, each showing its name, path, and live
  session count. Checked = attached to the feature.
- **“＋ Link new project…”** row → the folder chooser (§6). On link it registers the project and it
  appears (checked) in the list.
- **Gate:** "N selected · at least 1 required" — Save is disabled at 0 selected (UI-level check).
- **Save** → `PUT /api/features/:fid/projects { psegs: [...] }`, which **diffs** the new set against
  the current `pinnedProjects`:
  - **Added** project → add to `pinnedProjects`; **propagate add-dir** to every session in the
    feature (the session's working dirs / `added_dirs` are re-synced to the active set).
  - **Removed but has sessions** → **disabled** (§7), not deleted; sessions are untouched.
  - **Removed and empty** → fully removed from `pinnedProjects`.
- **Adding** has no edge cases. **Removing** never removes or hides a session.

**Backend:** add the set-the-whole-set route `PUT /api/features/:fid/projects`; reuse the existing
add/remove-dir propagation in `server/routes/features.ts` (`POST .../repos`,
`DELETE .../repos/:pseg`) for the per-session `added_dirs` sync.

## 6. “Link new project” — server-side folder chooser

A modal that browses the **server machine's** filesystem (the server is local), to link a folder as
a project.

- **New endpoint `GET /api/fs/list?path=<abs>`** → returns the immediate **sub-directories only**
  (`[{ name, path, isGit }]`); never file contents. Defaults to `~` when `path` is omitted.
- **UI:** a breadcrumb of the current path (clickable segments), `↑ up` / `⌂ home`, a list of folder
  rows (click to drill in), a **`git`** badge on repos, and a **selected-path** bar with
  Cancel / **Link project**. Fallbacks: **type/paste an absolute path**, and **show hidden** for
  dotfolders.
- **Link** → `POST /api/projects { path }` (existing `trackProject`); the project then appears in the
  **Projects** tab and in the "select a project" **dropdown** everywhere (point 3).
- **Security:** unchanged posture — the server stays bound to `127.0.0.1`; the endpoint returns
  directory **names** only. Browsing starts at `~` and may navigate up to `/`.

## 7. Disabled projects + view-only terminals

- **Active vs disabled is derived, with a clean source of truth.** `pinnedProjects` is the **active
  set**, and `web.json`'s `feature.projects` mirrors **exactly** `pinnedProjects` (it is **not**
  re-derived from session psegs). The panel/board **lane list** = `feature.projects ∪ {psegs of the
  feature's sessions}`; any lane whose pseg is in that union **but not** in `pinnedProjects` is
  **disabled**. So removing a project (pull from `pinnedProjects`) sticks even though its sessions
  still reference the pseg.
- **One-time migration only.** Because existing features may have sessions in projects that were
  never explicitly pinned, a **one-time backfill** seeds each feature's `pinnedProjects` from its
  current session psegs so nothing starts disabled. This backfill must **not** run on every
  `rebuildWebIndex` (that would re-add — and thus un-disable — a just-removed project). After it,
  disabling arises **only** from explicit removal in the modal.
  *(Untracked has no `pinnedProjects`, so its lanes are never "disabled" — its sessions are always
  editable.)*
- **Disabled lane UI:** struck-through project name + a "disabled" tag, the trailing `+ session` is
  greyed/blocked (no new sessions into a removed project), and a **`↻ re-add project`** affordance
  (re-checking it in the modal also re-activates). The feature-panel header counts split them:
  "X active projects · Y disabled".
- **Sessions stay.** Removing a project never removes its sessions from the panel.
- **View-only terminals.** Every session under a disabled project becomes **view-only**: an amber
  "View only — <project> was removed from this feature" banner, stdin disabled, **no input / paste /
  Shift-Enter frames** ever sent; copy & selection still work; the PTY keeps running and streaming.
  This reuses the existing `Terminal` **`readOnly`** prop (§7d). Re-adding the project restores a
  normal editable terminal.
- **Implementation note:** today `Terminal`'s mount effect is keyed on `[sessionId, readOnly]`, so
  toggling `readOnly` re-mounts (re-attaches → double-replays scrollback, breaking attach-once).
  Change it to toggle `term.options.disableStdin` (and the input wiring) **live** without re-mounting.

## 8. Feature board — hide the right panel; `board · memory · notes · artifacts`

- **When the feature board is open, the global right `TabbedPanel` is hidden** and the board is
  full-width. Drilling into a session brings the panel back, session-scoped. This **removes P13's
  "panel follows the board into feature scope"** behavior — the board is self-contained.
- **Board pills:** `board · memory · notes · artifacts`.
  - **board** — project swimlanes × status columns (unchanged).
  - **memory** — *agent-authored* feature memory: the `remember()` feature running-log at
    `memory/feature/<fid>/` (today's "memory" tab / `FeatureMemory`). Tag it as agent-written.
  - **notes** — *user-authored*: an aggregation of **every session's `notes.md`** in the feature
    (`sessions/<id>/notes.md`, the per-session Notes scratchpad), read via
    `GET /api/features/:fid/notes`. Read-only on the board, tagged by session + project,
    most-recently-edited first; an **`edit ↗`** jumps to that session's Notes tab. The per-session
    `notes.md` remains the single source of truth — **no new store**.
  - **artifacts** — feature-scoped `<ArtifactCard>` grid (`FeatureArtifacts`, unchanged).

**Acceptance:** opening a board shows no right panel; the `notes` pill lists every session's `notes.md`
across the feature; the `memory` pill shows the agent running-log; the two are clearly distinct.

---

## Data model & API summary

- **No schema break.** `feature.pinnedProjects` (psegs) is the **active project set** (source of
  truth), and `web.json`'s `feature.projects` mirrors it exactly (no session-derived padding). The
  lane list = `feature.projects ∪ session-psegs`; disabled = a lane pseg ∉ `pinnedProjects`. The
  `untracked` feature replaces `unfiled`.
- **New routes:** `PUT /api/features/:fid/projects { psegs[] }` (set the set + propagate add-dir);
  `GET /api/fs/list?path=` (sub-directory browser); `GET /api/features/:fid/notes` (each of the
  feature's sessions' `notes.md`: `{ sessionId, project, content, mtime }[]`, for the board notes pill).
- **Changed:** `POST /api/sessions` spawn takes `feature` = **fid** (was a name); `allocateFid` is no
  longer reachable from the spawn path; no implicit `Unfiled` creation.

## Affected components (grounding)

Frontend — `web/src/App.tsx` (spawn-by-fid, click→board, panel hidden when board open, inline-rename
state, +project modal state), `components/Rail.tsx` (Untracked pinned bottom), `components/SessionColumn.tsx`
(✎ rename, +project button, disabled lanes, view-only wiring, naming), `components/SessionMenuBar.tsx`
(breadcrumb live-resolve), `components/Terminal.tsx` (live `readOnly` toggle), `pages/FeatureBoard.tsx`
(memory/notes/artifacts pills + notes aggregation), `panels/TabbedPanel.tsx` (drop board-scope follow),
new `components/ProjectsModal.tsx` + `components/FolderChooser.tsx`. Backend — `server/routes/sessions.ts`
(spawn-by-fid), `server/routes/features.ts` (PUT projects set), new `server/routes/fs.ts`,
`server/registry.ts` (Untracked default), `lib/vault/meta.js` (ensureFeature semantics),
`lib/vault/webindex.js` (`feature.projects` = `pinnedProjects` mirror + one-time pin backfill),
`lib/projects.js` + `lib/vault/paths.js` (Untracked rename), and the `GET /api/features/:fid/notes`
aggregation for the board notes pill.

## Build order (for planning)

1. **Foundation:** spawn-by-fid + no implicit Unfiled + Untracked rename + breadcrumb/name-resolution
   audit (backend + minimal wiring). *Everything rides on this.*
2. **Folder chooser:** `GET /api/fs/list` + `FolderChooser`.
3. **Projects modal + set-the-set:** `PUT /api/features/:fid/projects` + add-dir propagation +
   disabled-derivation + view-only terminal wiring (live `readOnly`).
4. **Rail + panel UI:** Untracked-at-bottom, click→board, inline ✎ rename, `+ project` button, naming
   pass.
5. **Board:** hide the right panel when board is open; `board · memory · notes · artifacts` pills +
   the notes aggregation.

## Non-goals / out of scope

- No git clone/remote project sources (local paths only).
- No new persisted "notes" store — the board notes pill aggregates existing per-session `notes.md`.
- No change to the memory/`remember()` system itself (only its surfacing on the board).
- No change to the unauthenticated/`127.0.0.1` security posture.

## Testing

End-to-end only (Playwright), per the repo mandate. Key acceptances: the no-duplicate-feature rename
test (§1), click-empty-feature→board (§2), set-projects propagates add-dir + empty lane appears (§5),
remove-with-sessions → disabled + view-only terminal (§7), folder chooser lists dirs + links a project
(§6), board hides the panel and shows distinct memory vs notes pills (§8).
