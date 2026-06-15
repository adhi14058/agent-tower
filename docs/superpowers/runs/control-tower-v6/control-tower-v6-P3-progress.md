# P3 — §2 Session lifecycle & status model (+§4e live-port backend) — progress

## Summary
Replaced the ad-hoc `working|active|idle|needs-you|exited|stopped` enum with the six derived
states `error · inactive · new · working · needs-you · idle` (spec §2a) across both type files and
ALL consumers, and wired the exact transition map event-driven (not derive-on-read):

- **Enum** (`server/types.ts` + `web/src/types.ts`) changed in lockstep.
- **`web/src/lib/status.ts`** — the single status-presentation source (RANK · LABEL · VAR · GLOW ·
  `worstStatus`). `STATUS_VAR` uses the P15 `--status-*` token NAME with a CSS fallback to the
  nearest existing semantic token (`var(--status-new, var(--ok))` etc.) so dots render in the
  P3→P15 interim and go inert the moment P15 lands the palette.
- **registry.ts** — spawn enters `new` (+`statusOverride:null`); idle reaper only `working→idle`
  (`new`/`needs-you` never decay); `onExit({exitCode,signal})` → `error` (non-clean) vs `inactive`
  (clean), persisted to meta BEFORE reindex; durable live ports (ANSI-stripped sliding-tail scan,
  `0.0.0.0` added, persisted to `meta.livePorts`, `_seenPorts` seeded from persisted); summarize()
  surfaces `statusOverride`/`starred`/`livePorts`; feature add-dir propagation on spawn (psegs →
  abs).
- **config.ts** — `RESUME_BASE = TOWER_RESUME_CMD || \`${DEFAULT_CMD} --resume\`` (derive, no drift).
- **routes/sessions.ts** — `/prompt` is the SOLE entry to `working` (+ clears override + first-name
  heuristic moved here, §2c-a); `/status` maps source→state (stop/notification→needs-you,
  session-start→no-op, `working` dropped defensively); new `POST /status-override` (state-gated +
  409 while working); new `POST /star`; new `POST /dismiss` (error→inactive); resume base prefers
  the session's own cmd (§2b). `error→new` (Restart) flows via `/resume` (a dormant resume spawns
  `new`); `/restart` 404s on a crashed-and-deleted session, so it is NOT the error→new path.
- **routes/features.ts** — add-dir DELETE now propagates removal to member sessions' `added_dirs`
  (+ live in-memory sync on the POST path).
- **persisted.ts** — dormant status read from `meta.status` (`error` kept, else `inactive`); surfaces
  `statusOverride`/`starred`/`livePorts`.
- **hooks** — `stop.sh`/`notification.sh` post `{source:...}` only (status value ignored by the route).
- **frontend** — Rail computes the feature dot CLIENT-SIDE via `worstStatus(sessionsOfFeature)`
  (needs the new `sessions` prop → one-line App.tsx wire); SessionTree/HomePage/ProjectsPage/
  FeatureBoard re-bucket to the six states off the shared `status.ts`.

