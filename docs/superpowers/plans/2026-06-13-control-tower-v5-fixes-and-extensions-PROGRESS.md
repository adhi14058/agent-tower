# Control Tower v5 — Fixes & Extensions: BUILD PROGRESS

Durable build log for executing the 13 v5 implementation plans in `docs/superpowers/plans/`.
Source of truth: `docs/superpowers/specs/2026-06-13-control-tower-v5-fixes-and-extensions-design.md`.
Build order + hazards: `2026-06-13-v5-EXECUTION-NOTES.md`.

**Green gate (run after every plan, before moving on):**
`npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`

**Rules:** one plan at a time, in order, no parallelizing. Edits to shared files are **additive**
(ensure-present, never replace-and-clobber). After Theme 1 lands, re-read each later plan against
the real tree before executing it. Commit after each task as the plans specify.

---

## Status legend
`TODO` · `IN-PROGRESS` · `DONE` (record green-gate result + commit range) · `BLOCKED`

## Build order

| # | Theme | Plan | Status | Green gate | Commits |
|---|-------|------|--------|-----------|---------|
| 1 | 1 · Artifacts v2 | `v5-artifacts-v2-identity` (keystone) | TODO | — | — |
| 2 | 1 · Artifacts v2 | `v5-artifacts-v2-preview-surfaces` | TODO | — | — |
| 3 | 1 · Artifacts v2 | `v5-artifacts-v2-live-server` | TODO | — | — |
| 4 | 1 · Artifacts v2 | `v5-artifacts-v2-sharing` | TODO | — | — |
| 5 | 2 · Vault/menu/cmds | `v5-theme2a-context-menu` | TODO | — | — |
| 6 | 2 · Vault/menu/cmds | `v5-theme2b-vault-three-pane` | TODO | — | — |
| 7 | 2 · Vault/menu/cmds | `v5-theme2c-command-system` | TODO | — | — |
| 8 | 3 · Feat/Proj/Sess | `v5-theme3a-adddir-propagation` | TODO | — | — |
| 9 | 3 · Feat/Proj/Sess | `v5-theme3b-ai-rename` | TODO | — | — |
| 10 | 3 · Feat/Proj/Sess | `v5-theme3c-projects-page` | TODO | — | — |
| 11 | 4 · Settings/Dash | `v5-theme4a-settings` | TODO | — | — |
| 12 | 4 · Settings/Dash | `v5-theme4b-needs-you-drawer` | TODO | — | — |
| 13 | 5 · Loose threads | `v5-theme5-rail-hover` (memory: no code) | TODO | — | — |

---

## Sync-check changes (Step 1)

Verified the 13 plans against the spec and the real tree (grepped the codebase for the load-bearing
assumptions). Findings + edits made directly to the plan files:

### Fixes applied to plan files
1. **`readSessionMeta` wrong module path (runtime bug).** `live-server`'s `lib/artifacts/url.js`
   and `sharing`'s `addRef` (`lib/artifacts/meta.js`) both imported `readSessionMeta` from
   `../vault/notes`. Verified `registerArtifact` imports it from `../vault/meta` (`lib/vault/meta.js:9`);
   `notes.js` does not export it. **Fixed both plans to `require('../vault/meta')`** + updated the
   "confirm during execution" note to state the verified module.
