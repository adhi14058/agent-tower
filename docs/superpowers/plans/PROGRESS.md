# Build progress — Agent Control Tower flat-vault redesign

> Durable thread-of-record for the autonomous build. If resumed, read this top-to-bottom,
> then `git log --oneline -15`, then the relevant plan file, and continue from **Next**.

**Spec (source of truth):** `docs/superpowers/specs/2026-06-12-flat-vault-multiproject-memory-gallery-design.md` (Draft v4)
**Branch:** `feat/agent-control-tower`
**Build order (spec §19):** P1 → P2 → P3 → P4 (each shippable + e2e-green before the next)

## Current status

- **Phase:** 3 — feature-first frontend + Slate (plan 2026-06-13-3). **Phase 1 (`fdbcc97`) + Phase 2 DONE + GREEN.**
- **Phase 2 result:** running-log memory shipped — `pending.js` (delta buffer + memCursor), `POST /api/memory` delta-enqueue (skip-writer, idempotent) + consolidate threshold trigger + `GET /api/memory/:scope/log`; `POST /api/sessions/:id/prompt` + extended `user-prompt-submit.sh`; 3-layer SessionStart + §17 backstop + standing instruction; MCP enum drops `session`; `fleet-consolidate` flat-path rewrite + `archive.js` flat; `share-memory` toggle. Gate green (73 passed, 99 recorded-skip, 0 failed). Review (vs Plan 2): 1 high (consolidate merge mis-routed to `unfiled` — fixed via reserved-session `key` override in `POST /api/memory` + skill passes key + test 10b) + 4 medium (addressed: share-memory recorded, test-7 missing-layer real, cursor-skip documented as defensive, merge-half tested). Recovered preferences-siblings + hooks to flat; superseded memory-bus/sessionstart-context/mcp-facade.
- **Phase 3 IN PROGRESS (plan 2026-06-13-3), sequenced per advisor:** (1) **Slate theme DONE** — tokens.css/tailwind/index.css/Terminal/graphElements swapped to Appendix-A Slate; slate-theme.spec asserts computed CSS vars (#62a8ea accent, IBM Plex Sans); gate green; committing. (2) NEXT: shell rewrite (Rail/Tree/Panel/App feature-first) — keep browser specs skipped until it RENDERS (smoke in a real browser first; non-booting App.tsx is the top risk). (3) THEN un-skip + rewrite the 20 browser specs in BATCHES, each a green commit. Build `ArtifactViewer` as the shared inline component (Plan 4 reuses it). Next advisor moment: AFTER the shell renders, before mass spec rewrite.
- **Phase 1 result:** flat vault + migrator + rehydration shipped; gate green (52 passed, 106 recorded-skip, 0 failed); reviewed (0 high) + advisor + real-vault migrator dry-run verified safe. Commits: e8d9e0a (plans) → 0752ffc (wip core) → fdbcc97 (phase 1 green).
- **Phase 2 next steps (plan 2026-06-13-2):** `lib/vault/pending.js` (appendDelta/readAndClear/cursor); delta-enqueue in `memory-router` POST /api/memory (skip writer, memCursor idempotency, broadcast pending:true); `POST /api/sessions/:id/prompt` + extend `hooks/user-prompt-submit.sh`; `GET /api/memory/:scope/log`; §17 backstop fold pending into SessionStart on startup/clear/resume (thread `source`); MCP `remember` enum → ['feature','project']; `fleet-consolidate` skill flat-path rewrite + threshold trigger. NOTE already done in Phase 1: 3-layer context.js, note `session` provenance, pendingMemory/pendingCount in summarize().
- **Phase 1 partial-Phase-2 carryover:** `lib/ops/handlers/{move,merge}.js` need flat `{scope,key}` rewrite (Plan 2 rehome-memory owns).
- **Done:** Oriented; mapped code; advisor pre-flight; drafted 4 plans + PROGRESS; review round 1 (5 agents) → revised; review round 2 (2 agents) → all 11 R1 + 7 cross-plan classes resolved, 3 new mediums + 2 lows fixed; advisor final cross-phase pass → folded in the **phase green-gate / suite-transition strategy** (the gap all 5 reviewers missed).
- **Next (Phase 1):** vault core + server core REWRITTEN + typecheck/build green + in-process smokes pass (vault logic, migrator round-trip incl. pseg consistency). REMAINING: triage/rewrite the e2e suite (write new flat-vault/migrator/rehydration specs; skip old project-first browser specs w/ reason; rewrite old-nested backend specs), get `npm run typecheck && npm run build && npm test` ALL GREEN, then review loop + advisor + mark Phase 1 done.
- **Phase 1 code map (done):** `lib/vault/{paths,layout,meta,policy,notes,digest,webindex,context,recall,memory-router,migrate}.js` rewritten flat; `manifest.js` deleted. `server/{registry,persisted,index}.ts`, `server/routes/{sessions,features}.ts`, `lib/projects.js#listFeatures` rewritten. Mechanical consumer conversion (artifacts/*, ops handlers, conflicts, ops/graph routes, ops/register) done by subagent. Known: `newestVaultMtime`→0 (web.json has no .files map; rebuild-graph idle more eager — Plan 5 concern); old-nested test specs will fail until triaged.
- **Per-phase GATE (hardened):** `npm run typecheck && npm run build && npm test` ALL GREEN. `typecheck` (`tsc --noEmit` over `server/**/*.ts`) is mandatory — `tsx`/Vite don't typecheck the server, so a wrong `{scope,key}` arg compiles clean; typecheck catches the call-site-conversion class.
- **Test status:** baseline 41 specs green (not re-run yet this session). Suite-transition rule below.
- **Last commit:** c79f449 (spec v4) — no new commits yet this session.

## Tracked debt (outside the 4-plan scope)

- **conflicts + mechanical move/merge ops flat rewrite.** `lib/ops/handlers/{move,merge}.js` still assume per-feature subtrees; `lib/conflicts.js` was converted to flat by the Phase-1 subagent but `ops-conflicts.spec`/`ops-mechanical.spec` assert the old nested model (manifest.json, nested paths, session digest). None of the 4 plans (vault / memory / frontend / artifacts) rewrites this subsystem. The conflict-resolution REST path works at the API level; the move/merge OPS are not enqueued by any current flow (the move ROUTE does the field-rewrite inline). These 2 specs are skipped with an honest "out of 4-plan scope, tracked as debt" reason — to be picked up as a dedicated flat-ops pass after the 4 plans land.

## Phase green-gate & suite transition (Plan-1 §0.9 — critical)

- Model-agnostic specs (ws/terminal/hooks) stay green throughout.
- Backend specs asserting the OLD vault shape are **rewritten** by the plan that changes them (P1/P2).
- Frontend browser specs asserting the OLD project-first UI are **`test.skip`-ped during P1–P2** with reason `'feature-first rewrite — restored in Plan 3'` (a recorded skip = green). **Plan 3 must un-skip/rewrite every one** (its green gate forbids leftover skips). The exact skipped-file list goes in the P1 commit body + here.
- Migrator: **dry-run against a COPY of the real `~/.fleet/vault` before the first real boot** (it deletes nested `projects/` at finalize; `vault.v1/` snapshot retained).

## Plan files (spec §19)

1. `2026-06-13-1-flat-vault-migrator-rehydration.md` — flat layout, scope-as-data meta (session+feature), `web.json` + `rebuildWebIndex()`, project registry, one-time migrator (§9), boot rehydration of the registry from `web.json` (§20). **Owns the shared contracts.**
2. `2026-06-13-2-running-log-memory-injection.md` — per-turn capture instruction, `POST /api/memory` delta-enqueue, `pending` + new `UserPromptSubmit` injection + per-session cursor, 3-layer SessionStart, `fleet-consolidate` retention. Depends on 1.
3. `2026-06-13-3-feature-first-frontend-slate.md` — feature-first rail + global views, project-grouped tree, feature board, Projects page, menu bar, right panel (Artifacts pills + type-aware viewer; Memory 3-layer + running-log + pending indicator), ⌘K, dormant restored sessions + reassign/adopt flows (§20), Slate theme. Depends on 1; surfaces 2.
4. `2026-06-13-4-artifacts-gallery-thumbnails.md` — multi-type artifact registration/indexing (§8), Playwright type-aware `thumb.png` (+ degrade backstop), flat per-layer roll-ups, global Artifact Gallery view. Depends on 1 + 3.

## Key decisions (with reasons)

- **Plan format = e2e-only, not TDD.** CLAUDE.md + the build prompt override the writing-plans skill's TDD default. Each plan = impl tasks (with code at decision points) + **Produced Interfaces** + **E2E Test List** (Playwright/ws against `test/helpers/server.js`+`ws.js`, `cat` CMD, recorded fixtures).
- **Server is already `server/*.ts` modularized** (not a single `server.js` as CLAUDE.md's prose implies). Plans target `server/registry.ts`, `server/persisted.ts`, `server/routes/*`, `server/ops/register.ts`, etc.
- **Contracts defined once in Plan 1, referenced by 2–4** (web.json schema, fid/pseg derivation, both meta shapes, flat paths, scope keys) — interface-consistency defense.
- **Resolved spec seams** (recorded in plans, not escalated): keep `name_source` in session meta (§5 omits it but §6 mandates the lifecycle); MCP `remember` write-enum drops `session` → `['feature','project']` while the display/recall set stays `preferences→project→feature`; remove the 200-byte transcript drop at `server/persisted.ts:16` → dormant row; deterministic fid/pseg so migrator + live spawn agree; §17 backstops are requirements (UserPromptSubmit→SessionStart fold; thumbnail degrade).

## Log (newest first)

- 2026-06-13 — Phase 1 advisor pass → caught a skip-owner audit gap (no Plan 5 exists): recovered `graph.spec` + `rebuild-graph-op.spec` as free coverage (un-skipped, pass), rewrote `graphifyignore.spec` to the flat lines + regenerated committed `vault/.graphifyignore` (my Phase-1 change), rewrote `edge-cases.spec` (/clear /resume) to flat. Every remaining skip reason now names an existing plan (2/3/4) or "superseded". **Standing check carried forward: at each phase gate, grep skip reasons — every one must name a plan that exists AND rewrites that file.** Migrator real-`~/.fleet/vault` dry-run still outstanding (gate on "Phase 1 truly done" before the user's first real boot).
- 2026-06-13 — Phase 1 IMPLEMENTED + GREEN. Vault core + server core + migrator rewritten flat; 3 new specs (flat-vault 8, migrator 3, rehydration 4) + server-foundation rewritten flat; old project-first/Plan-2/4/5 specs skip-tagged w/ reason (Plan-3/2/4 ownership). Gate: `tsc` + build + `npm test` GREEN (40 passed, 118 recorded-skip, 0 failed). Review subagent (vs Plan 1): 0 high, 3 medium, 5 low — addressed: ops handlers move/merge deferral recorded (Plan 2 rewrites), crash-convergence test 7c added, migrator dead _archive branch → defensive try/catch + test-8-unreachable recorded, listFeatures pseg-resolution via web.json, reserved persisted to meta. Committing.
- 2026-06-13 — Phase 0: review round 2 (2 agents) confirmed all R1 + cross-plan resolved; fixed 3 new mediums (reindexScope call-site enumeration + struck false build-proof; note `session` provenance field; `/log` endpoint test) + 2 lows. Advisor final pass added the phase green-gate/suite-transition strategy (typecheck gate, skip-with-reason in P1–P2 + un-skip in P3, migrator real-vault dry-run). Plans converged; committing.
- 2026-06-13 — Phase 0: drafted all 4 plans + PROGRESS. Review round 1 (5 subagents: 4 per-plan + 1 cross-plan) → P1: 2H/9M, P2: 1H/3M, P3: 1H/4M, P4: 2H/2M, cross: 0H/4M. Revised to address all H/M.
- 2026-06-13 — Phase 0 started. Mapped code; advisor pre-flight done.