Full green gate (modulo the known baseline `artifacts-ui.spec.js:99`, P5's). Commit: **`98e806d`**.

## Work log
- [P3 · orient] Read the full plan + spec §2a–§2e/§4e/§5c + every lane file + meta.js/webindex.js
  (the P5 passthrough) + the affected e2e specs + test helpers. advisor consulted BEFORE coding:
  confirmed event-driven (not derive-on-read), enumerated 7 risk flags — all addressed (App.tsx
  lane, pseg-vs-abs add-dir, vacuous resume-parity needs a transcriptId, `meta.cmd` not persisted,
  onExit ordering + persisted normalization, idle-sweep must drive `working` first, guard `/status`
  against `working`).
- [P3 · implement] Tasks 1–6 in order; verified both typechecks clean as I went (the enum flag-list
  was the checklist). Grepped for `Record<string,…>` map-key usages tsc can't flag — found + fixed
  the stale local status maps in ProjectsPage (see REVIEW-ME). advisor reconciled the token-vs-hex
  tension → CSS-fallback idiom (not a hack — token stays primary).
- [P3 · gate] `npm run typecheck` clean · `(cd web && npx tsc -p tsconfig.json --noEmit)` clean ·
  `npm run build` ✓ (pre-existing chunk-size warning only).
- [P3 · e2e] Updated the enum/flow specs (status-working, idle-sweep, rehydration, hooks,
  server-foundation, shell-layout, home-inbox) + added `lifecycle-status.spec.js` (resume parity ·
  status transitions · override 409 · crash→error/clean→inactive · durable ports incl. restart).
  Full suite: **215 passed / 1 failed** = the known baseline `artifacts-ui.spec.js:99` (P5's).
- [P3 · spec-review] FRESH spec-reviewer → **SPEC_OK** on attempt 1 (verified all six states + the
  exact §2e transition map: working entered only by /prompt; new never decays; override 409-while-
  working + 400-otherwise; crash→error/clean→inactive from the exit code, meta written before
  reindex; resume argv derives; durable livePorts incl. restart; first-name on first prompt; add-dir
  pseg→abs; star live+dormant; webindex.js untouched). 3 cosmetic non-blocking notes — fixed the
  stale SessionTree doc-comment + the REVIEW-ME error→new credit.
- [P3 · code-review] FRESH code-reviewer → core solid; 6 findings triaged with receiving-code-review
  rigor: **#1 (ProjectsPage feature dot trusted the stale server rollup) FIXED** — now computes
  `statusByFid` client-side like the Rail (the two P3 workarounds now agree). **#5 (/status raw
  status unvalidated) FIXED** — added a `VALID_STATUSES` guard. **#6 (DELETE `_replaced` symmetry)
  — applied then REVERTED** after the advisor caught that setting `_replaced` before `pty.kill()`
  makes onExit bail → leaks the settings fs.watch + suppresses the exit broadcast; the crash-stamp
  is already prevented by the async-onExit / synchronous-sessions.delete ordering (the reviewer's
  "no change needed" was right). **#2 (HomePage drops dormant from triage) KEPT + documented** — the
  old code already `continue`d on `exited` (= new `error`), so excluding no-PTY rows is continuity,
  not a regression; only `inactive` leaves the (formerly inflated) idle tile; dormant stays reachable
  via tree+rail; adding a dormant tile is over-building (advisor concurred). **#3 (memory-router.js
  stale `stopped`/`exited` filter) + #4 (meta.js default `status:'active'` is now off-enum)** — both
  truly never-hit, OUTSIDE P3's lane (`lib/vault/*`); deferred + flagged to the lib owner. Added a
  cheap `/star` round-trip e2e (the route had none; UI is P11).
- [P3 · gate] Full green gate after the code-review fixes: `npm run typecheck` clean ·
  `(cd web && npx tsc -p tsconfig.json --noEmit)` clean · `npm run build` ✓ · full Playwright suite
  **216 passed / 1 failed** — the single failure is the known pre-existing baseline
  `artifacts-ui.spec.js:99` (P5's, Wave 4; a thumbnail/badge-fade flow, unrelated to status).
- [P3 · commit] Staged ONLY the 27 lane files (never `-A`); committed as **`98e806d`** with the
  plan's Acceptance message.

## REVIEW-ME — decisions made without you

- **[P3] Out-of-listed-lane files touched.** The plan's "## Files" under-named the consumers.
  - *Compile-error-forced* (the stale-literal list IS the checklist): `server/ws.ts` (removed the
    input→`active` bump — raw keystrokes no longer change status; `working` is `/prompt`-only),
    `server/ops/register.ts` (`isVaultIdle` now gates on `working` only), `web/src/pages/FeatureBoard.tsx`
    (`colOf` drops `active`), `web/src/App.tsx` (exit frame `'exited'` → `'inactive'`+running:false).
  - *Deliberate, NON-compile-error judgment calls* (flag these to a reviewer):
    - **`web/src/App.tsx` — added `sessions={sessions}` to `<Rail>`.** Required by plan Task 6.4:
      the feature dot is computed client-side via `worstStatus(sessionsOfFeature)`, but Rail had no
      session feed and App.tsx is the sole caller. Strict-lane fallback (keep `f.status` via
      STATUS_VAR) silently breaks — webindex.js's stale `worstStatus`/`STATUS_RANK` (line 94, P5's)
      ranks the new `new`/`error`/`inactive` at 0 → an errored feature would never show red until P5.
      `sessions` was already in scope. One-line wire; documented per the advisor's sanctioned call.
    - **`web/src/pages/ProjectsPage.tsx` — folded onto the shared `status.ts`.** Its LOCAL
      `STATUS_COLOR`/`STATUS_RANK` maps keyed on the OLD enum values (a `Record<string,…>` lookup tsc
      cannot flag), so under the new enum a `new`/`error`/`inactive` session would render a
      missing/fallback color and rank at -2 — a silent regression I introduced. Replaced the local
      maps with `STATUS_VAR` + `worstStatus`. This is the design intent of the single `status.ts`
      source; the "## Files" list simply under-enumerated the status consumers.