2. **Dropped feature UI path (#8 rename feature, #9 add repos to a feature) — MAJOR, fixed.**
   Theme 2a deferred the feature-avatar context menu "to Theme 3," but no Theme-3 plan picked it up.
   Verified: **no UI calls `/api/features/` mutations**, and **no feature-rename route exists**
   (features.ts has only GET + POST-create). So #9's repos REST (built by adddir Task 2) had zero
   callers and #8 had no path at all. **Added `Task 4` to `v5-theme3a-adddir-propagation`**: a
   `POST /api/features/:fid/rename` route + a feature-avatar context menu (Add repo… / Rename
   feature) in `Rail.tsx` via the Theme-2a primitive, with a new `test/e2e/feature-menu.spec.js`.
   Updated that plan's File Structure + Self-Review, and the EXECUTION-NOTES shared-file table
   (Rail.tsx now also touched by adddir).
3. **False claim in 2a self-review (corrected).** It stated sharing "added the ref/**unlink** API";
   sharing adds only `addRef` (link). Corrected the sentence; made the feature/project/artifact
   menu pointers accurate; marked memory-note/ops/terminal menus + artifact Unlink as **deferred**.

### Verified sound (no change needed)
- **Artifact interface re-declaration risk** (types.ts): identity defines the *complete* v5 `Artifact`
  shape incl. `url/port/live/borrowed/createdByName`; live-server & sharing only *read* them. Triple-
  guarded (execution notes + identity's explicit "do not re-paste" + the additive rule). Treat
  later "add field" steps as presence checks.
- **`feature.projects` derived from `pinnedProjects`** — `webindex.js` already unions `pinnedProjects`
  into `projects` (lines 175/183/287). adddir's assumption is correct.
- **`/api/sessions/:id/{duplicate,transcript}`** both exist — 2a's "Duplicate" item and the settings
  test (`POST …/transcript {source:'startup'}`) are valid.
- **Rail already has `data-testid="rail-global-inbox"` + `needsYouCount` badge** — needs-you-drawer
  selectors are correct.
- **Per-session "Add dir…" UI already exists** in `SessionMenuBar.tsx` (→ `POST …/add-dir`), so
  obs #10 has a working surface; 3a only fixes its *behavior* (flag reaching the PTY + live inject).
- **Spec→plan coverage**: every spec section §1.1–§5.2 maps to a plan task (see per-plan Self-Reviews).
- **Cross-plan message/REST shapes are consistent**: `port-detected`, `open_picker`, artifact
  `id`-carrying frames, `POST /api/artifacts/:id/ref` `{session|feature}` body, `/api/sessions`
  returns an array — all used identically across the plans that touch them.

### Known shared-file reconciliation reminders (for execution — additive, never clobber)
- `web/src/types.ts` `Artifact`/`ServerMessage`: identity is canonical; live-server adds
  `PortDetectedMessage`, command-system adds `OpenPickerMessage`, sharing's `borrowed?/createdByName?`
  are already in identity's shape. Add union *members*, never re-declare.
- `server/routes/artifacts.ts`: identity (id in broadcast/response) + live-server (`POST …/url`) +
  sharing (`POST …/:id/ref`) each add distinct handlers — no collision (`/url` ≠ `/:id/ref`).
- `server/routes/sessions.ts`: identity (resume), adddir (add-dir inject), ai-rename (rename rules +
  rename-with-ai) edit *different handlers*.
- `web/src/components/ArtifactViewer.tsx`: identity (id URLs) + preview-surfaces (renderMarkdown +
  toolbar `controls` prop) + live-server (`url` branch) — reconcile additively into one component.
- `web/src/App.tsx`: 7 plans add distinct state/subscriptions. rail-hover reads a `settings` object;
  if 4a's `settings` fetch isn't in App scope, default `hoverExpand` to `true` (flagged in the plan).
- `mcp/fleet-mcp.js`: command-system (`open_picker`) + ai-rename (`rename`) both push to `TOOLS` +
  add a `toRequest` case — additive.

---

## Honest deferrals (not bugs — scoped out of this v5 pass)

From the execution notes:
- **Live-server proxy (#14b):** proxy-v1 = HTTP + ws passthrough + best-effort `<base href>`. Root-
  absolute asset rewriting / full framework HMR deferred. **Must empirically validate** the
  brainstorm-companion localhost URL renders through `/api/live/<port>/` before calling #14b done.
- **Settings knobs (#13):** only `perTurnCapture` is wired to a consumer; the rest render a `soon`
  badge until a consumer reads them from `vault/settings.json`. Inert toggles are intentionally
  shown disabled.
- **Memory (#7):** no code — running-log chain audited sound (16 green specs). If it ever looks like
  it isn't writing, tune the preamble wording in `lib/vault/context.js`, not the wiring.

From the Step-1 sync check (§2.2 context-menu table is the design surface; plans scoped a subset):
- **Artifact "Unlink"/"Archive"** context action — no `DELETE …/ref` API ships; sharing adds link only.
- **Feature "Merge into…" / "Avatar/color" / "Archive"** — Merge/Archive exist as ops but are not
  wired into the feature menu here (only Add repo… + Rename feature are, via 3a Task 4).
- **Project "Track/untrack" / "Add to feature…"** — projects-page builds New-session-here + Adopt
  transcript; the rest deferred.
- **Memory-note / Ops-item / Terminal-selection** context menus — deferred entirely.

---

## Execution log

_(Append per-plan notes here as each is built: start time, deviations from the plan, green-gate
output, commit hashes, any flags resolved against the real tree.)_
