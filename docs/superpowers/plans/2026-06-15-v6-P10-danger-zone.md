# P10 — §8c Clear-vault / delete-all danger zone — Implementation Plan

> **For the plan-lead (wave-execution):** **NO TDD — implement → verify.** **Parallel Wave 4** — verify
> your own files only, do NOT run whole-project typecheck/full suite, do NOT commit. **This wave you are
> the sole editor of `SettingsPage.tsx`, `routes/sessions.ts`, and `server/index.ts`** — stay in lane.
> Post-P1: vault root is `~/.agent-tower/vault`.

**Goal:** Add a Settings → Danger Zone with two type-to-confirm bulk actions — *Delete all sessions* and
*Clear entire vault (fresh start)* — that genuinely hard-delete (the explicit inv-9 exception).

**Architecture:** Two new server endpoints behind a type-to-confirm modal. `DELETE /api/sessions` kills
every PTY + removes session dirs; `POST /api/vault/clear` wipes the vault to empty and restamps an empty
`web.json` (via `rebuildWebIndex()` on the now-empty tree). Single-session delete stays archival
(unchanged) — only these danger-zone actions hard-delete.

**Tech Stack:** Express, React, `lib/vault` (atomic + layout + webindex).

## Files
- Create: `server/routes/vault.ts`
- Modify: `server/routes/sessions.ts` (add the collection DELETE), `server/index.ts` (register the
  vault route), `web/src/pages/SettingsPage.tsx` (Danger Zone + type-to-confirm modal)
- (Reuse, don't necessarily edit: `lib/vault/layout.js`, `lib/vault/webindex.js#rebuildWebIndex`.)

---

### Task 1: `DELETE /api/sessions` — delete all sessions
**Files:** `server/routes/sessions.ts`.

- [ ] **Step 1:** Add a **collection** `r.delete('/api/sessions', …)` (distinct from the existing
  `/:id`): for every live session, `pty.kill()` + delete from the registry + drop transcript mapping;
  then remove every `sessions/<id>/` dir on disk; `rebuildWebIndex()`; `broadcastAll({type:'tree'})`.
  Return `{ ok, deleted: <count> }`. (This HARD-deletes — the inv-9 exception; the per-`:id` route stays
  archival.) Use `lib/vault/layout.js` resolvers for the session dirs; never string-join paths.
- [ ] **Step 2: Verify** `npm run typecheck` (run only if it boots cleanly in isolation; else wave
  boundary).

### Task 2: `POST /api/vault/clear` — fresh-start the vault
**Files:** Create `server/routes/vault.ts`; Modify `server/index.ts`.

- [ ] **Step 1:** Create `server/routes/vault.ts` exporting a router factory (match the other
  `routes/*.ts` shape; take `deps`). Add `r.post('/api/vault/clear', …)`: kill all live PTYs + clear the
  registry (reuse the Task 1 teardown), then **wipe the vault tree to empty** (remove `sessions/`,
  `features/`, `memory/`, `preferences/`, `archived/`, `artifacts/`, `assets/`, and `web.json` —
  enumerate via `layout.js`; do NOT `rm -rf` an unbounded path), then `rebuildWebIndex()` to restamp an
  empty `web.json`. `broadcastAll({type:'tree'})`. Return `{ ok }`.
- [ ] **Step 2:** Register the router in `server/index.ts` next to the other `routes/*` mounts.
- [ ] **Step 3: Verify** the server boots: `node -e "require('tsx/cjs'); require('./server/routes/vault.ts')" 2>/dev/null || true` then rely on the wave-boundary typecheck.

### Task 3: Settings → Danger Zone + type-to-confirm modal
**Files:** `web/src/pages/SettingsPage.tsx`.

- [ ] **Step 1:** Add a visually-distinct **Danger Zone** section at the bottom of Settings with two
  destructive actions. Each opens a **type-to-confirm** modal (reuse the existing `<Modal>` /
  `DialogProvider`): the user must type a confirm phrase (e.g. `delete all sessions` /
  `clear the vault`) before the action enables. Wire them to `DELETE /api/sessions` and
  `POST /api/vault/clear`; on success show a toast and let the tree refresh.
- [ ] **Step 2: Accessibility/safety:** destructive styling, disabled confirm until the phrase matches,
  clear copy on what is irreversible (sessions deleted / whole vault wiped).
- [ ] **Step 3: Verify** `(cd web && npx tsc -p tsconfig.json --noEmit)` clean (or wave boundary).

### Task 4: Acceptance
- [ ] **Step 1:** Add an e2e (extend `settings.spec.js` or new `danger-zone.spec.js`): seeding sessions
  then `DELETE /api/sessions` empties the tree; `POST /api/vault/clear` leaves an empty `web.json`; the
  type-to-confirm modal blocks the action until the phrase matches.

## REVIEW-ME guidance
- inv-9 exception is explicit (spec §8c): only these danger-zone actions hard-delete; single-session
  delete + the automated memory/ops lifecycle stay archival. Note that you did NOT change those.
- Record exactly which top-level vault dirs `clear` removes (so a future reader knows nothing outside
  `~/.agent-tower/vault` is touched).

## Self-review
- Two endpoints + a type-to-confirm Danger Zone; hard-delete is scoped to these actions only; vault
  resolvers used (no raw path joins); empty `web.json` restamped after clear.