- **[P3] Non-Claude CLIs stay `new` until exit — accepted simplification.** A `cat`/non-claude CLI
  has no `UserPromptSubmit` hook, so it never enters `working` and `new` never time-decays — it sits
  `new` until the PTY exits (→inactive/error). Accepted per the plan (default CMD is `claude`). The
  idle reaper only fires `working→idle`, so the e2e drives `/prompt` first to reach `working`.

- **[P3] `pinnedProjects` are PSEGS, `added_dirs` are ABSOLUTE.** `features.ts` stores
  `psegForPath(abs)` in `pinnedProjects` but pushes the ABS path into `added_dirs`. So the spawn-time
  propagation in `registry.ts` resolves each pinned pseg → abs via `getWebIndex().projects[pseg].path`
  (falling back to the pseg if unresolved) BEFORE merging into `added_dirs`, and the DELETE/repo
  un-pin resolves pseg → abs before stripping. Matches the absolute convention + the `--add-dir`
  gate.

- **[P3] `_renameTurns` server counter dropped.** §2c "refined rename after ~3 turns" is a standing
  SessionStart instruction owned by **P4** (it edits `context.js`). P3 only does the immediate
  first-name on the first `/prompt`. The spec's `_renameTurns` counter is replaced by the agent-driven
  instruction (mirrors `remember`) — no server-side turn counter added.

- **[P3] `meta.cmd` is not persisted, so dormant resume uses `DEFAULT_CMD` as base.** The §2b
  refinement ("prefer the session's own cmd") is implemented as
  `(persistedMeta.cmd) || (base.cmd) || DEFAULT_CMD`, but `defaultSessionMeta` carries no `cmd` field,
  so a DORMANT resume always falls to `DEFAULT_CMD` — which equals the original spawn cmd (the parity
  test passes on this). A LIVE re-resume would use `base.cmd`. Did NOT add a speculative `meta.cmd`
  field (YAGNI); documented the call. If per-project-cmd-on-resume becomes a real need, persist
  `cmd` in meta on spawn.

- **[P3] P5 dependency — starred/statusOverride/livePorts on dormant `web.json` rows.** SATISFIED
  already: `webindex.js` builds each session row as `{...meta, running:false}` (lines 132/243), so the
  full meta (incl. the new fields + `meta.status`) is spread into `web.json`. `persisted.ts` reads
  them directly. The ONLY P5-owned gap is `webindex.js`'s stale `worstStatus`/`STATUS_RANK` (line 94)
  used for the `Feature.status` rollup — which P3 deliberately does NOT consume (the Rail dot is
  client-side). No P5 change is strictly required for P3's correctness; P5 should still modernize that
  rank table when it owns `webindex.js`.

- **[P3] Token-vs-hex resolved to token+CSS-fallback.** `STATUS_VAR` references the P15 `--status-*`
  token as PRIMARY with a fallback to the nearest existing semantic token (new→--ok, working/
  needs-you→--warn, error→--err, idle/inactive→--text-3). Honors "token names, NOT hex"; dots render
  before P15; the fallback goes inert when P15 defines the tokens. tokens.css (P15's lane) is NOT
  touched.

## REVIEW-ME pointer
This file. Spec-review + code-review verdicts + the commit SHA are appended in the Work log above as
they complete.
