# P10 — §8c Clear-vault / delete-all Danger Zone — Progress

## Work log

- **Implement (Tasks 1–4).**
  - **Task 1 — `DELETE /api/sessions`** (`server/routes/sessions.ts`): added an exported
    `killAllLiveSessions(deps)` helper (mirrors the careful single-DELETE pty/registry dance:
    synchronous `transcripts.delete` + `sessions.delete` before the async `onExit` fires, and
    deliberately NOT setting `_replaced` so `onExit` still emits the `exit` broadcast that tears
    down client terminals). The collection route hard-deletes: kills all live PTYs, then removes
    every on-disk `sessions/<id>/` dir (enumerated from the `sessions/` listing, each rm target
    resolver-built via `sessionDir(id)`), `rebuildWebIndex()`, broadcasts `{type:'tree'}`. Returns
    `{ ok, deleted }`. The per-`:id` archival route is untouched (inv-9 archival path preserved).
  - **Task 2 — `clearVault()` + `POST /api/vault/clear`.** Added `clearVault()` to
    `lib/vault/webindex.js` (in lane; already owns `VAULT_ROOT`): removes a FIXED literal
    allow-list of vault content (see REVIEW-ME), guarded by `startsWith(VAULT_ROOT + path.sep)`,
    then `rebuildWebIndex()` to restamp an empty schemaVersion-2 `web.json`. New
    `server/routes/vault.ts` exposes `POST /api/vault/clear` (reuses `killAllLiveSessions`, 500s
    with the error message if `clearVault` throws, broadcasts tree).
  - **Route registration** (`server/index.ts`): mounted `makeVaultRouter` **BEFORE**
    `makeFilesRouter`. This is **load-bearing**: `lib/vault/files-router.js` registers a
    `POST /api/vault/*` *mkdir* wildcard that would otherwise intercept `/api/vault/clear` and
    `mkdir vault/clear`. (Caught by smoke test — see below.)
  - **Task 3 — Settings → Danger Zone** (`web/src/pages/SettingsPage.tsx`): a distinct, red
    "Danger Zone" category (sentinel index past the knob categories) with two destructive rows,
    each opening a self-contained type-to-confirm `<Modal>`. Confirm button is disabled until the
    typed phrase matches exactly (`delete all sessions` / `clear the vault`); destructive
    `border-err` styling; irreversibility copy in both the row blurb and the modal; on failure the
    server's structured error message is surfaced; on success a transient green ✓ success line
    shows (the app has no global toast — uses the inline-`useState` pattern, like `DiffTab`).
  - **Task 4 — e2e** (`test/e2e/danger-zone.spec.js`): API-level asserts (delete-all empties tree +
    removes dirs; clear restamps empty `web.json` + preserves `settings.json`; the exact route wins
    over the mkdir wildcard) + a page-level type-to-confirm test (blocks until phrase matches).

- **Verify (narrow).** Server `npm run typecheck` clean. Web `tsc` reports **no errors in
  `SettingsPage.tsx`** (siblings P7/P8/P9 mid-edit; full web typecheck deferred to the wave gate).
  Isolated boot smoke test (hermetic temp vault) confirmed both endpoints end-to-end. The 3
  API-level e2e tests pass; the page-level UI test needs a built `public/` and runs at the gate.

- **Smoke-test catch.** First smoke run revealed `POST /api/vault/clear` returned
  `{path:"clear"}` and left the vault intact — the files-router `POST /api/vault/*` mkdir wildcard
  was intercepting it (and creating a `vault/clear` dir). Fixed by mounting the vault router first;
  re-verified clear now restamps an empty web.json and the wildcard no longer fires (regression test
  added).

- **Reviews.** Spec-compliance review (fresh agent): `SPEC_ISSUES` — one minor gap (plan said "show
  a toast" — implemented as an inline success line, since the app has no toast infra); everything
  else compliant (both endpoints, vault safety, type-to-confirm, archival paths untouched). Applied
  the success-line fix. Code-quality review (fresh agent): no BUG/SHOULD-FIX; 3 NITs — all applied
  (surface the server error message in the modal; comment that reserved/ops sessions are
  intentionally torn down; comment the speculative `archived` catch-all entry).

## REVIEW-ME

### inv-9 exception (explicit, spec §8c)
Invariant 9 ("never hard-delete") governs the **automated** memory/ops lifecycle, not a deliberate
user reset. Only these two Danger Zone actions hard-delete:
- `DELETE /api/sessions` — kills every PTY + **removes** each `sessions/<id>/` dir.
- `POST /api/vault/clear` — wipes vault content to empty + restamps an empty `web.json`.

**Untouched (still archival):** the per-session `DELETE /api/sessions/:id` (writes
`archived:true`), `POST /api/sessions/:id/archive`, the conflict/merge `_archive/` flows, and the
ops/memory consolidate lifecycle. None were modified by this plan.

### Exactly which top-level vault dirs `clear` removes
`clearVault()` (`lib/vault/webindex.js#vaultContentTargets`) removes ONLY this **fixed literal
allow-list** — nothing outside `~/.agent-tower/vault` (`VAULT_ROOT`) can be touched (each target is
either a `layout.js` resolver output or `path.join(VAULT_ROOT, <literal seg>)`, and every target is
re-checked with `startsWith(VAULT_ROOT + path.sep)` before removal):

| Target | Resolved by | Notes |
|---|---|---|
| `vault/sessions/` | `path.join(VAULT_ROOT,'sessions')` | no bare-parent resolver in layout.js |
| `vault/features/` | `path.join(VAULT_ROOT,'features')` | no bare-parent resolver |
| `vault/memory/` | `path.join(VAULT_ROOT,'memory')` | feature + project notes (no bare-parent resolver) |
| `vault/archived/` | `path.join(VAULT_ROOT,'archived')` | defensive catch-all for a future top-level archive dir; today `_archive/` nests under features/memory (already covered); `existsSync`-guarded |
| `vault/preferences/` | `memoryDir('preferences')` | resolver-built |
| `vault/assets/` | `assetsDir()` | resolver-built (covers `assets/rollups/` too) |
| `vault/artifacts/` | `artifactStoreRoot()` | resolver-built |
| `vault/web.json` | `webJsonPath()` | resolver-built; restamped empty by the following `rebuildWebIndex()` |

**Deliberately PRESERVED** (app CONFIG, not vault content — §8c "fresh start" = wipe content):
`vault/settings.json` and `vault/projects.json`. The `.graphifyignore` plumbing file also persists
(regenerated at boot). This config-preservation decision is the one ambiguity vs. §8c's literal
"fresh start" wording and is surfaced here intentionally; an e2e asserts `settings.json` survives.

### Lane & gate
Files touched are all within lane: `web/src/pages/SettingsPage.tsx`, `server/routes/vault.ts` (new),
`server/routes/sessions.ts`, `server/index.ts`, `lib/vault/webindex.js`, `test/e2e/danger-zone.spec.js`.
NOT committed — left in the working tree for the orchestrator's wave-boundary gate (full
typecheck + full e2e + commit).
